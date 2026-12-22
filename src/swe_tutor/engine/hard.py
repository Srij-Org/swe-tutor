"""Hard levels: ones that aren't settling, which ramp more slowly than the rest.

A level not learned yet is hard when it has had HARD_ANSWERS answers, or its spaced reviews have
lapsed HARD_LAPSES times (it was learned and keeps being forgotten). Most misses are spread thinly
(the next answer after a miss is right about as often as any other), so the slower ramp is kept for
the few levels where failure clearly piles up. A hard level:
- is re-taught after one day with misses, not two, with no rest in between (engine/pace.py);
- gets lessons in smaller steps (generate.SMALL_STEPS);
- counts as learned only once it's right again on a later day (award.rules), then gets its first
  review after FIRST_REVIEW (award.record);
- takes at most one block in a session (session.one_hard_level).

It stops being hard once it's learned. The learner can un-flag one (the `hard_dismissed` setting).
Interview drill topics and codebase topics follow their own rules and are never hard.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from fsrs import Rating
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import REPO_TOPIC_PREFIX, is_drill_topic
from swe_tutor.db.models import Mastery, ReviewLog
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import mastery

HARD_ANSWERS = 12  # about two sessions' practice without it settling
HARD_LAPSES = 3
FIRST_REVIEW = timedelta(days=1)
DISMISSED = "hard_dismissed"
SINCE = datetime(2026, 12, 1, tzinfo=UTC)  # when hard levels began to wait for a later day (a replay goes by it)


@dataclass(frozen=True)
class Hard:
    topic_id: str
    level: int
    answers: int
    lapses: int

    @property
    def reason(self) -> str:
        """Why it's flagged, in words for the page."""
        parts = []
        if self.answers >= HARD_ANSWERS:
            parts.append(f"{self.answers} answers without learning it")
        if self.lapses >= HARD_LAPSES:
            parts.append(f"forgotten at {self.lapses} reviews")
        return "; ".join(parts)


def _key(topic_id: str, level: int) -> str:
    return f"{topic_id}:{level}"


def _eligible(topic_id: str) -> bool:
    return not is_drill_topic(topic_id) and not topic_id.startswith(REPO_TOPIC_PREFIX)


def _check(m: Mastery | None, lapses: int, dismissed: set[str]) -> Hard | None:
    if m is None or not _eligible(m.topic_id) or mastery.is_mastered(m) or _key(m.topic_id, m.level) in dismissed:
        return None
    # A first right answer on each key concept is getting through the level, not failing to settle.
    if (m.direct_attempts >= HARD_ANSWERS and m.direct_attempts - mastery.concepts_right(m) >= HARD_ANSWERS) or lapses >= HARD_LAPSES:
        return Hard(m.topic_id, m.level, m.direct_attempts, lapses)
    return None


def _lapse_query():
    return (
        select(ReviewLog.topic_id, ReviewLog.level, func.count())
        .where(ReviewLog.rating == int(Rating.Again), ReviewLog.implicit.is_(False))
        .group_by(ReviewLog.topic_id, ReviewLog.level)
    )


def levels(db: Session, topic_id: str | None = None, beliefs: mastery.Beliefs | None = None) -> dict[tuple[str, int], Hard]:
    """Every hard level (or one topic's), in three queries (beliefs, lapse counts, the setting).
    beliefs: `mastery.mastery_map`'s, when the caller has it (two queries)."""
    lapse_q, belief_q = _lapse_query(), select(Mastery)
    if topic_id is not None:
        lapse_q, belief_q = lapse_q.where(ReviewLog.topic_id == topic_id), belief_q.where(Mastery.topic_id == topic_id)
    lapses = {(t, lv): n for t, lv, n in db.execute(lapse_q)}
    dismissed = set(get_setting(db, DISMISSED) or [])
    found = {}
    for m in db.scalars(belief_q) if beliefs is None else beliefs.values():
        h = _check(m, lapses.get((m.topic_id, m.level), 0), dismissed)
        if h is not None:
            found[(m.topic_id, m.level)] = h
    return found


def is_hard(db: Session, topic_id: str, level: int, at: datetime | None = None) -> Hard | None:
    """One level's flag, for an answer or a lesson (a few small queries). at: as it stood then, in a
    replay (its lapses up to then)."""
    m = db.get(Mastery, (topic_id, level))
    if m is None or not _eligible(topic_id) or mastery.is_mastered(m):
        return None
    lapses = (
        db.scalar(
            select(func.count())
            .select_from(ReviewLog)
            .where(
                ReviewLog.topic_id == topic_id,
                ReviewLog.level == level,
                ReviewLog.rating == int(Rating.Again),
                ReviewLog.implicit.is_(False),
                *([ReviewLog.reviewed_at <= at] if at is not None else []),
            )
        )
        or 0
    )
    return _check(m, lapses, set(get_setting(db, DISMISSED) or []))


def dismiss(db: Session, topic_id: str, level: int) -> None:
    """The learner un-flags a level: it ramps like any other from now on."""
    keys = list(get_setting(db, DISMISSED) or [])
    if _key(topic_id, level) not in keys:
        set_setting(db, DISMISSED, keys + [_key(topic_id, level)])
