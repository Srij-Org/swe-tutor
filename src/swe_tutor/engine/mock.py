"""What every timed mock shares (a codebase's, engine/codebase_mock.py; a general interview's,
engine/interview_mock.py): one timer from the start, answers held back until the end, and a debrief.

A mock is a session with `state["mock"]`: `minutes`, `started_at`, `deadline`, `planned` and
`dropped` (what didn't fit, said in the debrief). Its steps carry `mock: True` and a `budget` in
minutes, and a label: `prep` (a codebase task type) or `round` (an interview round).

- Once the deadline passes you may finish the answer you're on, but nothing new starts
  (`session.current` ends the session).
- Each answer is marked when sent, so mastery moves as usual, but the reply only says it's recorded
  (`hold`); the interviewer's follow-ups still come through.
- The debrief lists every question planned, its mark, feedback and time against its budget, and
  counts a question not reached as 0.

No model calls here.
"""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, StudySession
from swe_tutor.engine import mastery


def _tests_passed(f: dict[str, Any]) -> bool | None:
    """Whether an answer's tests passed: a change task's repo tests, or a coding question's own."""
    if (f.get("repo_tests") or {}).get("ran"):
        return bool(f["repo_tests"].get("passed"))
    cases = f.get("tests")
    if isinstance(cases, list) and cases:
        return all(c.get("passed") for c in cases if isinstance(c, dict))
    return None


def is_mock(s: StudySession) -> bool:
    return bool((s.state or {}).get("mock"))


def running(s: StudySession) -> bool:
    """A mock still under way: its answers are held back."""
    return is_mock(s) and s.ended_at is None


def over(s: StudySession, now: datetime | None = None) -> bool:
    """Its time has run out (no new question starts)."""
    mock = (s.state or {}).get("mock")
    if not mock:
        return False
    return (now or datetime.now(UTC)) >= datetime.fromisoformat(mock["deadline"])


def clock(s: StudySession) -> dict[str, Any] | None:
    """What the session page's timer shows."""
    mock = (s.state or {}).get("mock")
    if not mock:
        return None
    return {"minutes": mock["minutes"], "deadline": mock["deadline"], "started_at": mock["started_at"]}


def hold(s: StudySession, result: dict[str, Any]) -> dict[str, Any]:
    """An answer's reply during a mock: recorded, nothing about how it went. A follow-up from the
    interviewer still comes through (it's the interview going on)."""
    if not running(s) or not result.get("attempt_id") or result.get("followup"):
        return result
    return {
        "attempt_id": result["attempt_id"],
        "item_id": result.get("item_id"),
        "held": True,
        "score": None,
        "feedback": {},
        "mastery": None,
        "newly_mastered": False,
        "knocked_out": [],
        "high_confidence_error": False,
        "tutor_help": 0,
    }


def debrief(db: Session, s: StudySession) -> dict[str, Any]:
    """The mock's debrief: every question planned (answered or not), its mark, feedback and time."""
    mock = s.state["mock"]
    history = [h for h in s.state.get("history", []) if h.get("mock") and h.get("attempt_id")]
    attempts = {a.id: a for a in db.scalars(select(Attempt).where(Attempt.session_id == s.id))}
    left = [
        st
        for st in [s.state.get("current"), *s.state.get("queue", [])]
        if st and st.get("mock") and not st.get("attempt_id") and not st.get("answered")
    ]
    ids = [h["item_id"] for h in history] + [st["item_id"] for st in left]
    items = {i.id: i for i in db.scalars(select(Item).where(Item.id.in_(ids)))} if ids else {}
    rows = []
    for h in history:
        a, item = attempts.get(h["attempt_id"]), items.get(h["item_id"])
        if a is None or item is None:
            continue
        f = a.feedback or {}
        rows.append(
            {
                "task": h.get("prep") or h.get("mock_round") or h.get("round"),
                "item_id": item.id,
                "kind": item.kind,
                "prompt": item.prompt[:280],
                "score": a.score,
                "verdict": f.get("verdict"),
                "feedback": f.get("feedback") or "",
                "missing": f.get("missing") or [],
                "minutes": round((a.duration_ms or 0) / 60000, 1),
                "budget": h.get("budget"),
                "reached": True,
                "tests": _tests_passed(f),
            }
        )
    for st in left:
        item = items.get(st["item_id"])
        if item is not None:
            rows.append(
                {
                    "task": st.get("prep") or st.get("mock_round") or st.get("round"),
                    "item_id": item.id,
                    "kind": item.kind,
                    "prompt": item.prompt[:280],
                    "score": 0.0,
                    "verdict": None,
                    "feedback": "",
                    "missing": [],
                    "minutes": 0,
                    "budget": st.get("budget"),
                    "reached": False,
                    "tests": None,
                }
            )
    started = datetime.fromisoformat(mock["started_at"])
    ended = s.ended_at or datetime.now(UTC)
    if ended.tzinfo is None:
        ended = ended.replace(tzinfo=UTC)
    return {
        "minutes": mock["minutes"],
        "took": round((ended - started).total_seconds() / 60, 1),
        "out_of_time": over(s, ended),
        "score": round(sum(r["score"] for r in rows) / len(rows), 3) if rows else None,
        "right": sum(1 for r in rows if r["score"] >= mastery.CORRECT_SCORE),
        "questions": rows,
        "dropped": mock.get("dropped", []),
    }
