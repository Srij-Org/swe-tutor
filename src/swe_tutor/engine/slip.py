"""Silly mistakes: a miss you misread, erased while its result is still on screen.

Misreading a question shouldn't set back a level you know: the miss resets its streak, lowers its
belief, can rate its review Again (and, after one slip already forgiven, lose it) and queues a
re-test. So just before an answer is applied (session._submit) this keeps what the answer can
change: the session's state, the mastery rows and review units of the topic, its prerequisites and
(for a codebase question) the curriculum topics it counts for, and where the review and progress
logs stood. Pressing "Silly mistake" puts all of that back, discounts the answer and moves on, as
if the question had never been asked (a review stays due and comes back another time).

Only while the result is on screen: nothing else has happened since, so the undo is exact. The
answer is kept, marked `slip`, so the slips on a topic can be counted.
"""

import copy
from datetime import datetime
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from swe_tutor.db.models import (
    Attempt,
    Item,
    Mastery,
    Misconception,
    ProgressEvent,
    ReviewLog,
    ReviewUnit,
    StudySession,
)
from swe_tutor.engine import mastery
from swe_tutor.engine.graph import Graph

# Steps whose answer can be erased. Not diagnostics (one answer settles a chain of topics), pretests
# (no evidence anyway), test-outs (judged across several answers), interviews, write-ups, the
# coding block, builds or LeetCode (their own flows).
SLIP_STEPS = frozenset({"practice", "try_first", "check", "review", "recall", "remediation", "retry", "retest"})
UNDO_KEY = "slip_undo"


def _encode(value: Any) -> Any:
    return {"$dt": value.isoformat()} if isinstance(value, datetime) else value


def _decode(value: Any) -> Any:
    return datetime.fromisoformat(value["$dt"]) if isinstance(value, dict) and set(value) == {"$dt"} else value


def _values(row: Any) -> dict[str, Any] | None:
    if row is None:
        return None
    return {c.key: _encode(getattr(row, c.key)) for c in row.__table__.columns if not c.primary_key}


def _put(db: Session, model: Any, key: tuple[str, int], values: dict[str, Any] | None) -> None:
    """Make the row at `key` what it was: gone if it wasn't there, else its old values."""
    row = db.get(model, key)
    if values is None:
        if row is not None:
            db.delete(row)
        return
    if row is None:
        row = model(topic_id=key[0], level=key[1])
        db.add(row)
    for name, value in values.items():
        setattr(row, name, copy.deepcopy(_decode(value)))
    if model is ReviewUnit:
        flag_modified(row, "card")


def _topics(graph: Graph, item: Item) -> list[str]:
    """The topics an answer to this item can move: its own, its prerequisites' (credit and implicit
    reviews) and, for a codebase question, the curriculum topics it counts for."""
    topics = {item.topic_id} | {e.prereq_id for e in graph.prereqs.get(item.topic_id, [])}
    if item.repo_id is not None:
        from swe_tutor.engine.codebase import _concept_ref

        data = item.data or {}
        refs = [*(data.get("concept_topics") or []), *(r for r in data.get("rubric_topics") or [] if r)]
        topics |= {_concept_ref(r)[0] for r in refs}
    return sorted(t for t in topics if t)


def take(db: Session, s: StudySession, graph: Graph, step: dict[str, Any], item: Item) -> dict[str, Any] | None:
    """What an answer to this step can change, kept just before it's applied (None: a step whose
    answer can't be erased)."""
    from swe_tutor.engine import mock

    if step.get("type") not in SLIP_STEPS or mock.running(s):
        return None
    topics = _topics(graph, item)
    levels = [(t, lv) for t in topics for lv in range(1, mastery.MAX_LEVEL + 1)]
    mastery.with_concepts(db, topics)  # read once here, not row by row below
    misconception = db.get(Misconception, step["misconception"]) if step.get("misconception") else None
    return {
        "state": copy.deepcopy({k: v for k, v in (s.state or {}).items() if k != UNDO_KEY}),
        "topics": topics,
        "mastery": {f"{t}:{lv}": _values(db.get(Mastery, (t, lv))) for t, lv in levels},
        "units": {f"{t}:{lv}": _values(db.get(ReviewUnit, (t, lv))) for t, lv in levels},
        "review_log": db.scalar(select(func.max(ReviewLog.id))) or 0,
        "progress": db.scalar(select(func.max(ProgressEvent.id))) or 0,
        "misconception": None
        if misconception is None
        else {
            "id": misconception.id,
            "rights": misconception.rights,
            "due": _encode(misconception.due),
            "fixed_at": _encode(misconception.fixed_at),
        },
    }


