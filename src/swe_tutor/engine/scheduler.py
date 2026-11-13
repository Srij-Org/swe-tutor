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

from swe_tutor.curriculum.loader import is_drill_topic
from swe_tutor.db.models import ReviewLog, ReviewUnit
from swe_tutor.engine.graph import Graph
from swe_tutor.engine.mastery import CORRECT_SCORE, FORGOTTEN_BELOW


# Day-based scheduling only: in-session relearning is handled by the session planner, which
# re-queues a failed unit with a different item.
def _make_scheduler(parameters: list[float] | None = None) -> Scheduler:
    extra = {"parameters": tuple(parameters)} if parameters else {}
    return Scheduler(desired_retention=0.9, learning_steps=(), relearning_steps=(), enable_fuzzing=True, **extra)


_scheduler = _make_scheduler()


def use_parameters(parameters: list[float] | None) -> None:
    """Schedule with parameters fitted to your reviews (None: FSRS's defaults, fitted on many people)."""
    global _scheduler
    _scheduler = _make_scheduler(parameters)


# Fitting FSRS to your own reviews needs a few hundred of them to beat its defaults, and the
# optional optimizer (PyTorch: `uv sync --extra fit`). Refit after this many more.
MIN_REVIEWS_TO_FIT = 400
REFIT_AFTER = 200

KNOCKOUT_MIN_WEIGHT = 0.5
KNOCKOUT_WINDOW = timedelta(days=2)


def now_utc() -> datetime:
    return datetime.now(UTC)


def _as_utc(dt: datetime) -> datetime:
    # SQLite drops tzinfo; everything is stored as UTC.
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def rating_for(score: float, *, confidence: int | None, hints_used: int, assisted: bool, slow: bool) -> Rating:
    """Map a graded attempt to an FSRS rating."""
    if assisted or score < FORGOTTEN_BELOW:
        return Rating.Again
    if score < CORRECT_SCORE or hints_used > 0 or (confidence is not None and confidence <= 2):
        return Rating.Hard
    if confidence == 4 and not slow:
        return Rating.Easy
    return Rating.Good


def ensure_unit(db: Session, topic_id: str, level: int, when: datetime | None = None) -> ReviewUnit | None:
    """Create the review unit when a (topic, level) is first mastered. Never for a topic taught only
    in interview drills: with no unit it can't reach daily reviews, the phone or the overnight
    stock-up, and the drills' own ladder (engine/ladder.py) is what brings it back."""
    if is_drill_topic(topic_id):
        return None
    unit = db.get(ReviewUnit, (topic_id, level))
    if unit is not None:
        return unit
    when = when or now_utc()
    card, _ = _scheduler.review_card(Card(), Rating.Good, when)
    db.add(ReviewLog(topic_id=topic_id, level=level, rating=int(Rating.Good), implicit=False, reviewed_at=when))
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


def confirmed(unit: ReviewUnit | None) -> bool:
    """Whether a learned level has held up over time: passed a spaced review (or was credited
    by later work). Right answers just after a lesson show performance, which overstates
    lasting learning (Soderstrom & Bjork, 2015); the first spaced review is the real test."""
    return unit is not None and (unit.reps - unit.lapses >= 2 or unit.implicit_reps >= 1)


def ensure_units_for_learned(db: Session) -> list[tuple[str, int]]:
    """Give every learned (topic, level) a review unit, so nothing learned goes unreviewed (a level
    can become learned outside an answer, e.g. by a data migration). Returns the ones added."""
    from swe_tutor.engine import mastery

    have = {(u.topic_id, u.level) for u in db.scalars(select(ReviewUnit))}
    added = []
    for m in db.scalars(select(mastery.Mastery)):
        if (m.topic_id, m.level) not in have and mastery.is_mastered(m) and not is_drill_topic(m.topic_id):
            ensure_unit(db, m.topic_id, m.level)
            added.append((m.topic_id, m.level))
    return added


def replay(db: Session, unit: ReviewUnit) -> ReviewUnit:
    """Rebuild a memory unit's schedule from its review log, e.g. after a review's rating was
    corrected (a right answer marked wrong). Its counts are left to the caller: units made before
    every review was logged have a shorter log than history. The due date can differ by a day or
    so: FSRS fuzzes intervals."""
    logs = list(db.scalars(select(ReviewLog).where(ReviewLog.topic_id == unit.topic_id, ReviewLog.level == unit.level)
                           .order_by(ReviewLog.reviewed_at)))
    if not logs:
        return unit
    card = Card()
    for log in logs:
        card, _ = _scheduler.review_card(card, Rating(log.rating), _as_utc(log.reviewed_at))
    unit.card, unit.due, unit.last_review = card.to_dict(), card.due, _as_utc(logs[-1].reviewed_at)
    db.flush()
    return unit


