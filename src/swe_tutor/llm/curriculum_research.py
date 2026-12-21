"""Curriculum research: Claude searches the web for skills the curriculum is missing.

Proposals are only suggestions. Approved topics are appended to
curriculum/custom/added-topics.yaml (never to the hand-written track files) and loaded
alongside them. Each one is woven into the map like a hand-written topic: prerequisites (other
proposals included, so their order is real), existing topics that build on it (`required_by`),
key terms, what each depth level means, a target depth and the core concepts it belongs to.
It remembers the day and the research that added it, so the Map can show what's new.
"""

from collections.abc import Iterable
from datetime import date
from pathlib import Path

import yaml
from sqlalchemy import select, union
from sqlalchemy.orm import Session

from swe_tutor.curriculum.concepts import Concept
from swe_tutor.curriculum.loader import CurriculumError, is_drill_track, read_custom_topics, read_tracks, sync_to_db
from swe_tutor.curriculum.subjects import SWE_ID
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.resources import WEB_SEARCH_TOOL
from swe_tutor.llm.schemas import CurriculumProposal, TopicProposal

CUSTOM_FILE = "custom/added-topics.yaml"
HEADER = "# Topics added through curriculum research. Safe to edit by hand.\n"


def research(graph: Graph, focus: str = "", concepts: list[Concept] | None = None) -> CurriculumProposal:
    graph = graph.shown()  # the subject you're in: its map, and its big ideas
    in_use = {t.subject_id or SWE_ID for t in graph.tracks.values()}
    concepts = [c for c in concepts or [] if c.subject in in_use]
    outline = []
    for track in sorted(graph.tracks.values(), key=lambda t: t.order_index):
        if is_drill_track(track.id):
            continue  # taught only in interview drills
        names = ", ".join(f"{t} ({graph.topics[t].name})" for t in graph.track_topics(track.id))
        outline.append(f"## {track.id}: {track.name}\n{names}")
    core = "\n".join(f"- {c.id}: {c.name}" for c in concepts or [])
    request = (
        "Current curriculum (track id: name, then topic ids with names):\n\n" + "\n\n".join(outline) +
        (f"\n\nCore concepts (id: name):\n{core}" if core else "") +
        (f"\n\nFocus the research on: {focus}" if focus.strip() else "") +
        "\n\nResearch what's missing, then list your proposals. For each: track id, topic id, name, summary, "
        "prerequisite ids, the topics that require it (id and level), key terms, the five level lines, "
        "target level, core concept ids and rationale."
    )
    result = llm.text("curriculum_research", prompts.CURRICULUM_RESEARCHER,
                      [{"role": "user", "content": request}], tools=[WEB_SEARCH_TOOL])
    if not result.text.strip():
        raise LLMError("The research didn't produce any proposals. Try again.")
    proposal = llm.structured("resources", "Convert the curriculum proposals below into structured data. "
                              "Keep ids exactly as written.", result.text, CurriculumProposal, max_tokens=12000)
    proposal.new_topics = fit(graph, proposal.new_topics, {c.id for c in concepts or []})
    return proposal


def fit(graph: Graph, topics: list[TopicProposal], concept_ids: set[str]) -> list[TopicProposal]:
    """Drop what doesn't fit the existing graph: unknown tracks, ids already taken, links to topics
    that don't exist (other proposals count), unknown core concepts, and out-of-range depths."""
    topics = [t for t in topics if t.track_id in graph.tracks and t.id not in graph.topics]
    topics = list({t.id: t for t in topics}.values())
    known = set(graph.topics) | {t.id for t in topics}
    for t in topics:
        t.prereq_ids = [p for p in dict.fromkeys(t.prereq_ids) if p in known and p != t.id]
        t.required_by = [r for r in t.required_by if r.id in known and r.id != t.id and r.id not in t.prereq_ids]
        for r in t.required_by:
            r.level = min(max(r.level, 1), 2)
        t.core_concepts = [c for c in dict.fromkeys(t.core_concepts) if c in concept_ids][:3]
        t.key_terms = [k for k in t.key_terms if k.strip()][:6]
        if len(t.levels) != 5:
            t.levels = []
        t.target_level = min(max(t.target_level, 2), 4)
    return topics


def entry(t: TopicProposal, because: str, today: str) -> dict:
    """A proposal as it's written to the additions file (the loader's format)."""
    e: dict = {"track": t.track_id, "id": t.id, "name": t.name, "summary": t.summary, "prereqs": t.prereq_ids}
    if t.required_by:
        e["required_by"] = [{"id": r.id, "level": r.level} for r in t.required_by]
    if t.key_terms:
        e["concepts"] = t.key_terms
    if t.levels:
        e["levels"] = {i + 1: line for i, line in enumerate(t.levels)}
    e["target_level"] = t.target_level
    if t.core_concepts:
        e["core_concepts"] = t.core_concepts
    e |= {"rationale": t.rationale, "added": today, "because": because}
    return e