def erasable(attempt: Attempt) -> bool:
    """A miss you didn't say you didn't know, on a step whose answer can be erased."""
    return (
        attempt.context in SLIP_STEPS
        and attempt.score < mastery.CORRECT_SCORE
        and not attempt.dont_know
        and not attempt.slip
    )


def _key(key: str) -> tuple[str, int]:
    topic_id, _, level = key.rpartition(":")
    return topic_id, int(level)


def undo(db: Session, attempt_id: int) -> dict[str, Any]:
    """Erase a miss still on screen: put back what it set off, discount it and clear the step, so the
    session's next step comes after it. Returns `slips`: how many answers on this topic you've marked
    so. Serving that next step is left to the caller: it can need Claude, and a failure there must not
    undo (or half-undo) the erasing."""
    attempt = db.get(Attempt, attempt_id)
    if attempt is None:
        raise ValueError("That answer wasn't found.")
    if attempt.slip:
        raise ValueError("This answer is already marked as a silly mistake.")
    if attempt.score >= mastery.CORRECT_SCORE:
        raise ValueError("A right answer has nothing to erase.")
    if attempt.dont_know:
        raise ValueError("\"I don't know\" is an honest answer, not a slip: it can't be erased.")
    if attempt.context not in SLIP_STEPS:
        raise ValueError("Answers here can't be marked as a silly mistake.")
    s = db.get(StudySession, attempt.session_id) if attempt.session_id else None
    state = (s.state or {}) if s is not None else {}
    snap = state.get(UNDO_KEY)
    if (
        s is None
        or snap is None
        or snap.get("attempt_id") != attempt.id
        or (state.get("current") or {}).get("attempt_id") != attempt.id
    ):
        raise ValueError("Only the answer on screen can be marked as a silly mistake.")

    put_back(db, snap)
    attempt.discounted = True
    attempt.slip = True
    s.state = {**copy.deepcopy(snap["state"]), "current": None}
    flag_modified(s, "state")
    db.flush()
    return {"slips": count(db, attempt.item.topic_id)}


def put_back(db: Session, snap: dict[str, Any]) -> None:
    """The mastery rows, review units, logs and misconception check an answer changed, as they were just
    before it was applied (`take`). The session's state is the caller's: `snap["state"]`."""
    for key, values in snap["mastery"].items():
        _put(db, Mastery, _key(key), values)
    for key, values in snap["units"].items():
        _put(db, ReviewUnit, _key(key), values)
    topics = snap["topics"]
    for log in db.scalars(select(ReviewLog).where(ReviewLog.id > snap["review_log"], ReviewLog.topic_id.in_(topics))):
        db.delete(log)
    for event in db.scalars(
        select(ProgressEvent).where(ProgressEvent.id > snap["progress"], ProgressEvent.topic_id.in_(topics))
    ):
        db.delete(event)
    if snap.get("misconception"):
        m = db.get(Misconception, snap["misconception"]["id"])
        if m is not None:
            m.rights = snap["misconception"]["rights"]
            m.due = _decode(snap["misconception"]["due"])
            m.fixed_at = _decode(snap["misconception"]["fixed_at"])
    db.flush()


def count(db: Session, topic_id: str) -> int:
    """Answers on this topic you've marked as silly mistakes."""
    return (
        db.scalar(
            select(func.count())
            .select_from(Attempt)
            .join(Item, Item.id == Attempt.item_id)
            .where(Item.topic_id == topic_id, Attempt.slip.is_(True))
        )
        or 0
    )
