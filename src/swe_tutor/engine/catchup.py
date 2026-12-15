"""Catch-ups: learning the ideas a question relied on that you'd never met ("New to me").

The usual reason a newcomer can't even start a question is a missing piece of background, so
the fix is to teach those pieces, then come back to the question (mastery learning, one
knowledge component at a time):

1. The question's ideas (written with it, or worked out on demand: generate.breakdown) are
   shown as chips; the learner ticks the ones that are new to them.
2. plan(): Claude maps each one to the curriculum topic that teaches it, or defines a new topic
   when none does.
3. create(): new topics go in the learner's additions file (data/added-topics.yaml) and become
   prerequisites of the question's topic, so the map, frontier and vault all show the
   dependency. Mastery is corrected (mastery.mark_unfamiliar: saying "new to me" overrides
   whatever the diagnostic inferred). The steps (a lesson and practice per topic, most
   fundamental first, then the original question again) go to the front of the session. A
   diagnostic can't hold lessons, so there they wait for the next session.

A lesson part can be new to you too (create_for_lesson): its ideas come from
generate.lesson_breakdown, the plan and topics are the same, and the part itself comes back
afterwards (a "revisit" lesson step pinned to that lesson), then the session carries on.
"""

import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from swe_tutor.config import get_settings
from swe_tutor.curriculum.concepts import read_concepts
from swe_tutor.curriculum.loader import CurriculumError, is_drill_track, read_tracks, sync_to_db
from swe_tutor.db.models import Attempt, Catchup, Item, Lesson, StudySession
from swe_tutor.engine import diagnostic, mastery
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import generate, prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import CatchupPlanResult, CatchupTopic

log = logging.getLogger(__name__)

MAX_TOPICS = 4  # taught in one catch-up; the rest are still added and marked, just not queued
MAX_DEPTH = 2  # a catch-up inside a catch-up is fine; a third level is a sign to stop and ask
PRACTICE_PER_TOPIC = 2
MINUTES = {"lesson": 5, "check": 2, "practice": 3, "retry": 3}
ADDITIONS_HEADER = ("# Topics added to your curriculum by catch-ups (\"New to me\") and lessons you build. Safe to edit by hand;\n"
                    "# delete an entry to remove the topic.\n")


def question_gist(text: str, limit: int = 70) -> str:
    for line in text.splitlines():
        plain = " ".join(line.replace("**", "").replace("`", "").strip().lstrip("#>").split())
        if plain and not plain.startswith("```"):
            return plain if len(plain) <= limit else plain[: limit - 1].rstrip() + "…"
    return "this question"


@dataclass(frozen=True)
class Source:
    """What a catch-up comes back to: a question, or one part of a lesson."""

    topic_id: str
    level: int
    text: str  # what Claude reads when planning
    kind: str  # "question" | "lesson part"

    @classmethod
    def of_item(cls, item: Item) -> "Source":
        return cls(item.topic_id, item.level, item.prompt, "question")

    @classmethod
    def of_lesson(cls, lesson: Lesson, part: int | None) -> "Source":
        return cls(lesson.topic_id, lesson.level, generate.part_text(lesson.content, part), "lesson part")


def part_name(lesson: Lesson | None, part: int | None) -> str:
    """The skill a lesson part teaches, or the lesson's title (a lesson without parts)."""
    if lesson is None:
        return "this lesson"
    parts = lesson.content.get("parts") or []
    if part is not None and 0 <= part < len(parts):
        return parts[part].get("skill", "").strip() or f"part {part + 1}"
    return lesson.content.get("title", "").strip() or "this lesson"


def source_gist(db: Session, c: Catchup) -> str:
    """What the catch-up is for, in a few words: the question's first line, or the lesson part."""
    if c.item_id is not None:
        item = db.get(Item, c.item_id)
        return question_gist(item.prompt) if item else "this question"
    return part_name(db.get(Lesson, c.lesson_id) if c.lesson_id else None, c.part)


# ---------------------------------------------------------------- planning


