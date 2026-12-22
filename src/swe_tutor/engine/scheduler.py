"""Spaced repetition with FSRS, plus implicit "knock-out" reviews.

Each (topic, level) the learner has mastered becomes a review unit with an FSRS card. A review
draws a fresh item for that unit, so you practise recalling the idea rather than memorising
one question's answer.

Implicit reviews (a simplified version of Math Academy's FIRe): successfully working on an
advanced topic exercises its prerequisites. Prerequisite units that are due soon and heavily
exercised (edge weight >= 0.5) get a "Good" review for free, which removes redundant reviews.
Only once a level is confirmed by a spaced review of its own: before that, free credit would push
its first real test further away, and it never counts as that test.
"""

from collections import defaultdict
from collections.abc import Collection
from datetime import UTC, datetime, timedelta

from fsrs import Card, Rating, Scheduler
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import is_drill_topic
from swe_tutor.db.models import LessonHelp, ReviewLog, ReviewUnit
from swe_tutor.engine.graph import Graph
from swe_tutor.engine.mastery import CORRECT_SCORE, FORGOTTEN_BELOW, RECOGNITION_KINDS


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


# Fitting FSRS to your own reviews needs the optional optimizer (PyTorch: `uv sync --extra ml`;
# `fit` is the same extra). Remember the choice: a later `uv sync` without it removes PyTorch.
# It also needs at least this many reviews it learns from: ones a day or more after the card's
# previous review. With fewer, py-fsrs hands back its defaults (its optimizer's mini-batch size).
# Refit after REFIT_AFTER more.
MIN_REVIEWS_TO_FIT = 512
REFIT_AFTER = 200

KNOCKOUT_MIN_WEIGHT = 0.5
KNOCKOUT_WINDOW = timedelta(days=2)


def now_utc() -> datetime:
    return datetime.now(UTC)


def _as_utc(dt: datetime) -> datetime:
    # SQLite drops tzinfo; everything is stored as UTC.
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def rating_for(score: float, *, confidence: int | None, hints_used: int, assisted: bool, slow: bool,
               kind: str = "") -> Rating:
    """Map a graded attempt to an FSRS rating. Recognising the answer is easier than recalling it, so a
    right pick is at most Good: Easy would stretch the gap on what it can't show."""
    if assisted or score < FORGOTTEN_BELOW:
        return Rating.Again
    if score < CORRECT_SCORE or hints_used > 0 or (confidence is not None and confidence <= 2):
        return Rating.Hard
    if confidence == 4 and not slow and kind not in RECOGNITION_KINDS:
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
    rating = first_rating(db, topic_id, level)
    card, _ = _scheduler.review_card(Card(), rating, when)
    db.add(ReviewLog(topic_id=topic_id, level=level, rating=int(rating), implicit=False, reviewed_at=when))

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


def first_rating(db: Session, topic_id: str, level: int) -> Rating:
    """A level you asked for help on in its lesson ("Help me get this", engine/lesson_help.py) is
    rated Hard at first, so its first review comes a little sooner; mastery is left as it is."""
    helped = db.scalar(select(LessonHelp.id).where(LessonHelp.topic_id == topic_id, LessonHelp.level == level).limit(1))
    return Rating.Hard if helped is not None else Rating.Good


def confirmed(unit: ReviewUnit | None) -> bool:

    """Whether a learned level has held up over time: passed a spaced review of its own. Right
    answers just after a lesson show performance, which overstates lasting learning (Soderstrom &
    Bjork, 2015); the first spaced review is the real test. Implicit credit from later work moves
    the schedule but never confirms (it used to: `reconcile_confirmed`)."""
    return unit is not None and unit.reps - unit.lapses >= 2


# 2: only a level's own spaced reviews confirm it (1: implicit credit counted too).
CONFIRM_RULE = 2


