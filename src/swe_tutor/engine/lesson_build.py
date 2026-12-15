"""Building a suggested lesson (llm/lesson_suggestions.py), and studying it.

Build is the learner's decision: they can change the title and what it covers first. It uses the
topic that already teaches the skill, or adds the one proposed to their additions file
(data/added-topics.yaml, as catch-ups do), then writes one lesson around the gap. The lesson still
teaches its whole level, since the latest lesson on a level is the one every session shows. It's on
the next level to learn, or on the suggested one again when that's already passed (a refresher).

Studying it is a custom session (engine/custom.py) with a fixed goal: what the topic builds on
(checked, taught only if missed), the built lesson with practice, then on to the suggested level.
Lessons still to be written on the way are written around the same gap (`focus`)."""

import re
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.subjects import SWE_ID
from swe_tutor.db.models import Lesson, LessonSuggestion, StudySession
from swe_tutor.engine import mastery
from swe_tutor.engine.graph import Graph, load_graph

MAX_TITLE, MAX_COVERS, MAX_COVER = 120, 6, 200
NEW_TOPIC_TARGET = 3


def _prefix(graph: Graph, track_id: str) -> str:
    """The id prefix most of a track's topics share ("tool" for tool-pytest)."""
    starts = [t.split("-")[0] for t in graph.track_topics(track_id)]
    return max(set(starts), key=starts.count) if starts else track_id


def _because(source: dict[str, Any]) -> str:
    if source.get("kind") == "request":
        return "A lesson you asked for"
    if source.get("kind") == "follow_on":
        return f"Builds on your lesson {source['title']}"
    return f"A lesson you built from a review of {source.get('title', 'your code')}"


def _add_topic(db: Session, graph: Graph, row: LessonSuggestion, name: str) -> str:
    """The proposed topic, added to the curriculum: its id (an existing topic's, if one has the name)."""
    from swe_tutor.engine import catchup

    for t in graph.topics.values():
        if t.name.lower() == name.lower():
            return t.id
    p = row.proposal
    base = f"{_prefix(graph, p['track_id'])}-{re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')[:48].strip('-') or 'topic'}"
    topic_id, n = base, 2
    while topic_id in graph.topics:
        topic_id, n = f"{base}-{n}", n + 1
    came_from = row.sources[-1] if row.sources else {}
    # What it grew out of ("Build on this"): the lessons it follows, as deep as each was taught (2 at
    # most, so one long topic never holds up the next).
    grew_from = [db.get(LessonSuggestion, i) for i in [*p.get("builds_on", []), *p.get("after", [])]]
    links = {x: x for x in p.get("prereq_ids", []) if x in graph.topics}
    links |= {r.topic_id: f"{r.topic_id}@{min(r.level, 2)}" for r in grew_from
              if r is not None and r.status in ("built", "studied") and r.topic_id in graph.topics}
    added = catchup.add_topics(db, [{
        "track": p["track_id"], "id": topic_id, "name": name, "summary": p.get("summary", ""),
        "concepts": p.get("key_terms", []), "prereqs": list(links.values()),
        "target_level": NEW_TOPIC_TARGET, "added": date.today().isoformat(),
        "because": _because(came_from)}])
    if not added:
        raise ValueError("This topic doesn't fit the curriculum as proposed. Dismiss it, or ask for the lesson in your own words.")
    return topic_id


def _focus_text(title: str, covers: list[str], why: str) -> str:
    return (f"\n\nThe learner chose to build this lesson: \"{title}\".\nWhat showed they need it: {why}\n"
            + ("It should cover: " + "; ".join(covers) + ".\n" if covers else "")
            + "Teach the whole level as usual, but build the hook, worked examples and questions around this gap, so "
            "they can apply it straight away. Make up a similar example of your own: never refer to their code, files "
            "or project.")


def focus(db: Session, topic_id: str, level: int) -> str:
    """What a lesson on this level should be built around: lessons built on the topic, not studied yet."""
    rows = db.scalars(select(LessonSuggestion).where(
        LessonSuggestion.topic_id == topic_id, LessonSuggestion.level >= level, LessonSuggestion.status == "built")
        .order_by(LessonSuggestion.id))
    return "".join(_focus_text(r.title, r.covers, r.sources[-1]["why"] if r.sources else "") for r in rows)


