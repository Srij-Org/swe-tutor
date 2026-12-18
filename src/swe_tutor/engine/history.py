"""What was learned when: the levels held, worked out from `progress_events`, and kept true to the
levels themselves.

Mastery rows say what's learned now; the events say how it got there. Events are written where a belief
crosses the line (mastery.py), but anything that changes a level another way (an older version, the phone
a commit behind, a migration) would leave the two telling different stories, so `reconcile` compares them
at every start and records what's missing.
"""

import logging
from collections import defaultdict
from collections.abc import Iterable
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Mastery, ProgressEvent, ReviewLog, ReviewUnit
from swe_tutor.engine import mastery, scheduler

log = logging.getLogger(__name__)

Level = tuple[str, int]


class Held:
    """The levels held as events are applied in order. Each counts once, and confirmed ones are always
    among the learned: losing a level takes its confirmation with it."""

    def __init__(self) -> None:
        self.learned: set[Level] = set()
        self.confirmed: set[Level] = set()

    def apply(self, e: Any) -> None:
        key = (e.topic_id, e.level)
        if e.kind in ("learned", "inferred"):
            self.learned.add(key)
        elif e.kind in ("lost", "forgotten"):
            self.learned.discard(key)
            self.confirmed.discard(key)
        elif e.kind == "confirmed":
            self.learned.add(key)  # only a learned level is reviewed
            self.confirmed.add(key)
        elif e.kind == "unconfirmed":
            self.confirmed.discard(key)


def _confirmed_at(logs: Iterable[Any]) -> datetime | None:
    """When a level's own reviews first confirmed it (scheduler.confirmed)."""
    reps = lapses = 0
    for r in logs:
        reps += 1
        lapses += r.rating == int(scheduler.Rating.Again)
        if reps - lapses >= 2:
            return r.reviewed_at
    return None


def reconcile(db: Session) -> list[tuple[str, int, str]]:
    """Record what the events miss, so they end at the levels really held. Each is marked `estimated`
    and dated from the level's review log (which starts the moment it's learned), or from when its
    belief last changed if it has none. Returns (topic, level, kind) for each one added."""
    events = db.execute(select(ProgressEvent.topic_id, ProgressEvent.level, ProgressEvent.kind, ProgressEvent.at)
                        .order_by(ProgressEvent.at, ProgressEvent.id)).all()
    held = Held()
    gone: dict[Level, datetime] = {}  # when each was last lost
    confirmations: dict[Level, list[datetime]] = defaultdict(list)
    for e in events:
        held.apply(e)
        if e.kind in ("lost", "forgotten"):
            gone[e.topic_id, e.level] = e.at
        elif e.kind == "confirmed":
            confirmations[e.topic_id, e.level].append(e.at)
    recorded = {key for e in events if e.kind in ("learned", "inferred") for key in [(e.topic_id, e.level)]
                if key not in gone or scheduler._as_utc(e.at) >= scheduler._as_utc(gone[key])}

    rows = {(m.topic_id, m.level): m for m in db.scalars(select(Mastery))}
    learned = {key for key, m in rows.items() if mastery.is_mastered(m)}
    confirmed = {(u.topic_id, u.level) for u in db.execute(select(ReviewUnit.topic_id, ReviewUnit.level, ReviewUnit.reps,
                                                                  ReviewUnit.lapses)) if scheduler.confirmed(u)} & learned
    to_learn = learned - (held.learned & recorded)
    to_confirm = confirmed - held.confirmed
    logs: dict[Level, list[Any]] = defaultdict(list)
    if topics := {t for t, _ in to_learn | to_confirm}:
        for r in db.execute(select(ReviewLog.topic_id, ReviewLog.level, ReviewLog.rating, ReviewLog.reviewed_at)
                            .where(ReviewLog.topic_id.in_(sorted(topics)), ReviewLog.implicit.is_(False))
                            .order_by(ReviewLog.reviewed_at)):
            key = (r.topic_id, r.level)
            if key not in gone or scheduler._as_utc(r.reviewed_at) >= scheduler._as_utc(gone[key]):
                logs[key].append(r)

    added: list[tuple[str, int, str]] = []

    def add(key: Level, kind: str, at: datetime) -> None:
        db.add(ProgressEvent(topic_id=key[0], level=key[1], kind=kind, at=scheduler._as_utc(at), estimated=True))
        added.append((*key, kind))

    for key in sorted(to_learn):
        since = gone.get(key)
        seen = [r.reviewed_at for r in logs[key][:1]]
        seen += [at for at in confirmations[key] if since is None or scheduler._as_utc(at) >= scheduler._as_utc(since)]
        add(key, "inferred" if rows[key].inferred else "learned",
            min(map(scheduler._as_utc, seen), default=rows[key].updated_at))
    for key in sorted(to_confirm):
        add(key, "confirmed", _confirmed_at(logs[key]) or rows[key].updated_at)
    now = scheduler.now_utc()
    for key in sorted(held.learned - learned):
        add(key, "lost", rows[key].updated_at if key in rows else now)
    for key in sorted((held.confirmed & learned) - confirmed):
        add(key, "unconfirmed", now)
    db.flush()
    return added