def plan(graph: Graph, source: Source, unfamiliar: list[dict[str, str]]) -> list[CatchupTopic]:
    """For each unfamiliar idea: the topic that teaches it, or a new topic (one Claude call)."""
    topic = graph.topics[source.topic_id]
    outline = []
    for track in sorted(graph.tracks.values(), key=lambda t: t.order_index):
        if is_drill_track(track.id):
            continue  # taught only in interview drills
        outline.append(f"## {track.id}: {track.name}\n" + "\n".join(
            f"- {t}: {graph.topics[t].name}" for t in graph.track_topics(track.id)))
    concept_names = ", ".join(c.name for c in read_concepts(get_settings().curriculum_dir))
    request = (
        f"The {source.kind} (topic {topic.id}: {topic.name}, depth L{source.level}):\n{source.text}\n\n"
        "Ideas in it that are new to the learner:\n"
        + "\n".join(f"- {c['name']}" + (f": {c['what']}" if c.get("what") else "") for c in unfamiliar)
        + "\n\nThe curriculum (track id: name, then topic ids and names):\n\n" + "\n\n".join(outline)
        + f"\n\nCore concept names (also not usable as new topic names): {concept_names}"
    )
    return llm.structured("catchup_plan", prompts.CATCHUP_PLANNER, request, CatchupPlanResult, max_tokens=6000,
                          topic=source.topic_id).topics


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48] or "topic"


def _new_topic_entries(graph: Graph, source: Source, planned: list[CatchupTopic]) -> tuple[list[dict], list[tuple]]:
    """Turn the plan into (new topic entries, [(topic_id or new id, level, is_new, concept)])."""
    by_name = {t.name.lower(): t.id for t in graph.topics.values()}
    concept_names = {c.name.lower() for c in read_concepts(get_settings().curriculum_dir)}
    off_limits = {source.topic_id} | graph.descendants(source.topic_id)  # would make a prerequisite cycle
    used_ids = set(graph.topics)
    entries, chosen = [], []
    for p in planned:
        level = max(1, min(2, p.level, source.level))
        if p.existing_topic_id in graph.topics:
            chosen.append((p.existing_topic_id, level, False, p.concept))
            continue
        name = " ".join(p.new_name.split())
        if not name or p.new_track_id not in graph.tracks:
            continue
        if name.lower() in by_name:  # it exists after all: teach that topic
            chosen.append((by_name[name.lower()], level, False, p.concept))
            continue
        if name.lower() in concept_names:
            name = f"{name} basics"
        topic_id = _slug(p.new_id or name)
        while topic_id in used_ids:
            topic_id += "-x"
        used_ids.add(topic_id)
        by_name[name.lower()] = topic_id
        entries.append({
            "track": p.new_track_id, "id": topic_id, "name": name, "summary": p.new_summary.strip(),
            "concepts": [k for k in p.new_key_terms if k.strip()][:5],
            "prereqs": [x for x in dict.fromkeys(p.new_prereq_ids) if x in graph.topics and x not in off_limits],
            "target_level": 2,
            "required_by": [{"id": source.topic_id, "level": level}],
            "added": f"{datetime.now(UTC):%Y-%m-%d}",
            "because": f"New to you in a {'question' if source.kind == 'question' else 'lesson'} on {graph.topics[source.topic_id].name}",
        })
        chosen.append((topic_id, level, True, p.concept))
    return entries, chosen


def add_topics(db: Session, entries: list[dict]) -> list[dict]:
    """Validate and add new topics to the learner's additions file, then sync the curriculum.

    Each entry is checked against the whole curriculum first. If its required_by edge would
    make it invalid (e.g. a cycle) the edge is dropped; if it's still invalid, the topic is.
    """
    settings = get_settings()
    path, cdir = settings.added_topics_path, settings.curriculum_dir
    kept: list[dict] = []
    for entry in entries:
        for candidate in (entry, {k: v for k, v in entry.items() if k != "required_by"}):
            try:
                read_tracks(cdir, extra_custom=kept + [candidate], additions=path)
            except CurriculumError as e:
                log.info("catch-up topic %s not usable as is: %s", entry["id"], e)
                continue
            kept.append(candidate)
            break
    if kept:
        data = (yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else None) or {"topics": []}
        data["topics"] += kept
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(ADDITIONS_HEADER + yaml.safe_dump(data, sort_keys=False, allow_unicode=True), encoding="utf-8", newline="\n")
        sync_to_db(db, read_tracks(cdir, additions=path))
    return kept


# ---------------------------------------------------------------- creating


def _order(graph: Graph, chosen: list[tuple]) -> list[tuple]:
    """One entry per topic (the highest level asked for), most fundamental first."""
    best: dict[str, tuple] = {}
    for c in chosen:
        if c[0] not in best or c[1] > best[c[0]][1]:
            best[c[0]] = c
    ids = list(best)
    return sorted(best.values(), key=lambda c: (len(graph.ancestors(c[0]) & set(ids)), ids.index(c[0])))


