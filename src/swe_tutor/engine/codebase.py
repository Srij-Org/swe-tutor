"""Codebases: point the tutor at a repo, read its reasoning, and learn it like anything else.

A codebase (`Repo`) is a folder or a GitHub clone, pinned to one commit. A Claude Code run
(the project skill `.claude/skills/codebase-profile`, docs/CODEBASES.md) reads it and writes
three files into `data/repos/<slug>/`, which the app imports with no model calls
(engine/repo_import.py):

- the **breakdown** (`profile.yaml`): overview, architecture with a reading order, flows traced
  through the code, a decision log whose every reason says where it came from (documented, from
  history, inferred), risks and a review checklist, the curriculum concepts it uses, and
  proposals for concepts the curriculum lacks;
- its own **track** (`track.yaml`): one topic per part worth knowing, each requiring the
  curriculum concepts it relies on, so it sits on the Map and in the brain's Codebases region;
- a **bank** (`bank/*.yaml`) of lessons and questions quoting the real code, every path, symbol
  and quoted line checked at the pinned commit.

Sessions never write anything about a repo: when a topic's questions run out, its page asks for a
top-up from Claude Code (`stock`), or "Write more" writes a few on request (llm/codebase_topup.py),
kept only if they pass the import's checks. Marking and interviewer follow-ups use the API.

**Modes** (any mix, changeable any time) say what you want from it. They set how deep its topics
go (`MODE_TARGET`): the deepest switched-on mode wins. Breakdown and Concepts alone study none of
its own topics.

**How it fits the rest of the app:**
- An active repo's concept topics join your goals (`concept_goals`, read by
  interview.steering), so daily learning covers what you need to read it.
- Its own topics are learned only in its sessions (`plan_session`, kind "codebase"); daily
  sessions never start them, but their due reviews come up there like any other.
- Answers on a repo question also count, at full weight, on the curriculum topics the question
  names (`concept_evidence`).
- The phone never sees any of it (generate.phone_eligible).
"""

import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import IMPORTED_TRACK, is_repo_track, repo_track_id
from swe_tutor.db.models import Attempt, Item, Repo, StudySession, Topic
from swe_tutor.engine import award, mastery
from swe_tutor.engine.graph import Graph

MODES = ("breakdown", "concepts", "mastery", "navigate", "review", "history", "authorship", "defend", "critique")
MODE_NAMES = {
    "breakdown": "Breakdown", "concepts": "Concepts", "mastery": "Codebase mastery",
    "navigate": "Navigate & change", "review": "Code review", "history": "Git history", "authorship": "Own every line",
    "defend": "Defend the design",
    "critique": "Critique & redesign",
}
MODE_BLURBS = {
    "breakdown": "Read the full reasoning: architecture, flows, decisions and risks.",
    "concepts": "Learn the engineering ideas it uses, through your curriculum topics.",
    "mastery": "Learn the codebase itself: its parts, how they connect and why.",
    "navigate": "Find where to change things, trace requests, and say what a change breaks.",
    "review": "Review diffs on its real code, up to a real merged PR.",
    "history": "Why each commit was made, what reverting one would break, and how its design evolved.",
    "authorship": "Explain code you built with AI help as its author: line by line, why each library and "
                  "pattern, and what you'd write differently now.",
    "defend": "Be grilled on its design decisions, with follow-ups.",
    "critique": "Find its weaknesses and propose a justified redesign.",
}
# How deep a repo's own topics go for each mode: tracing and changing it (L3), reviewing it (L4),
# explaining its history or code you didn't type (L4), defending or redesigning it (L5). Breakdown
# and Concepts study none of its own topics.
MODE_TARGET = {"navigate": 3, "mastery": 4, "review": 4, "history": 4, "authorship": 4, "defend": 5, "critique": 5}
# The modes a question can belong to (Breakdown and Concepts have none of their own). A mastery
# question is served whenever the repo's topics are studied; the others only while their mode is on.
QUESTION_MODES = ("mastery", "navigate", "review", "history", "authorship", "defend", "critique")
# From this level a written question with follow-ups is an interviewer exchange (engine/interview.py):
# your answer, up to three follow-ups, one mark for it all.
EXCHANGE_FROM = 4
# Own every line: "why did you write it like that?" comes early in an interview, so its follow-ups
# start a rung sooner.
EXCHANGE_FROM_MODE = {"authorship": 3}
DEFAULT_MODES = ["breakdown", "concepts", "mastery"]
STATUSES = ("active", "archived")
# A question you've answered comes back only once it's been this long (reviews of a repo topic
# when its bank has nothing new): reusing it sooner would just test remembering the answer.
REUSE_AFTER_DAYS = 14
# Topics taught in one repo session, and concept topics on the way when none of its own are open yet
# (topped up with other open concepts it uses when fewer than that are open on the way).
SESSION_TOPICS = 4
CONCEPT_TOPICS = 4


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(text).lower()).strip("-")[:40] or "repo"