def review(db: Session, unit: ReviewUnit, rating: Rating, when: datetime | None = None, implicit: bool = False) -> ReviewUnit:
    when = when or now_utc()
    was_confirmed = confirmed(unit)
    card = Card.from_dict(unit.card)
    card, _ = _scheduler.review_card(card, rating, when)
    db.add(ReviewLog(topic_id=unit.topic_id, level=unit.level, rating=int(rating), implicit=implicit, reviewed_at=when))
    unit.card = card.to_dict()
    unit.due = card.due
    unit.last_review = when
    if implicit:
        unit.implicit_reps += 1
    else:
        unit.reps += 1
        if rating == Rating.Again:
            unit.lapses += 1
    if not was_confirmed and confirmed(unit):
        from swe_tutor.engine import mastery

        mastery.record_event(db, unit.topic_id, unit.level, "confirmed")
    db.flush()
    return unit


def knock_out_prerequisites(db: Session, graph: Graph, topic_id: str, when: datetime | None = None,
                            level: int = 0) -> list[tuple[str, int]]:
    """Give implicit reviews to units a right answer at (topic_id, level) exercised that are due
    soon: the topic's own lower levels (an L2 answer uses the L1 knowledge) and its heavily
    exercised prerequisites."""
    when = when or now_utc()
    done = []
    for lower in range(1, level):
        unit = db.get(ReviewUnit, (topic_id, lower))
        if unit is not None and _as_utc(unit.due) <= when + KNOCKOUT_WINDOW:
            review(db, unit, Rating.Good, when, implicit=True)
            done.append((topic_id, lower))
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
    """Due units, most overdue first, one per topic: its highest due level. Passing that review
    also reviews the levels below (knock_out_prerequisites), so they aren't asked separately."""
    when = when or now_utc()
    stmt = select(ReviewUnit).where(ReviewUnit.due <= when).order_by(ReviewUnit.due)
    top: dict[str, ReviewUnit] = {}
    for u in db.scalars(stmt):
        if u.topic_id not in top or u.level > top[u.topic_id].level:
            top[u.topic_id] = u
    return sorted(top.values(), key=lambda u: _as_utc(u.due))[:limit]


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


def fit_parameters(db: Session) -> list[float] | None:
    """Fit FSRS to your own reviews, when there are enough new ones and the optimizer is
    installed; the fitted parameters are saved and used from then on. Implicit reviews (credit
    from other work, not a recall) are left out."""
    from swe_tutor.db.settings_store import get_setting, set_setting

    logs = list(db.scalars(select(ReviewLog).where(ReviewLog.implicit.is_(False)).order_by(ReviewLog.reviewed_at)))
    if len(logs) < MIN_REVIEWS_TO_FIT or len(logs) - (get_setting(db, "fsrs_fitted_reviews") or 0) < REFIT_AFTER:
        return None
    try:
        from fsrs.optimizer import Optimizer
    except ImportError:
        return None
    if not callable(getattr(Optimizer, "compute_optimal_parameters", None)):
        return None  # installed without its dependencies
    from fsrs import ReviewLog as FSRSLog

    cards = {key: i for i, key in enumerate(dict.fromkeys((log.topic_id, log.level) for log in logs))}
    history = [FSRSLog(card_id=cards[(log.topic_id, log.level)], rating=Rating(log.rating),
                       review_datetime=_as_utc(log.reviewed_at), review_duration=None) for log in logs]
    parameters = list(Optimizer(history).compute_optimal_parameters())
    set_setting(db, "fsrs_parameters", parameters)
    set_setting(db, "fsrs_fitted_reviews", len(logs))
    use_parameters(parameters)
    return parameters


def load_parameters(db: Session) -> None:
    from swe_tutor.db.settings_store import get_setting

    use_parameters(get_setting(db, "fsrs_parameters"))


def retrievability(unit: ReviewUnit, when: datetime | None = None) -> float:
    card = Card.from_dict(unit.card)
    return float(_scheduler.get_card_retrievability(card, when or now_utc()))