def approve(db: Session, curriculum_dir: Path, topics: list[TopicProposal],
            additions: Path | None = None, focus: str = "") -> dict[str, int]:
    """Add the approved topics, each checked against the whole curriculum first. A topic whose
    `required_by` links would make the curriculum invalid (a cycle) keeps the rest of itself;
    one that's still invalid is left out."""
    because = f"Research: {' '.join(focus.split())}" if focus.strip() else "Curriculum research"
    today = date.today().isoformat()
    # Links to proposals you didn't pick go; the rest of each topic stays.
    known = {t.id for tr in read_tracks(curriculum_dir, additions=additions) for t in tr.topics} | {t.id for t in topics}
    topics = [t.model_copy(update={"prereq_ids": [p for p in t.prereq_ids if p in known],
                                   "required_by": [r for r in t.required_by if r.id in known]}) for t in topics]
    kept: list[dict] = []
    for t in topics:
        full = entry(t, because, today)
        for candidate in (full, {k: v for k, v in full.items() if k != "required_by"}):
            try:
                read_tracks(curriculum_dir, extra_custom=kept + [candidate], additions=additions)
            except CurriculumError:
                continue
            kept.append(candidate)
            break
    if not kept:
        raise CurriculumError("None of these topics fit the curriculum as proposed.")
    tracks = read_tracks(curriculum_dir, extra_custom=kept, additions=additions)
    path = curriculum_dir / CUSTOM_FILE
    data = _load(path)
    data["topics"] += kept
    _save(path, data)
    return sync_to_db(db, tracks) | {"added": len(kept)}


def added(curriculum_dir: Path, additions: Path | None = None) -> list[dict]:
    """Every topic added after the track files, newest first: research and catch-ups."""
    entries = [{"id": e["id"], "name": e.get("name", e["id"]), "track_id": e.get("track", ""),
                "added_on": str(e.get("added", "")) or None, "because": e.get("because") or "Curriculum research"}
               for e in read_custom_topics(curriculum_dir, additions)]
    return sorted(entries, key=lambda e: e["added_on"] or "", reverse=True)


def in_use(db: Session, topic_ids: Iterable[str]) -> set[str]:
    """Which of these topics anything of yours refers to: those can't be removed (history is kept).
    One query for them all: the Plan page asks about every added topic."""
    from swe_tutor.db import models

    ids = list(topic_ids)
    if not ids:
        return set()

    users = [getattr(models, name) for name in ("Mastery", "ReviewUnit", "Item", "Lesson", "Explanation",
                                                 "Resource", "LearnerNote", "ProgressEvent", "ReviewLog", "Catchup",
                                                 "Clarification")]
    return set(db.scalars(union(*(select(m.topic_id).where(m.topic_id.in_(ids)) for m in users))))


def remove(db: Session, curriculum_dir: Path, topic_id: str, additions: Path | None = None) -> dict[str, int]:
    """Take an added topic out of the curriculum, with its links from the other added topics."""
    if in_use(db, [topic_id]):
        raise CurriculumError("You've started this topic (or questions and lessons were written for it), "
                              "so it stays: your history with it is kept.")
    files = sorted((curriculum_dir / "custom").glob("*.yaml")) + ([additions] if additions and additions.exists() else [])
    found = False
    for path in files:
        data = _load(path)
        if any(e.get("id") == topic_id for e in data["topics"]):
            found = True
        data["topics"] = [_unlink(e, topic_id) for e in data["topics"] if e.get("id") != topic_id]
        _save(path, data)
    if not found:
        raise CurriculumError(f"'{topic_id}' isn't an added topic.")
    return sync_to_db(db, read_tracks(curriculum_dir, additions=additions))


def _unlink(e: dict, topic_id: str) -> dict:
    prereqs = [p for p in e.get("prereqs", [])
               if (p.get("id") if isinstance(p, dict) else str(p).split("@")[0].strip()) != topic_id]
    out = {**e, "prereqs": prereqs}
    if "required_by" in e:
        out["required_by"] = [r for r in e["required_by"] if r.get("id") != topic_id]
    return out


def _load(path: Path) -> dict:
    data = (yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else None) or {}
    return {**data, "topics": data.get("topics") or []}


def _save(path: Path, data: dict) -> None:
    """Write the file back under the comment lines it started with (HEADER for a new one)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(_header_of(path) + yaml.safe_dump(data, sort_keys=False, allow_unicode=True, width=100), encoding="utf-8", newline="\n")


def _header_of(path: Path) -> str:
    if not path.exists():
        return HEADER
    lines = []
    for line in path.read_text(encoding="utf-8").splitlines(keepends=True):
        if not line.startswith("#"):
            break
        lines.append(line)
    return "".join(lines)
