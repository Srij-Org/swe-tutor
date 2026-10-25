"""Leases on preparation jobs, so the Mac and the phone's deployment never write the same thing.

Both prepare questions into one database: the Mac's worker threads, and the phone's deployment
after each answer. A job runs only for whoever holds its lease, which is claimed in one atomic
statement (insert, or take over an expired lease) and given back when the job ends. It works on
SQLite and Postgres alike, and through Supabase's pooler, which advisory locks wouldn't.

A job that fails (Claude down, validation dropping every question) backs off: 2, 4, 8 ...
minutes, at most 6 hours, instead of being retried after every answer.
"""

import logging
import os
import socket
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, select

from swe_tutor.db.base import session_scope
from swe_tutor.db.models import PrepLease

log = logging.getLogger(__name__)

TTL = timedelta(minutes=3)  # longer than any job takes; a crashed holder's lease lapses after this
MAX_BACKOFF = timedelta(hours=6)

HOLDER = f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:8]}"


def key_str(key: tuple) -> str:
    return "|".join(str(part) for part in key)


def _insert(dialect: str):
    if dialect == "postgresql":
        from sqlalchemy.dialects.postgresql import insert
    else:
        from sqlalchemy.dialects.sqlite import insert
    return insert


def acquire(key: str, holder: str = HOLDER, now: datetime | None = None) -> bool:
    """Claim the lease on `key`: True if it was free (or lapsed, and not backing off)."""
    now = now or datetime.now(UTC)
    with session_scope() as db:
        insert = _insert(db.get_bind().dialect.name)
        table = PrepLease.__table__
        stmt = insert(table).values(key=key, holder=holder, expires_at=now + TTL, failures=0)
        stmt = stmt.on_conflict_do_update(
            index_elements=[table.c.key],
            set_={"holder": holder, "expires_at": now + TTL},
            where=(table.c.expires_at <= now) & (table.c.failed_until.is_(None) | (table.c.failed_until <= now)),
        ).returning(table.c.holder)
        return db.execute(stmt).scalar_one_or_none() == holder


def release(key: str, ok: bool, holder: str = HOLDER, now: datetime | None = None) -> None:
    """Give the lease back; after a failure, back off before anyone tries again."""
    now = now or datetime.now(UTC)
    with session_scope() as db:
        row = db.get(PrepLease, key)
        if row is None or row.holder != holder:
            return
        row.expires_at = now
        if ok:
            row.failures, row.failed_until = 0, None
        else:
            row.failures += 1
            row.failed_until = now + min(timedelta(minutes=2 ** row.failures), MAX_BACKOFF)


def held_elsewhere(key: str, holder: str = HOLDER) -> bool:
    """Is someone else writing this right now?"""
    with session_scope() as db:
        row = db.get(PrepLease, key)
        return row is not None and row.holder != holder and row.expires_at > datetime.now(UTC)


def wait_while_held(key: str, timeout: float = 25.0, poll: float = 1.0) -> None:
    """For a request that needs `key` now: wait (a little) while another machine writes it."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline and held_elsewhere(key):
        time.sleep(poll)


def leased(key: tuple, fn: Callable[[], Any]) -> Callable[[], Any]:
    """`fn`, run only while holding the lease on `key` (skipped if someone else holds it)."""

    def run() -> Any:
        name = key_str(key)
        if not acquire(name):
            log.debug("skipping %s: being written elsewhere, or backing off", name)
            return None
        ok = False
        try:
            result = fn()
            ok = True
            return result
        finally:
            release(name, ok)

    return run


def prune(older_than: timedelta = timedelta(days=7)) -> int:
    """Forget leases nobody has touched in a while (they only matter while a job runs)."""
    cutoff = datetime.now(UTC) - older_than
    with session_scope() as db:
        stale = list(db.scalars(select(PrepLease.key).where(PrepLease.expires_at < cutoff,
                                                            PrepLease.failed_until.is_(None) |
                                                            (PrepLease.failed_until < cutoff))))
        if stale:
            db.execute(delete(PrepLease).where(PrepLease.key.in_(stale)))
        return len(stale)