def target_for(modes: list[str]) -> int | None:
    """How deep a repo's topics go with these modes on; None when none of them study its topics."""
    levels = [MODE_TARGET[m] for m in modes if m in MODE_TARGET]
    return max(levels) if levels else None


def studies_topics(repo: Repo) -> bool:
    return is_folded(repo) or target_for(repo.modes or []) is not None


def is_repo_topic(graph: Graph, topic_id: str) -> bool:
    topic = graph.topics.get(topic_id)
    return topic is not None and is_repo_track(topic.track_id)


def track_id(repo: Repo) -> str:
    """Its own track (`repo-<slug>`), or the curriculum track it's folded into (`repo.track` in its
    profile: this app's own `codebase` track keeps its topics and your mastery of them)."""
    return (repo.state or {}).get("track") or repo_track_id(repo.slug)


def is_folded(repo: Repo) -> bool:
    return bool((repo.state or {}).get("track"))


def eligible(item: Item, repo: Repo | None) -> bool:
    """Whether a codebase question is served with the repo's modes now: a mastery one whenever its
    topics are studied, any other only while its own mode is on."""
    if repo is None:
        return True
    mode = (item.data or {}).get("mode") or "mastery"
    return mode in (repo.modes or []) or (mode == "mastery" and (studies_topics(repo) or is_folded(repo)))


def repo_dir(repo: Repo | str) -> Path:
    from swe_tutor.config import get_settings

    return get_settings().repos_dir / (repo if isinstance(repo, str) else repo.slug)


def by_slug(db: Session, slug: str) -> Repo | None:
    return db.scalars(select(Repo).where(Repo.slug == slug)).first()


def for_topic(db: Session, graph: Graph, topic_id: str) -> Repo | None:
    topic = graph.topics.get(topic_id)
    if topic is None:
        return None
    if is_repo_track(topic.track_id):
        return by_slug(db, topic.track_id.removeprefix("repo-"))
    return next((r for r in db.scalars(select(Repo)) if (r.state or {}).get("track") == topic.track_id), None)


def active(db: Session) -> list[Repo]:
    return list(db.scalars(select(Repo).where(Repo.status == "active").order_by(Repo.created_at)))


def repo_topics(graph: Graph, repo: Repo) -> list[str]:
    """The repo's own topics in reading order (its track's order: prerequisites first)."""
    tid = track_id(repo)
    return graph.track_topics(tid) if tid in graph.tracks else []


# ---------------------------------------------------------------- concepts


def concept_topics(graph: Graph, repo: Repo) -> list[str]:
    """The curriculum topics this repo relies on: the breakdown's concepts, and any proposals of
    its you approved."""
    profile = repo.profile or {}
    return _concept_ids(graph, profile.get("concepts"), profile.get("proposals"))


def _concept_ids(graph: Graph, concepts: list | None, proposals: list | None) -> list[str]:
    ids = [c.get("topic_id") for c in concepts or []]
    ids += [p.get("id") for p in proposals or [] if p.get("status") == "added"]
    return list(dict.fromkeys(t for t in ids if t in graph.topics and not is_repo_topic(graph, t)))


def concept_goals(db: Session, graph: Graph) -> list[str]:
    """Every active repo's concept topics: they join your goals while it's active. Only the two
    parts of each profile it needs: a whole profile is large, and every daily plan asks this."""
    rows = db.execute(select(Repo.profile["concepts"], Repo.profile["proposals"])
                      .where(Repo.status == "active").order_by(Repo.created_at))
    return list(dict.fromkeys(t for concepts, proposals in rows for t in _concept_ids(graph, concepts, proposals)))


