"""A general timed mock interview (docs/INTERVIEWS.md): the rounds you choose, as one sitting.

You pick a length (MOCK_LENGTHS) and the rounds. The mock asks them in an interview's order:
**knowledge** (a few quick role questions), then one **coding** question whose hidden tests decide
it, then an **AI-allowed coding** round if you choose one (a small project changed with the AI
assistant beside you, from the practice bank: llm/interview.py grade_ai_round marks it), then one
**design** question asked whole, every section in turn. Questions come from the
application's own bank first, then the built-in practice bank (or the practice bank alone, with no
application), never written on the spot: a timer can't wait for a writer. A round that doesn't
fit the length, or has nothing written for it yet, is left out and named in the debrief.

The timer, the held-back marks and the debrief by round are engine/mock.py's. A mock is an
interview session with `state["mock"]`; `interview.refill` leaves it alone (a drill keeps topping
itself up, a mock asks only what it planned). No model calls here.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Item, JobApplication, StudySession
from swe_tutor.engine import interview, ladder

MOCK_LENGTHS = (45, 60, 90)
ROUND_ORDER = ("knowledge", "coding", "ai", "design")
KNOWLEDGE_QUESTIONS = 3
# Kinds a mock can't ask in the app: a link out to LeetCode is answered elsewhere.
NOT_IN_A_MOCK = ("linkout",)


def _bank(db: Session, app: JobApplication, rnd: str) -> list[Item]:
    """An application's unanswered questions for a round, first in a design set (or alone). The
    AI round ("ai") asks coding questions written for it (interview.is_ai_round), and only it does."""
    answered = interview._answered_ids(db, app.id)
    rows = db.scalars(select(Item).where(Item.application_id == app.id, Item.retired.is_(False)).order_by(Item.id))
    out = []
    for i in rows:
        meta = i.data.get("interview") or {}
        if meta.get("round") != ("coding" if rnd == "ai" else rnd) or i.id in answered or i.kind in NOT_IN_A_MOCK:
            continue
        if interview.is_ai_round(i) != (rnd == "ai"):
            continue
        if meta.get("term"):
            continue  # a key-term check (a card, then a one-minute question): drills teach those
        if rnd == "design" and not (meta.get("set") and (meta.get("stage") or 0) == 0):
            continue  # a mock's design question is a whole one
        if rnd == "coding" and not (i.kind == "code" and i.data.get("tests")):
            continue  # its hidden tests decide it
        if rnd != "design" and meta.get("set"):
            continue
        out.append(i)
    return out


def _minutes(app: JobApplication | None, item: Item, rnd: str) -> int:
    meta = item.data.get("interview") or {}
    if meta.get("minutes"):
        return int(meta["minutes"])
    if app is not None and rnd in interview.round_types(app):
        return int(interview.round_info(app, rnd)["minutes"])
    return interview.DEFAULT_MINUTES[rnd]


def _round_minutes(app: JobApplication | None, rnd: str) -> int:
    if app is not None and rnd in interview.round_types(app):
        return int(interview.round_info(app, rnd)["minutes"])
    return interview.DEFAULT_MINUTES[rnd]


def _round_steps(
    db: Session, owner: JobApplication, rnd: str, picks: list[Item], app: JobApplication | None
) -> list[dict[str, Any]]:
    if rnd != "design":
        # (The debrief names an AI round as one: its questions are coding ones.)
        return [interview._step(owner, i, mock=True, budget=_minutes(app, i, rnd), **({"mock_round": rnd} if rnd == "ai" else {}))
                for i in picks]
    first = picks[0]
    stages = interview.set_items(db, first)
    ordered = [stages[k] for k in sorted(stages)]
    # Each section has its own time (a set's stages say theirs); else the round's, shared out.
    share = max(1, round(_round_minutes(app, "design") / len(ordered)))
    return [
        interview._step(
            owner,
            i,
            mock=True,
            budget=int((i.data.get("interview") or {}).get("minutes") or share),
            rung=ladder.TOP,
            section=interview.section_of(i),
            unit_start=n == 0,
            unit_end=n == len(ordered) - 1,
        )
        for n, i in enumerate(ordered)
    ]


def plan_mock(
    db: Session, app: JobApplication | None, minutes: int, rounds: list[str]
) -> tuple[list[dict[str, Any]], list[str]]:
    """The mock's steps, in round order, and the rounds left out (and why)."""
    owners = [a for a in (app, interview.practice_app(db)) if a is not None]
    steps: list[dict[str, Any]] = []
    dropped: list[str] = []
    used = 0
    for rnd in [r for r in ROUND_ORDER if r in set(rounds)]:
        want = KNOWLEDGE_QUESTIONS if rnd == "knowledge" else 1
        picks: list[Item] = []
        owner = None
        for o in owners:  # the application's own questions first, then the practice bank's
            found = _bank(db, o, rnd)[:want]
            if found:
                picks, owner = found, o
                break
        if owner is None:
            dropped.append(f"{rnd} (no questions written yet)")
            continue
        planned = _round_steps(db, owner, rnd, picks, app)
        cost = sum(st["budget"] for st in planned)
        while rnd == "knowledge" and len(planned) > 1 and used + cost > minutes:
            planned, cost = planned[:-1], cost - planned[-1]["budget"]  # fewer knowledge questions
        if used + cost > minutes:
            dropped.append(f"{rnd} (didn't fit {minutes} minutes)")
            continue
        steps += planned
        used += cost
    return steps, dropped


def start_mock(db: Session, app: JobApplication | None, minutes: int, rounds: list[str]) -> StudySession:
    """Plan and open a mock (an open drill or mock ends first)."""
    from swe_tutor.engine import session as study

    if minutes not in MOCK_LENGTHS:
        raise ValueError(f"A mock is {', '.join(map(str, MOCK_LENGTHS))} minutes long")
    unknown = [r for r in rounds if r not in ROUND_ORDER]
    if unknown or not rounds:
        raise ValueError(f"Rounds are {', '.join(ROUND_ORDER)}")
    if app is not None and (app.status != "active" or app.reviewed_at is None):
        raise ValueError("Check this application's profile first (Looks right), then start a mock.")
    for open_one in db.scalars(
        select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind == "interview")
    ):
        study.end(db, open_one)
    steps, dropped = plan_mock(db, app, minutes, rounds)
    if not steps:
        raise ValueError("No questions written yet for those rounds: run a drill first, or choose others.")
    owner = app or interview.practice_app(db)
    now = datetime.now(UTC)
    s = StudySession(
        kind="interview",
        state={
            "queue": steps,
            "current": None,
            "history": [],
            "requeued": [],
            "practice_counts": {},
            "interview": {
                "application_id": owner.id if owner else None,
                "since_resolve": 9,
                "since_cv": 0,
                "last_round": None,
            },
            "mock": {
                "minutes": minutes,
                "rounds": [r for r in ROUND_ORDER if r in set(rounds)],
                "dropped": dropped,
                "started_at": now.isoformat(),
                "deadline": (now + timedelta(minutes=minutes)).isoformat(),
                "planned": len(steps),
            },
        },
    )
    db.add(s)
    db.flush()
    return s