def build(db: Session, suggestion_id: int, title: str, covers: list[str]) -> LessonSuggestion:
    """Write a suggestion's lesson, as edited. Building one already built changes nothing. If Claude
    can't write it, the suggestion stays (with its new topic, if it needed one) to try again."""
    from swe_tutor.llm import generate
    from swe_tutor.vault.notes import read_my_notes

    row = db.get(LessonSuggestion, suggestion_id)
    if row is None:
        raise ValueError("That suggestion is gone.")
    if row.status in ("built", "studied"):
        return row
    title = " ".join(title.split())[:MAX_TITLE]
    if not title:
        raise ValueError("Give the lesson a title.")
    covers = [c for c in (" ".join(c.split())[:MAX_COVER] for c in covers) if c][:MAX_COVERS]
    graph = load_graph(db, SWE_ID)
    if row.topic_id is None:
        # A title you changed names the topic too.
        row.topic_id = _add_topic(db, graph, row, title if title != row.title else row.proposal["name"])
        graph = load_graph(db, SWE_ID)
    if row.topic_id not in graph.topics:
        raise ValueError("The topic this lesson was for is no longer in the curriculum.")
    row.title, row.covers = title, covers
    edges = mastery.topic_edges(db)
    level = min(row.level, edges.get(row.topic_id, 0) + 1)
    notes = read_my_notes(graph.topics[row.topic_id])
    text = _focus_text(title, covers, row.sources[-1]["why"] if row.sources else "")
    db.commit()  # never hold a write lock during a Claude call
    lesson = generate.get_lesson(db, graph, edges, row.topic_id, level, "worked", notes, regenerate=True, focus=text)
    row.lesson_id, row.status = lesson.id, "built"
    db.flush()
    return row


def _path(db: Session, graph: Graph, row: LessonSuggestion, edges: dict[str, int]) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Every level to learn up to the suggested one, what it builds on first, and how deep each of
    those is needed. Empty when that level is already passed."""
    from swe_tutor.engine import custom

    p = custom.plan(db, graph, [row.topic_id], [], custom.MAX_MINUTES, edges)
    path = [e for e in p.path if e["topic_id"] != row.topic_id or e["level"] <= row.level]
    return (path if edges.get(row.topic_id, 0) < row.level else []), p.need


def checks_first(db: Session, graph: Graph, row: LessonSuggestion, edges: dict[str, int]) -> int:
    """How many topics a session on it checks before the lesson."""
    return len({e["topic_id"] for e in _path(db, graph, row, edges)[0]} - {row.topic_id})


def study(db: Session, suggestion_id: int) -> StudySession:
    """Start a session on a built lesson."""
    from swe_tutor.engine import custom
    from swe_tutor.engine import session as sess

    row = db.get(LessonSuggestion, suggestion_id)
    lesson = db.get(Lesson, row.lesson_id) if row is not None and row.lesson_id else None
    if lesson is None:
        raise ValueError("Build this lesson first.")
    graph = load_graph(db)
    if not graph.in_scope(row.topic_id):
        raise ValueError("This lesson's topic isn't in the subject you're in.")
    edges = mastery.topic_edges(db)
    goal, need = _path(db, graph, row, edges)
    pinned = {"topic_id": row.topic_id, "level": lesson.level, "lesson_id": lesson.id}
    queue: list[dict[str, Any]] = []
    if lesson.level <= edges.get(row.topic_id, 0):  # a refresher: nothing on the path would show it
        base = {"topic_id": row.topic_id, "level": lesson.level, "refresher": True}
        queue = [{"type": "lesson", "style": "worked", **pinned, "refresher": True}] + [{"type": "practice", **base} for _ in range(3)]
    minutes = round(sum(custom.level_minutes(e["level"], e["check"]) for e in goal)) or custom.MIN_MINUTES
    sess.end_open(db, graph)
    sess._remember_subject(db, graph)
    s = StudySession(kind="custom", subject_id=graph.studying(), state={
        "queue": queue, "current": None, "history": [], "requeued": [], "practice_counts": {},
        "custom": {"picks": {"topics": [row.topic_id], "tracks": []}, "topics": [row.topic_id],
                   "minutes": max(custom.MIN_MINUTES, min(custom.MAX_MINUTES, minutes)), "style": "mixed",
                   "goal": goal, "need": need, "checked": [], "dropped": [], "blocks": {}, "last": None,
                   "left": len(goal), "built": {**pinned, "suggestion": row.id}}})
    db.add(s)
    db.flush()
    if not queue:
        custom.refill(db, graph, s)
    return s


def finished(db: Session, s: StudySession) -> dict[str, Any] | None:
    """A session on a built lesson has ended: it's studied once its every part has been seen. What
    the end screen says: the lesson, and the code that showed the gap, to go back to."""
    built = s.state["custom"].get("built")
    row = db.get(LessonSuggestion, built["suggestion"]) if built else None
    if row is None:
        return None

    def shows(step: dict[str, Any] | None) -> bool:
        return bool(step) and step.get("type") == "lesson" and step.get("lesson_id") == built["lesson_id"]

    left = [s.state.get("current"), *s.state.get("queue", [])]
    if any(map(shows, s.state.get("history", []))) and not any(map(shows, left)):
        row.status = "studied"
    back = {(x["kind"], x["title"]): {"kind": x["kind"], "title": x["title"]}
            for x in row.sources if x["kind"] in ("milestone", "leetcode")}
    return {"title": row.title, "studied": row.status == "studied", "back_to": list(back.values())}