def concept_evidence(db: Session, graph: Graph, item: Item, attempt: Attempt, ev: mastery.Evidence,
                     at: datetime | None = None) -> list[str]:
    """Count a repo answer on the curriculum topics it's evidence for, at full weight (at: when it was
    answered, in a replay).

    A written answer's rubric points each name the topic they show (`rubric_topics`, parallel to
    the rubric); its score on a topic is the share of those points met. Any other question counts
    whole on its `concept_topics`. Returns the topics credited."""
    data = item.data or {}
    scores: dict[tuple[str, int], list[float]] = {}
    judged = (attempt.feedback or {}).get("points") or []
    per_point = data.get("rubric_topics") or []
    if judged and any(per_point):
        from swe_tutor.llm.grade import POINT_CREDIT as credit

        for ref, p in zip(per_point, judged, strict=False):
            if ref:
                scores.setdefault(_concept_ref(ref), []).append(credit.get(p.get("met"), 0.0))
    else:
        for ref in data.get("concept_topics") or []:
            scores.setdefault(_concept_ref(ref), []).append(attempt.score)
    credited = []
    for (topic_id, level), values in scores.items():
        if topic_id not in graph.topics or is_repo_topic(graph, topic_id) or attempt.dont_know:
            continue
        level = max(1, min(level, graph.topics[topic_id].target_level))
        score = sum(values) / len(values)
        award.record(db, graph, topic_id, level, mastery.Evidence(
            score, ev.weight, ev.can_unlearn, practised=score >= mastery.CORRECT_SCORE), question=item.id, at=at)
        credited.append(topic_id)
    return credited


def _concept_ref(ref: Any) -> tuple[str, int]:
    """"topic-id" or "topic-id@level" (or {topic_id, level}) as (topic_id, level); level 2 by default."""
    if isinstance(ref, dict):
        return str(ref.get("topic_id", "")), int(ref.get("level") or 2)
    topic, _, level = str(ref).partition("@")
    return topic, int(level) if level.isdigit() else 2


def decide_proposals(db: Session, repo: Repo, approve: list[str], dismiss: list[str]) -> list[str]:
    """Add approved concepts the curriculum lacks to data/added-topics.yaml (as catch-ups and
    interview prep do). Returns the topic ids added. No model calls."""
    from datetime import date

    from swe_tutor.config import get_settings
    from swe_tutor.curriculum.concepts import read_concepts
    from swe_tutor.engine import catchup
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import curriculum_research
    from swe_tutor.llm.schemas import TopicProposal

    profile = dict(repo.profile or {})
    proposals = [dict(p) for p in profile.get("proposals", [])]
    graph = load_graph(db)
    settings = get_settings()
    existing = [p["id"] for p in proposals if p.get("id") in approve and p["id"] in graph.topics]
    chosen = []
    for p in proposals:
        if p.get("id") in approve and p.get("status") != "added" and p["id"] not in existing:
            try:
                chosen.append(TopicProposal.model_validate({**p, "rationale": p.get("rationale") or
                                                            f"Used by {repo.name}"}))
            except ValueError:
                continue
    concept_ids = {c.id for c in read_concepts(settings.curriculum_dir, settings.added_topics_path)}
    fitted = curriculum_research.fit(graph, chosen, concept_ids)
    because = f"Codebase: {repo.name}"
    kept = catchup.add_topics(db, [curriculum_research.entry(t, because, date.today().isoformat()) for t in fitted])
    added = [e["id"] for e in kept] + existing
    for p in proposals:
        if p.get("id") in added:
            p["status"] = "added"
        elif p.get("id") in dismiss:
            p["status"] = "dismissed"
    repo.profile = {**profile, "proposals": proposals}
    db.flush()
    return added


# ---------------------------------------------------------------- modes and depth


def set_modes(db: Session, repo: Repo, modes: list[str]) -> list[str]:
    """Switch modes. The repo's topics go as deep as the deepest mode now asks (its imported track
    and the topics' rows both, so the next curriculum sync keeps it). A reading-path chapter keeps
    git history and Own every line off."""
    from swe_tutor.engine import reading_path

    banned = [m for m in modes if m in reading_path.banned_for(repo.state)]
    if banned:
        raise ValueError("Git history and Own every line stay off for a reading chapter.")
    repo.modes = [m for m in MODES if m in set(modes)]
    apply_targets(db, repo)
    db.flush()
    return repo.modes