def _ever_held(db: Session, unit: ReviewUnit) -> bool:
    """Whether the level's own reviews ever reached the confirmed line, replaying its log when a
    lapse since could have taken it back below."""
    if confirmed(unit):
        return True
    if unit.lapses == 0:
        return False  # reps only grow, so it was always below the line
    reps = lapses = 0
    logs = select(ReviewLog).where(ReviewLog.topic_id == unit.topic_id, ReviewLog.level == unit.level,
                                   ReviewLog.implicit.is_(False)).order_by(ReviewLog.reviewed_at)
    for log in db.scalars(logs):
        reps += 1
        lapses += log.rating == int(Rating.Again)
        if reps - lapses >= 2:
            return True
    return False


def reconcile_confirmed(db: Session) -> list[tuple[str, int]]:
    """Once per CONFIRM_RULE: a level recorded as confirmed that its own reviews never confirmed
    (implicit credit alone did, under the old rule) gets an `unconfirmed` progress event, so the
    Progress count matches what pages show. Its next passed review confirms it again."""
    from swe_tutor.db.models import ProgressEvent
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.engine import mastery

    if (get_setting(db, "confirm_rule") or 0) >= CONFIRM_RULE:
        return []
    net: dict[tuple[str, int], int] = defaultdict(int)
    for e in db.scalars(select(ProgressEvent).where(ProgressEvent.kind.in_(("confirmed", "unconfirmed")))):
        net[(e.topic_id, e.level)] += 1 if e.kind == "confirmed" else -1
    undone = []
    for unit in db.scalars(select(ReviewUnit).order_by(ReviewUnit.topic_id, ReviewUnit.level)):
        key = (unit.topic_id, unit.level)
        if net[key] > 0 and not _ever_held(db, unit):
            mastery.record_event(db, unit.topic_id, unit.level, "unconfirmed")
            undone.append(key)
    set_setting(db, "confirm_rule", CONFIRM_RULE)
    db.flush()
    return undone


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


def drop_unit(db: Session, topic_id: str, level: int) -> None:
    """A level lost (two misses in a row) goes back to being learned, with lessons and practice,
    not more reviews of something no longer held. Its review log stays; relearning it makes a new
    unit (ensure_unit)."""
    unit = db.get(ReviewUnit, (topic_id, level))
    if unit is not None:
        db.delete(unit)
        db.flush()


def drop_units_for_unlearned(db: Session) -> list[tuple[str, int]]:
    """Remove the review units of levels that aren't learned now (lost before drop_unit existed),
    so they come back as learning. Returns the ones removed."""
    from swe_tutor.engine import mastery

    beliefs = {(m.topic_id, m.level): m for m in db.scalars(select(mastery.Mastery))}
    dropped = []
    for unit in db.scalars(select(ReviewUnit).order_by(ReviewUnit.topic_id, ReviewUnit.level)):
        key = (unit.topic_id, unit.level)
        if key in beliefs and not mastery.is_mastered(beliefs[key]) and not is_drill_topic(unit.topic_id):
            db.delete(unit)
            dropped.append(key)
    db.flush()
    return dropped


def backfill_produced(db: Session) -> int:
    """Once: mark the levels your history already shows a produced answer for (a right answer of a
    kind you produce, mastery.PRODUCED_KINDS, at that level or deeper). Levels learned without one
    stay learned; their next review asks for one (session.review_formats). Returns how many marked."""
    from swe_tutor.db.models import Attempt, Item
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.engine import mastery

    if get_setting(db, "produced_backfilled"):
        return 0
    deepest: dict[str, int] = {}
    rows = db.execute(select(Item.topic_id, Item.level).join(Attempt, Attempt.item_id == Item.id).where(
        Attempt.score >= CORRECT_SCORE, Attempt.discounted.is_(False), Item.kind.in_(sorted(mastery.PRODUCED_KINDS))))
    for topic_id, level in rows:
        deepest[topic_id] = max(deepest.get(topic_id, 0), level)
    marked = 0
    for m in db.scalars(select(mastery.Mastery).order_by(mastery.Mastery.topic_id, mastery.Mastery.level)):
        if not m.produced and m.level <= deepest.get(m.topic_id, 0):
            m.produced = True
            marked += 1
    set_setting(db, "produced_backfilled", True)
    db.flush()
    return marked


