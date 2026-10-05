"""Spaced repetition with FSRS, plus implicit "knock-out" reviews.

Each (topic, level) the learner has mastered becomes a review unit with an FSRS card. A review
draws a fresh item for that unit, so you practise recalling the idea rather than memorising
one question's answer.

Implicit reviews (a simplified version of Math Academy's FIRe): successfully working on an
advanced topic exercises its prerequisites. Prerequisite units that are due soon and heavily
exercised (edge weight >= 0.5) get a "Good" review for free, which removes redundant reviews.
"""

from collections import defaultdict
from datetime import UTC, datetime, timedelta

from fsrs import Card, Rating, Scheduler
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import ReviewUnit
from swe_tutor.engine.graph import Graph

# Day-based scheduling only: in-session relearning is handled by the session planner, which
# re-queues a failed unit with a different item.
_scheduler = Scheduler(desired_retention=0.9, learning_steps=(), relearning_steps=(), enable_fuzzing=True)

KNOCKOUT_MIN_WEIGHT = 0.5
KNOCKOUT_WINDOW = timedelta(days=2)


def now_utc() -> datetime:
    return datetime.now(UTC)


def _as_utc(dt: datetime) -> datetime:
    # SQLite drops tzinfo; everything is stored as UTC.
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def rating_for(score: float, *, confidence: int | None, hints_used: int, assisted: bool, slow: bool) -> Rating:
    """Map a graded attempt to an FSRS rating."""
    if assisted or score < 0.6:
        return Rating.Again
    if score < 0.85 or hints_used > 0 or (confidence is not None and confidence <= 2):
        return Rating.Hard
    if confidence == 4 and not slow:
        return Rating.Easy
    return Rating.Good


def ensure_unit(db: Session, topic_id: str, level: int, when: datetime | None = None) -> ReviewUnit:
    """Create the review unit when a (topic, level) is first mastered."""
    unit = db.get(ReviewUnit, (topic_id, level))
    if unit is not None:
        return unit
    when = when or now_utc()
    card, _ = _scheduler.review_card(Card(), Rating.Good, when)
    unit = ReviewUnit(
        topic_id=topic_id,
        level=level,
        card=card.to_dict(),
        due=card.due,
        reps=1,
        lapses=0,
        implicit_reps=0,
        last_review=when,
    )
    db.add(unit)
    db.flush()
    return unit


def review(db: Session, unit: ReviewUnit, rating: Rating, when: datetime | None = None, implicit: bool = False) -> ReviewUnit:
    when = when or now_utc()
    card = Card.from_dict(unit.card)
    card, _ = _scheduler.review_card(card, rating, when)
    unit.card = card.to_dict()
    unit.due = card.due
    unit.last_review = when
    if implicit:
        unit.implicit_reps += 1
    else:
        unit.reps += 1
        if rating == Rating.Again:
            unit.lapses += 1
    db.flush()
    return unit


def knock_out_prerequisites(db: Session, graph: Graph, topic_id: str, when: datetime | None = None) -> list[tuple[str, int]]:
    """Give implicit reviews to heavily-exercised prerequisite units that are due soon."""
    when = when or now_utc()
    done = []
    for edge in graph.prereqs.get(topic_id, []):
        if edge.weight < KNOCKOUT_MIN_WEIGHT:
            continue
        for level in range(1, edge.required_level + 1):
            unit = db.get(ReviewUnit, (edge.prereq_id, level))
            if unit is not None and _as_utc(unit.due) <= when + KNOCKOUT_WINDOW:
                review(db, unit, Rating.Good, when, implicit=True)
                done.append((edge.prereq_id, level))
    return done


def due_units(db: Session, when: datetime | None = None, limit: int = 50) -> list[ReviewUnit]:
    when = when or now_utc()
    stmt = select(ReviewUnit).where(ReviewUnit.due <= when).order_by(ReviewUnit.due).limit(limit)
    return list(db.scalars(stmt))


def interleave(units: list[ReviewUnit], graph: Graph) -> list[ReviewUnit]:
    """Round-robin across tracks so consecutive reviews come from different areas."""
    by_track: dict[str, list[ReviewUnit]] = defaultdict(list)
    for u in units:
        by_track[graph.topics[u.topic_id].track_id].append(u)
    queues = sorted(by_track.values(), key=len, reverse=True)
    out: list[ReviewUnit] = []
    while any(queues):
        for q in queues:
            if q:
                out.append(q.pop(0))
    return out


def retrievability(unit: ReviewUnit, when: datetime | None = None) -> float:
    card = Card.from_dict(unit.card)
    return float(_scheduler.get_card_retrievability(card, when or now_utc()))