def topic_target(modes: list[str], max_level: Any) -> int:
    """A repo topic's depth: what the modes ask, no deeper than the topic itself goes (its
    `max_level` in the track: a small topic may have nothing to analyse at L4)."""
    cap = int(max_level) if str(max_level or "").isdigit() else 5
    return max(1, min(target_for(modes) or 1, cap))


def apply_targets(db: Session, repo: Repo) -> None:
    path = repo_dir(repo) / IMPORTED_TRACK
    if not path.exists():
        return
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    targets = {}
    for t in data.get("topics", []):
        t["target_level"] = targets[t["id"]] = topic_target(repo.modes or [], t.get("max_level"))
    path.write_text(yaml.safe_dump(data, sort_keys=False, allow_unicode=True), encoding="utf-8", newline="\n")
    for topic in db.scalars(select(Topic).where(Topic.track_id == track_id(repo))):
        topic.target_level = targets.get(topic.id, topic.target_level)


def set_private(db: Session, repo: Repo, private: bool) -> None:
    """Mark a repo private (or not). Going private moves what's already stored about it (its
    breakdown, questions, lessons, your answers, chats and notes) into its local store
    (db/private.py strips each row as it's saved). Going public leaves stored content where it
    is: only new content is shared."""
    from sqlalchemy.orm.attributes import flag_modified

    from swe_tutor.db.models import ChatMessage, Explanation, LearnerNote, Lesson

    repo.private = private
    if not private:
        db.flush()
        return
    flag_modified(repo, "profile")
    items = list(db.scalars(select(Item).where(Item.repo_id == repo.id)))
    for item in items:
        item.data = {**(item.data or {}), "private": repo.slug}
    db.flush()  # the items are private before anything that refers to them is saved
    topics = list(db.scalars(select(Topic.id).where(Topic.track_id == track_id(repo))))
    rows: list[Any] = list(db.scalars(select(Lesson).where(Lesson.topic_id.in_(topics))))
    rows += db.scalars(select(Attempt).where(Attempt.item_id.in_([i.id for i in items])))
    rows += db.scalars(select(LearnerNote).where(LearnerNote.topic_id.in_(topics)))
    rows += db.scalars(select(Explanation).where(Explanation.topic_id.in_(topics)))
    threads = [f"item:{i.id}" for i in items] + [f"topic:{t}" for t in topics]
    rows += db.scalars(select(ChatMessage).where(ChatMessage.thread.in_(threads)))
    for row in rows:
        for field in {"Lesson": ("content",), "Attempt": ("response", "feedback"), "LearnerNote": ("text",),
                      "Explanation": ("text",), "ChatMessage": ("content",)}[type(row).__name__]:
            flag_modified(row, field)
    db.flush()


def link_past_work(db: Session, repo: Repo, application_id: int | None) -> None:
    """Link the repo to an interview past-work entry (None unlinks): its Defend the design and Own
    every line exchanges then come up in your applications' drills, in the slot for your own work
    (engine/interview.py experience_steps), marked against that entry."""
    from swe_tutor.db.models import JobApplication
    from swe_tutor.engine import interview

    if application_id is not None:
        app = db.get(JobApplication, application_id)
        if app is None or not interview.is_experience(app):
            raise ValueError("Link it to a past-work entry (Interviews: \"This is my own past work\").")
    repo.application_id = application_id
    db.flush()


def questions_by_mode(db: Session, repo: Repo) -> dict[str, int]:
    """How many live questions the bank has for each mode (one query)."""
    out: dict[str, int] = dict.fromkeys(QUESTION_MODES, 0)
    for mode in db.scalars(select(Item.data["mode"].as_string()).where(Item.repo_id == repo.id,
                                                                       Item.retired.is_(False))):
        out[mode or "mastery"] = out.get(mode or "mastery", 0) + 1
    return out


def set_status(db: Session, repo: Repo, status: str) -> None:
    if status not in STATUSES:
        raise ValueError(f"status must be one of {', '.join(STATUSES)}")
    repo.status = status
    repo.archived_at = datetime.now(UTC) if status == "archived" else None
    db.flush()


# ---------------------------------------------------------------- questions (never written here)