def own_log(db: Session, unit: ReviewUnit) -> list[ReviewLog]:
    """A memory unit's reviews, oldest first. A level lost and learned again starts a new unit, and the
    reviews from before that stay in the log: its own are the latest, as many as it counts."""
    logs = list(db.scalars(select(ReviewLog).where(ReviewLog.topic_id == unit.topic_id, ReviewLog.level == unit.level)
                           .order_by(ReviewLog.reviewed_at, ReviewLog.id)))
    return logs[-(unit.reps + unit.implicit_reps):]


def replay(db: Session, unit: ReviewUnit) -> ReviewUnit:
    """Rebuild a memory unit's schedule from its review log, e.g. after a review's rating was
    corrected (a right answer marked wrong). Its counts are left to the caller: units made before
    every review was logged have a shorter log than history. The due date can differ by a day or
    so: FSRS fuzzes intervals."""
    logs = own_log(db, unit)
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
    exercised prerequisites. Only confirmed ones: an unconfirmed level keeps its own first spaced
    review rather than having it pushed further away."""
    when = when or now_utc()
    done = []
    for lower in range(1, level):
        unit = db.get(ReviewUnit, (topic_id, lower))
        if confirmed(unit) and _as_utc(unit.due) <= when + KNOCKOUT_WINDOW:
            review(db, unit, Rating.Good, when, implicit=True)
            done.append((topic_id, lower))
    for edge in graph.prereqs.get(topic_id, []):
        if edge.weight < KNOCKOUT_MIN_WEIGHT:
            continue
        for level in range(1, edge.required_level + 1):
            unit = db.get(ReviewUnit, (edge.prereq_id, level))
            if confirmed(unit) and _as_utc(unit.due) <= when + KNOCKOUT_WINDOW:
                review(db, unit, Rating.Good, when, implicit=True)
                done.append((edge.prereq_id, level))
    return done


def due_units(db: Session, when: datetime | None = None, limit: int = 50,
              topics: Collection[str] | None = None) -> list[ReviewUnit]:
    """Due units, most overdue first, one per topic: its highest due level. Passing that review
    also reviews the levels below (knock_out_prerequisites), so they aren't asked separately.
    topics: only these (the subject you're in), chosen in the query so the limit counts only them."""
    when = when or now_utc()
    stmt = select(ReviewUnit).where(ReviewUnit.due <= when).order_by(ReviewUnit.due)
    if topics is not None:
        stmt = stmt.where(ReviewUnit.topic_id.in_(list(topics)))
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


def spaced_reviews(logs: list[ReviewLog]) -> int:
    """Reviews FSRS's optimizer learns from: each a day or more after its card's previous review."""
    last: dict[tuple[str, int], datetime] = {}
    count = 0
    for log in sorted(logs, key=lambda x: _as_utc(x.reviewed_at)):
        key, at = (log.topic_id, log.level), _as_utc(log.reviewed_at)
        if key in last and (at - last[key]).days > 0:
            count += 1
        last[key] = at
    return count


def fit_parameters(db: Session) -> list[float] | None:
    """Fit FSRS to your own reviews, when there are enough new ones and the optimizer is
    installed; the fitted parameters are saved and used from then on. Implicit reviews (credit
    from other work, not a recall) are left out."""
    from swe_tutor.db.settings_store import get_setting, set_setting

    logs = list(db.scalars(select(ReviewLog).where(ReviewLog.implicit.is_(False)).order_by(ReviewLog.reviewed_at)))
    if spaced_reviews(logs) < MIN_REVIEWS_TO_FIT or len(logs) - (get_setting(db, "fsrs_fitted_reviews") or 0) < REFIT_AFTER:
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
    if parameters == list(Scheduler().parameters):
        return None  # its defaults: nothing learned from you yet, so nothing to keep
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
