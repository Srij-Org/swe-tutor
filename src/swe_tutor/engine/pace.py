"""Keeping new learning moving: levels that rest after a struggle, and the week's pace.

A level missed on two days (practice, re-tests or reviews; partly right isn't a miss) rests for a
couple of days instead of taking a place in every session: new topics get that place, the gap spaces the practice out (spaced
practice beats massed: Cepeda et al., 2006), and it comes back with a new lesson that teaches it
another way, not more questions on what didn't work. Many answers on one level in a day rest it
until tomorrow for the same reason. So does a level that's right for today but needs a right answer on
a later day to be learned (award.rules): nothing more today can move it.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, ProgressEvent
from swe_tutor.engine import mastery, scheduler

# Answers that practise a level being learned (not reviews of learned ones, or the coding block).
PRACTICE_CONTEXTS = ("practice", "check", "try_first", "retry")
# Answers that show you've begun learning a topic (session._in_progress_topics).
LEARNING_CONTEXTS = (*PRACTICE_CONTEXTS, "pretest", "remediation")
# Answers whose misses count as struggling with a level not learned yet: its practice, and the
# re-tests and reviews that ask it again (a lost level's last reviews, say).
STRUGGLE_CONTEXTS = (*PRACTICE_CONTEXTS, "retest", "review")
# Missed on this many days: it rests. Days, not sessions: "Keep going" makes several sessions in
# one evening, and one evening's struggle is the daily cap's to handle. Right or partly right
# answers aren't a struggle, however many days they take.
STRUGGLE_DAYS = 2
REST = timedelta(days=2)
LOOKBACK = timedelta(days=7)  # struggles older than this are forgotten
# Answers on one level in a day before it rests until tomorrow, not counting a first right answer on
# each key concept (session.apply_learning marks those `new_concept`).
DAILY_CAP = 8


@dataclass(frozen=True)
class Rest:
    until: datetime
    reason: str  # "struggle" | "today" | "confirm" (right for today: a later day learns it)


def _day_start(now: datetime) -> datetime:
    return now.astimezone().replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)


def levels(db: Session, edges: dict[str, int], now: datetime | None = None,
           hard: set[tuple[str, int]] | frozenset = frozenset()) -> tuple[dict[tuple[str, int], Rest], dict[tuple[str, int], str]]:
    """(resting, reteach) for levels above their topic's edge (not learned yet), in two queries.

    hard: levels flagged hard (engine/hard.py). One day with misses is enough to re-teach one, with
    no rest between: it rests only for the rest of a day it was missed, then comes back re-taught.

    resting: (topic, level) -> when it comes back. reteach: (topic, level) -> the time of its last
    missed answer; its next lesson must be newer than that (a new one, not the one before)."""
    now = now or datetime.now(UTC)
    day = _day_start(now)
    rows = db.execute(
        select(Item.topic_id, Item.level, Attempt.created_at, Attempt.context, Attempt.score,
               Attempt.feedback["new_concept"].as_string())
        .join(Item, Item.id == Attempt.item_id)
        .where(Attempt.context.in_(STRUGGLE_CONTEXTS), Attempt.created_at >= now - LOOKBACK,
               Attempt.discounted.is_(False))  # a silly mistake erased (engine/slip.py) isn't a struggle
        .order_by(Attempt.created_at)
    ).all()
    seen: dict[tuple[str, int], tuple[set, datetime | None, int]] = {}
    for topic_id, level, at, context, score, new_concept in rows:
        if level <= edges.get(topic_id, 0):
            continue
        at = scheduler._as_utc(at)
        days, last, today = seen.get((topic_id, level), (set(), None, 0))
        if score < mastery.PARTLY_SCORE:
            days, last = days | {at.astimezone().date()}, at
        seen[(topic_id, level)] = (days, last, today + (at >= day and context in PRACTICE_CONTEXTS and not new_concept))
    resting: dict[tuple[str, int], Rest] = {}
    reteach: dict[tuple[str, int], str] = {}
    waiting = {key: m for key, m in mastery.waiting(db).items() if key[1] > edges.get(key[0], 0)}
    for key, (days, last, today) in seen.items():
        if key in hard and days and last is not None:
            if last >= day:
                resting[key] = Rest(day + timedelta(days=1), "struggle")
            else:
                reteach[key] = last.isoformat()
            continue
        if key in waiting:
            continue  # right since those misses: what it needs is asking again, not teaching again
        if len(days) >= STRUGGLE_DAYS and last is not None:
            if now < last + REST:
                resting[key] = Rest(last + REST, "struggle")
                continue
            reteach[key] = last.isoformat()
        if today >= DAILY_CAP:
            resting[key] = Rest(day + timedelta(days=1), "today")
    for key, m in waiting.items():
        if mastery.confirming_today(m, now):
            resting.setdefault(key, Rest(day + timedelta(days=1), "confirm"))
    return resting, reteach


def week(db: Session, now: datetime | None = None) -> dict:
    """New topics (a first level learned) and levels learned this week, since Monday, and whether
    a new topic came in the last 7 days, in one query."""
    now = now or datetime.now(UTC)
    local = now.astimezone()
    monday = _day_start(now) - timedelta(days=local.weekday())
    since = min(monday, now - timedelta(days=7))
    first_l1: dict[str, datetime] = {}
    learned = lost = 0
    from swe_tutor.engine.stats import subject_topics

    events = select(ProgressEvent).where(or_(ProgressEvent.at >= since, ProgressEvent.level == 1))
    if (topics := subject_topics(db)) is not None:  # the subject you're in
        events = events.where(ProgressEvent.topic_id.in_(topics))
    for e in db.scalars(events.order_by(ProgressEvent.at)):
        at = scheduler._as_utc(e.at)
        if e.level == 1 and e.kind in ("learned", "confirmed"):
            first_l1.setdefault(e.topic_id, at)
        if at >= monday and not e.estimated:
            learned += e.kind == "learned"
            lost += e.kind == "lost"
    return {"new_topics": sum(at >= monday for at in first_l1.values()), "levels": max(0, learned - lost),
            "new_recently": any(at >= now - timedelta(days=7) for at in first_l1.values())}