def select_item(db: Session, graph: Graph, topic_id: str, level: int, kinds: list[str],
                exclude: set[int] | None = None, difficulty: int | None = None) -> Item | None:
    """A question on a repo topic from its bank: an unseen one (of the step's kinds if there is
    one, else any), else one you last answered over REUSE_AFTER_DAYS ago. Never writes one."""
    from swe_tutor.llm import generate

    repo = for_topic(db, graph, topic_id)
    bank = generate.load_bank(db, {(topic_id, level)})
    exclude = (exclude or set()) | {i.id for i in bank[(topic_id, level)][0] if not eligible(i, repo)}
    every = list(dict.fromkeys([*kinds, *(i.kind for i in bank[(topic_id, level)][0])]))
    unseen = generate.unseen_items(db, topic_id, level, kinds, exclude, bank) or \
        generate.unseen_items(db, topic_id, level, every, exclude, bank)

    def rank(i: Item) -> tuple[int, float]:
        kind = kinds.index(i.kind) if i.kind in kinds else len(kinds)
        return kind, (abs(i.difficulty - difficulty) if difficulty else 0)

    if unseen:
        return generate._mark_used(sorted(unseen, key=rank)[0])
    cutoff = datetime.now(UTC).timestamp() - REUSE_AFTER_DAYS * 86400
    old = [i for i in bank[(topic_id, level)][0] if i.id not in exclude
           and (i.last_used_at is None or i.last_used_at.timestamp() < cutoff)]
    return generate._mark_used(min(old, key=lambda i: i.last_used_at or datetime.min.replace(tzinfo=UTC))) \
        if old else None


def select_retest(db: Session, graph: Graph, attempt_id: int, exclude: set[int]) -> Item | None:
    """A re-test of a repo answer: an unseen bank question on the same idea (key concept), else
    any unseen one on that topic and level. None when the bank has none left (its page then asks
    for a top-up)."""
    from swe_tutor.llm import generate

    attempt = db.get(Attempt, attempt_id)
    if attempt is None:
        return None
    item = attempt.item
    repo = for_topic(db, graph, item.topic_id)
    bank = generate.load_bank(db, {(item.topic_id, item.level)})
    kinds = list({i.kind for i in bank[(item.topic_id, item.level)][0]})
    off = {i.id for i in bank[(item.topic_id, item.level)][0] if not eligible(i, repo)}
    unseen = generate.unseen_items(db, item.topic_id, item.level, kinds, exclude | off | {item.id}, bank)
    concept = (item.data or {}).get("key_concept")
    same = [i for i in unseen if concept and (i.data or {}).get("key_concept") == concept]
    found = same or unseen
    return generate._mark_used(found[0]) if found else None


def stock(db: Session, graph: Graph, repo: Repo) -> list[dict[str, Any]]:
    """For each of the repo's topics and levels up to its target: unseen questions left and
    whether its lesson is there. Those with none left need a top-up from Claude Code."""
    from swe_tutor.db.models import Lesson
    from swe_tutor.llm import generate

    topics = repo_topics(graph, repo)
    target = 5 if is_folded(repo) else target_for(repo.modes or []) or 0
    pairs = {(t, lvl) for t in topics for lvl in range(1, min(target, graph.topics[t].target_level) + 1)}
    bank = generate.load_bank(db, pairs)
    lessons = {(lt, ll) for lt, ll in db.execute(select(Lesson.topic_id, Lesson.level).where(Lesson.topic_id.in_(topics)))}
    out = []
    for t, lvl in sorted(pairs, key=lambda p: (topics.index(p[0]), p[1])):
        items, attempted = bank[(t, lvl)]
        items = [i for i in items if i.repo_id == repo.id and eligible(i, repo)]
        unseen = sum(1 for i in items if i.id not in attempted)
        out.append({"topic_id": t, "level": lvl, "questions": len(items), "unseen": unseen,
                    "lesson": (t, lvl) in lessons, "needs_topup": unseen == 0 or (t, lvl) not in lessons})
    return out


# ---------------------------------------------------------------- interviewer exchanges

# The steps where a question with follow-ups becomes an exchange (not reviews or quick checks, which
# test recall).
EXCHANGE_STEPS = ("practice", "try_first", "remediation", "retest")


# A change task's plan: at most this many follow-ups before the editor opens.
PLAN_FOLLOW_UPS = 2


