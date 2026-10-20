"""Re-score past answers when the mastery rules change, crediting only.

When the rules for learning a level get fairer (recent answers counting most, partly right as
progress, one slip forgiven), your past answers may already show levels the old rules held back.
`credit_from_history` replays every answer under the current rules, inside a savepoint that is
rolled back, and then marks learned each level the replay learned but your record doesn't. It
never takes a level away: the replay can't see what the diagnostic inferred, so it's only
trusted where it gives more.

It runs once per RESCORE_VERSION, on start-up, after a backup of the database.
"""

import logging
import sqlite3
from datetime import datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, Mastery
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import mastery, scheduler

log = logging.getLogger(__name__)

# 1: evidence cap, partly right as progress, one slip forgiven (Oct 2026).
RESCORE_VERSION = 1


def credit_from_history(db: Session) -> list[tuple[str, int]]:
    """Mark learned the levels your answers earn under the current rules. Returns them."""
    from swe_tutor.engine.session import _slow

    savepoint = db.begin_nested()
    for m in db.scalars(select(Mastery).where(Mastery.direct_attempts > 0)):
        m.alpha, m.beta, m.streak, m.direct_attempts, m.lapsed = 1.0, 1.0, 0, 0, False
    db.flush()
    for a in db.scalars(select(Attempt).join(Item).where(Attempt.context != "pretest").order_by(Attempt.created_at)):
        ev = mastery.attempt_evidence(a.score, confidence=a.confidence, hints_used=a.hints_used, assisted=a.assisted,
                                      dont_know=a.dont_know, slow=_slow(a.item, a.duration_ms), context=a.context)
        mastery.record_direct(db, a.item.topic_id, a.item.level, ev)
    replayed = {(m.topic_id, m.level): (m.alpha, m.beta, m.streak)
                for m in db.scalars(select(Mastery)) if mastery.is_mastered(m)}
    savepoint.rollback()

    credited = []
    for (topic_id, level), (alpha, beta, streak) in sorted(replayed.items()):
        row = mastery.get_or_create(db, topic_id, level)
        if mastery.is_mastered(row):
            continue
        row.alpha, row.beta, row.streak, row.lapsed = alpha, beta, streak, False
        scheduler.ensure_unit(db, topic_id, level)
        mastery.record_event(db, topic_id, level, "learned")
        credited.append((topic_id, level))
    db.flush()
    return credited


def _backup(db_path: Path) -> Path:
    target = db_path.with_name(f"{db_path.name}.before-rescore-{RESCORE_VERSION}-{datetime.now():%Y%m%d-%H%M%S}")
    with sqlite3.connect(db_path) as src, sqlite3.connect(target) as dst:
        src.backup(dst)
    return target


def run_once(db: Session, db_path: Path | None) -> list[tuple[str, int]]:
    """Credit from history once per RESCORE_VERSION (backing up the database first)."""
    if (get_setting(db, "rescore_version") or 0) >= RESCORE_VERSION:
        return []
    if db_path is not None and db_path.exists():
        log.info("backed up the database to %s before re-scoring", _backup(db_path))
    credited = credit_from_history(db)
    set_setting(db, "rescore_version", RESCORE_VERSION)
    return credited