def _depth(db: Session, s: StudySession) -> int:
    cur = s.state.get("current") or {}
    depth = 1
    if cur.get("catchup"):
        parent = db.get(Catchup, cur["catchup"])
        depth = (parent.depth if parent else 1) + 1
    if depth > MAX_DEPTH:
        raise ValueError("You're already two catch-ups deep. Finish this one first, or ask the tutor about it.")
    return depth


def _unfamiliar(concepts: list[dict], unknown: list[str], extra: str) -> list[dict]:
    picked = [c for c in concepts if c["name"] in unknown]
    if extra.strip():
        picked.append({"name": " ".join(extra.split())[:80], "what": "", "phrase": ""})
    if not picked:
        raise ValueError("Tick at least one idea that's new to you (or describe it).")
    return picked


def _build(db: Session, s: StudySession, source: Source, concepts: list[dict], unknown: list[str], extra: str,
           depth: int, back: list[dict[str, Any]], **origin: Any) -> Catchup:
    """Plan the catch-up, add any new topics, and queue it: a lesson and practice per topic, then
    `back` (the steps that return to where it came from)."""
    unfamiliar = _unfamiliar(concepts, unknown, extra)
    db.commit()  # never hold a write lock during a Claude call
    planned = plan(load_graph(db), source, unfamiliar)

    graph = load_graph(db)
    entries, chosen = _new_topic_entries(graph, source, planned)
    added = {e["id"] for e in add_topics(db, entries)}
    graph = load_graph(db)
    chosen = [c for c in chosen if c[0] in graph.topics and (not c[2] or c[0] in added)]
    for topic_id, *_ in chosen:
        if topic_id not in added:
            mastery.mark_unfamiliar(db, topic_id)

    ordered = _order(graph, chosen)
    taught = ordered[:MAX_TOPICS]
    c = Catchup(session_id=s.id, topic_id=source.topic_id, extra=extra.strip(), depth=depth,
                status="pending" if s.kind == "diagnostic" else "active",
                concepts=[{**con, "unknown": con["name"] in unknown,
                           "topic_id": next((t for t, _, _, name in chosen if name == con["name"]), "")}
                          for con in concepts] + ([{"name": extra.strip(), "what": "", "unknown": True, "topic_id": ""}]
                                                  if extra.strip() else []),
                **origin)
    db.add(c)
    db.flush()
    steps: list[dict[str, Any]] = []
    for topic_id, level, _new, _ in taught:
        base = {"topic_id": topic_id, "level": level, "catchup": c.id}
        steps += [{"type": "lesson", "style": "worked", **base}] + [{"type": "practice", **base}] * PRACTICE_PER_TOPIC
    steps += [{**st, "catchup": c.id} for st in back]
    c.steps = [dict(st) for st in steps]

    state = s.state
    if s.kind == "diagnostic":
        # Ideas new to you in this track are settled as unknown without asking about them.
        d = state["diagnostic"]
        for topic_id, *_ in chosen:
            if graph.topics[topic_id].track_id == d["track_id"]:
                diagnostic.mark_unknown(graph, d, topic_id)
    else:
        state = {**state, "queue": [dict(st) for st in steps] + list(state.get("queue", []))}
    s.state = state
    flag_modified(s, "state")
    db.flush()
    return c


def create(db: Session, s: StudySession, attempt: Attempt, unknown: list[str], extra: str = "") -> Catchup:
    """Plan and start a catch-up for the question this attempt was on."""
    item = attempt.item
    depth = _depth(db, s)
    concepts = generate.breakdown(db, load_graph(db), item)
    back = [{"type": "retry", "topic_id": item.topic_id, "level": item.level, "item_id": item.id}]
    return _build(db, s, Source.of_item(item), concepts, unknown, extra, depth, back,
                  item_id=item.id, attempt_id=attempt.id)


def create_for_lesson(db: Session, s: StudySession, lesson: Lesson, part: int | None, unknown: list[str],
                      extra: str = "") -> Catchup:
    """Plan and start a catch-up for a lesson part that was new to you. Afterwards that part
    comes back (the same lesson, pinned), then whatever was next. Opened from a lesson reopened
    above an unanswered question, that question comes back after the part too. The lesson's own
    topic keeps its level: you're only just learning it."""
    depth = _depth(db, s)
    concepts = generate.lesson_breakdown(db, load_graph(db), lesson, part)
    back: list[dict[str, Any]] = [{"type": "lesson", "topic_id": lesson.topic_id, "level": lesson.level,
                                   "style": lesson.style, "part": part, "lesson_id": lesson.id, "revisit": True}]
    cur = s.state.get("current") or {}
    if s.kind != "diagnostic" and cur.get("item_id") and not cur.get("answered") and cur.get("type") != "lesson":
        back.append({k: v for k, v in cur.items() if k not in ("served_at", "catchup")} | {"waiting": True})
    c = _build(db, s, Source.of_lesson(lesson, part), concepts, unknown, extra, depth, back,
               lesson_id=lesson.id, part=part)
    if len(back) > 1:  # the question waits behind the catch-up instead of being answered now
        s.state = {**s.state, "current": None}
        flag_modified(s, "state")
        db.flush()
    return c