def plan_follow_up(item: Item, plan: str, answered: list[dict[str, Any]], skeptical: bool = False) -> str | None:
    """The interviewer's next question on a change task's plan, before the editor opens, or None:
    picked from the task's own follow-ups, at most PLAN_FOLLOW_UPS."""
    from swe_tutor.llm import interview as iv

    options = (item.data.get("plan") or {}).get("follow_ups") or []
    if len(answered) >= PLAN_FOLLOW_UPS:
        return None
    index = {f["question"]: i for i, f in enumerate(options)}
    exchange: list[dict[str, Any]] = [{"by": "learner", "response": {"text": plan}}]
    for a in answered:
        if a.get("question") in index:
            exchange += [{"by": "interviewer", "n": index[a["question"]], "text": a["question"]},
                         {"by": "learner", "response": {"text": str(a.get("answer") or "")}}]
    n = iv.pick_followup(item, exchange, options, skeptical=skeptical)
    return None if n is None else options[n]["question"]


def exchange_from(mode: str | None) -> int:
    """The level from which a question of this mode with follow-ups is an interviewer exchange."""
    return EXCHANGE_FROM_MODE.get(mode or "mastery", EXCHANGE_FROM)


def is_exchange(item: Item) -> bool:
    data = item.data or {}
    meta = data.get("interview") or {}
    return item.repo_id is not None and item.level >= exchange_from(data.get("mode")) and bool(meta.get("follow_ups"))


def as_exchange(step: dict[str, Any], item: Item) -> dict[str, Any]:
    """A step served a question with follow-ups, as an interviewer exchange (engine/interview.py):
    your answer, up to three follow-ups, one mark for it all."""
    meta = item.data.get("interview") or {}
    return {**step, "type": "interview", "context": step["type"], "application_id": None,
            "round": meta.get("round", "knowledge"), "repo": item.data.get("repo"), "exchange": []}


# ---------------------------------------------------------------- sessions


def next_own(graph: Graph, edges: dict[str, int], repo: Repo) -> str | None:
    """The first of its own topics, in reading order, not yet at its depth: what its sessions work towards."""
    return next((t for t in repo_topics(graph, repo) if edges.get(t, 0) < graph.topics[t].target_level), None)


def on_the_way(graph: Graph, edges: dict[str, int], repo: Repo) -> dict[str, Any] | None:
    """What stands between you and its next topic of its own: the curriculum topics its sessions
    teach first (`plan_session`), most fundamental first, each with how deep it has to go. None
    while its next topic is open (or it isn't studying its topics)."""
    from swe_tutor.engine.frontier import path_order, path_to

    if not studies_topics(repo) or (first := next_own(graph, edges, repo)) is None:
        return None
    need = {t: lvl for t, lvl in path_to(graph, edges, first).items() if not is_repo_topic(graph, t)}
    if not need:
        return None
    steps = [{"id": t, "name": graph.topics[t].name, "edge": edges.get(t, 0), "need": need[t]}
             for t in path_order(graph, need)]
    return {"towards": {"id": first, "name": graph.topics[first].name}, "steps": steps,
            "levels_left": sum(s["need"] - s["edge"] for s in steps)}


def plan_session(db: Session, graph: Graph, repo: Repo, minutes: int | None = None) -> list[dict[str, Any]]:
    """A repo session: its topics' due reviews, then lessons and practice on the next of its own
    topics you can start (up to SESSION_TOPICS), in reading order. While none can start yet (their
    concepts aren't deep enough), lessons on the concept topics in the way instead, then other open
    concepts it uses (up to CONCEPT_TOPICS in all): those are curriculum topics, taught as usual."""
    from swe_tutor.engine import scheduler, stats
    from swe_tutor.engine import session as sess
    from swe_tutor.engine.frontier import beginner, compute_frontier, path_order, path_to

    edges = mastery.topic_edges(db)
    own = repo_topics(graph, repo)
    mine = set(own)
    reviews = [{"type": "review", "topic_id": u.topic_id, "level": u.level}
               for u in scheduler.due_units(db, limit=200) if u.topic_id in mine][:8]
    studied = stats.studied_lessons(db)
    steps: list[dict[str, Any]] = list(reviews)
    picks: list[tuple[str, int]] = []
    if studies_topics(repo):
        open_now = {f.topic_id: f for f in compute_frontier(graph, edges, track_filter=track_id(repo))}
        picks = [(t, open_now[t].level) for t in own if t in open_now][:SESSION_TOPICS]
    towards = None
    if not picks:
        # Nothing of its own open yet: the concepts in the way of the first locked topic (or, in
        # Concepts mode alone, the concepts it uses that aren't deep enough yet).
        first_locked = next_own(graph, edges, repo)
        need = path_to(graph, edges, first_locked) if first_locked and studies_topics(repo) else {}
        if need:
            towards = {"id": first_locked, "name": graph.topics[first_locked].name}
        else:
            need = {t: graph.topics[t].target_level for t in concept_topics(graph, repo)
                    if edges.get(t, 0) < graph.topics[t].target_level}
        frontier = {f.topic_id: f for f in compute_frontier(graph, edges)}
        on_way = [t for t in path_order(graph, need) if t in frontier and not is_repo_topic(graph, t)]
        # A chain of prerequisites often has only one or two open at a time: the other open concepts
        # the codebase relies on (not yet at their depth) fill the session after them.
        others = [t for t in concept_topics(graph, repo) if t in frontier and t not in on_way
                  and edges.get(t, 0) < graph.topics[t].target_level]
        picks = [(t, frontier[t].level) for t in (on_way + others)[:CONCEPT_TOPICS]]
    for topic_id, level in picks:
        block = sess.topic_block(db, topic_id, level, studied, beginner=beginner(graph, edges, topic_id))
        # What it's for: a lesson on Python expressions in a News Analyser session says so.
        steps += [{**st, "towards": towards} for st in block] if towards else block
    steps = [{**st, "repo": repo.slug} for st in steps]
    return sess.fit_to_minutes(steps, minutes) if minutes else steps


def start_session(db: Session, repo: Repo, minutes: int | None = None) -> StudySession:
    from swe_tutor.engine import session as sess
    from swe_tutor.engine.graph import load_graph

    sess.end_stale(db)
    for open_one in db.scalars(select(StudySession).where(StudySession.ended_at.is_(None),
                                                          StudySession.kind.not_in(("pocket", "interview")))):
        sess.end(db, open_one)
    graph = load_graph(db)
    s = StudySession(kind="codebase", state={"queue": plan_session(db, graph, repo, minutes), "current": None,
                                             "history": [], "requeued": [], "practice_counts": {},
                                             "repo": repo.slug})
    db.add(s)
    db.flush()
    return s


def concept_diagnostic(db: Session, repo: Repo) -> StudySession:
    """A diagnostic over just the curriculum topics this repo relies on (its own topics start
    unknown), so their lessons skip what you already know."""
    from swe_tutor.engine import session as sess
    from swe_tutor.engine.graph import load_graph

    graph = load_graph(db)
    return sess.start_diagnostic(db, None, topics=concept_topics(graph, repo), label=repo.slug)


# ---------------------------------------------------------------- the page


def summary(db: Session, graph: Graph, repo: Repo, edges: dict[str, int] | None = None) -> dict[str, Any]:
    """A repo as listed: its modes, how far through its topics and concepts you are."""
    edges = mastery.topic_edges(db) if edges is None else edges
    own = repo_topics(graph, repo)
    concepts = concept_topics(graph, repo)
    target = (max((graph.topics[t].target_level for t in own), default=None) if is_folded(repo)
              else target_for(repo.modes or []))
    profile = repo.profile or {}
    return {
        "id": repo.id, "slug": repo.slug, "name": repo.name, "source": repo.source, "location": repo.location,
        "commit": repo.commit_sha, "scope": repo.scope, "owner": repo.owner, "private": repo.private,
        "status": repo.status, "modes": repo.modes or [], "target": target,
        "headline": str(profile.get("overview", {}).get("one_line", "") if isinstance(profile.get("overview"), dict)
                        else "")[:300],
        "progress": {
            "topics": {"total": len(own), "done": sum(1 for t in own if target and edges.get(t, 0) >= min(
                target, graph.topics[t].target_level))},
            "concepts": {"total": len(concepts),
                         "done": sum(1 for t in concepts if edges.get(t, 0) >= graph.topics[t].target_level)},
        },
        "folded_into": graph.tracks[track_id(repo)].name if is_folded(repo) and track_id(repo) in graph.tracks else None,
        "application_id": repo.application_id,
        "imported_at": repo.imported_at.isoformat() if repo.imported_at else None,
        "created_at": repo.created_at.isoformat() if repo.created_at else None,
    }