def describe(db: Session, graph: Graph, c: Catchup) -> dict[str, Any]:
    """The plan, as the learner sees it."""
    new_ids = {e["id"] for e in _added_entries()}
    steps = []
    minutes = 0
    for st in c.steps:
        minutes += MINUTES.get(st["type"], 3)
        if st["type"] == "practice" and not st.get("waiting") and steps and steps[-1]["topic_id"] == st["topic_id"]:
            steps[-1]["practice"] += 1
            continue
        t = graph.topics.get(st["topic_id"])
        kind = ("retry" if st["type"] == "retry" else "revisit" if st.get("revisit") else "waiting" if st.get("waiting")
                else "new" if st["topic_id"] in new_ids else "topic")
        steps.append({"kind": kind,
                      "topic_id": st["topic_id"], "topic": t.name if t else st["topic_id"],
                      "track": graph.tracks[t.track_id].name if t else "", "level": st["level"], "practice": 0})
    return {"catchup_id": c.id, "steps": steps, "minutes": minutes, "saved_for_later": c.status == "pending",
            "gist": source_gist(db, c), "from": "question" if c.item_id is not None else "lesson"}


def _added_entries() -> list[dict]:
    path = get_settings().added_topics_path
    if not path.exists():
        return []
    return (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("topics", [])


def is_added(topic_id: str) -> bool:
    return any(e.get("id") == topic_id for e in _added_entries())


# ---------------------------------------------------------------- during and after


def progress(db: Session, s: StudySession, step: dict[str, Any]) -> dict[str, Any] | None:
    """For a catch-up step: which catch-up, and how far through it you are."""
    c = db.get(Catchup, step.get("catchup")) if step.get("catchup") else None
    if c is None:
        return None
    done = sum(1 for h in s.state.get("history", []) if h.get("catchup") == c.id)
    left = sum(1 for q in s.state.get("queue", []) if q.get("catchup") == c.id)
    graph = load_graph(db)
    covered = list(dict.fromkeys(graph.topics[st["topic_id"]].name for st in c.steps
                                 if st["type"] != "retry" and not st.get("revisit") and st["topic_id"] in graph.topics))
    return {"id": c.id, "gist": source_gist(db, c), "from": "question" if c.item_id is not None else "lesson",
            "index": done + 1,
            "total": done + 1 + left, "covered": covered, "concepts": [x["name"] for x in c.concepts if x.get("unknown")]}


def finish(db: Session, catchup_id: int) -> None:
    c = db.get(Catchup, catchup_id)
    if c is not None and c.status != "done":
        c.status, c.completed_at = "done", datetime.now(UTC)


def park_unfinished(db: Session, s: StudySession) -> None:
    """When a session ends mid catch-up, its remaining steps lead the next session."""
    for c in db.scalars(select(Catchup).where(Catchup.session_id == s.id, Catchup.status == "active")):
        cur = s.state.get("current") or {}
        remaining = ([cur] if cur.get("catchup") == c.id and not cur.get("answered") else []) + [
            q for q in s.state.get("queue", []) if q.get("catchup") == c.id]
        if remaining:
            # Questions chosen in advance (the retry, a lesson's checks, a question waiting behind a
            # lesson part) stay chosen; others are picked again.
            c.steps = [{k: v for k, v in st.items() if k not in ("item_id", "served_at", "answered", "attempt_id")} | (
                {"item_id": st["item_id"]} if st["type"] in ("retry", "check") or st.get("waiting") else {})
                for st in remaining]
            c.status = "pending"
        else:
            finish(db, c.id)


def pending_steps(db: Session) -> tuple[Catchup | None, list[dict[str, Any]]]:
    """The oldest catch-up waiting for a session, and its steps."""
    c = db.scalars(select(Catchup).where(Catchup.status == "pending").order_by(Catchup.created_at)).first()
    return (c, [dict(st) for st in c.steps]) if c else (None, [])
