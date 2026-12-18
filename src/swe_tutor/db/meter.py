"""How much of Supabase's free egress this billing month has used, and saver mode before it runs out.

The shared database's free plan allows 5 GB of egress a month, with no hard cap to set: going over
gets the project restricted. db/metrics.py counts every byte the app reads; here the Mac (every ten
minutes) and the phone's deployment (after its requests) add their counts to one row, the
`egress_meter` setting. Past SAVER_AT the background reads that can wait do (backups, the vault's
catch-up) and the pages ask less often; studying never stops.

It's an estimate: it sees the app's own reads, not other tools' or Supabase's overheads. The real
figure is on Supabase's Usage page, and typing it in Settings (`record_reading`) makes the meter
count on from there.
"""

import logging
import threading
import time
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy.orm import Session

from swe_tutor.db import metrics
from swe_tutor.db.models import Setting
from swe_tutor.db.settings_store import DEFAULTS

log = logging.getLogger(__name__)

KEY = "egress_meter"
QUOTA_BYTES = 5 * 10**9  # Supabase free plan: 5 GB of (uncached) egress a month
SAVER_AT = 0.8
URGENT_AT = 0.95
FLUSH_EVERY_S = 600
# The phone's instances can be frozen or dropped after any request, so they store sooner: what's
# lost with one is at most this much.
PHONE_FLUSH_S = 60
PHONE_FLUSH_BYTES = 100_000
# What's stored is re-read at most this often: it's asked for with every status poll.
FRESH_S = 600
KEEP_SOURCES = 40  # the biggest readers kept by name, on each device

_lock = threading.Lock()
_kept: tuple[float, dict[str, Any]] | None = None
_flushed_at: float | None = None


def forget() -> None:
    """Another database: what's kept in process isn't its."""
    global _kept, _flushed_at
    with _lock:
        _kept = None
        _flushed_at = None


def _keep(meter: dict[str, Any]) -> None:
    global _kept
    with _lock:
        _kept = (time.monotonic(), meter)


def metered(db: Session) -> bool:
    """Only the shared database is metered (SQLite too when its bytes are counted, to try this out)."""
    return db.get_bind().dialect.name == "postgresql" or metrics.count_sqlite_bytes()


def cycle_start(day: int, today: date) -> date:
    """The first day of the billing month `today` is in, when months start on `day` (1 to 28)."""
    if today.day >= day:
        return today.replace(day=day)
    return date(today.year - (today.month == 1), (today.month - 2) % 12 + 1, day)


def next_cycle(start: date) -> date:
    return date(start.year + (start.month == 12), start.month % 12 + 1, start.day)


def _this_cycle(meter: dict[str, Any], now: datetime) -> dict[str, Any]:
    """The meter for the billing month `now` is in: an earlier month's count starts again."""
    start = cycle_start(meter["day"], now.date()).isoformat()
    if meter.get("cycle") == start:
        return meter
    return {"day": meter["day"], "cycle": start, "since": now.isoformat(), "reading": 0, "read_at": None, "sources": {}}


def _load(db: Session, now: datetime, lock: bool = False) -> dict[str, Any]:
    # Locked to change it: the Mac and the phone's instances add to the same row.
    row = db.get(Setting, KEY, with_for_update=True, populate_existing=True) if lock else db.get(Setting, KEY)
    return _this_cycle({**DEFAULTS[KEY], **(row.value if row else {})}, now)


def _store(db: Session, meter: dict[str, Any]) -> None:
    row = db.get(Setting, KEY)
    if row is None:
        db.add(Setting(key=KEY, value=meter))
    else:
        row.value = meter


def _add(sources: dict[str, int], read: dict[str, int]) -> dict[str, int]:
    total = dict(sources)
    for label, n in read.items():
        total[label] = total.get(label, 0) + n
    named = sorted(((n, label) for label, n in total.items() if label != "the rest"), reverse=True)
    out = {label: n for n, label in named[:KEEP_SOURCES]}
    if rest := total.get("the rest", 0) + sum(n for n, _ in named[KEEP_SOURCES:]):
        out["the rest"] = rest
    return out


def flush(now: datetime | None = None) -> None:
    """Add what this process has read since the last time to the month's count."""
    from swe_tutor.capabilities import cloud
    from swe_tutor.db.base import session_scope

    global _flushed_at
    now = now or datetime.now(UTC)
    with session_scope() as db:
        if not metered(db):
            return
    with _lock:
        _flushed_at = time.monotonic()
    read = metrics.take()
    if not read:
        return
    device = "phone" if cloud() else "computer"
    try:
        with metrics.source("egress meter"), session_scope() as db:
            meter = _load(db, now, lock=True)
            meter = {**meter, "sources": {**meter["sources"], device: _add(meter["sources"].get(device, {}), read)}}
            _store(db, meter)
    except Exception:
        metrics.put_back(read)  # counted next time instead
        raise
    _keep(meter)


def flush_phone() -> None:
    """After a request on the phone's deployment, which has no timers. Never fails the request."""
    waiting = sum(metrics.tally().values())
    if not waiting:
        return
    with _lock:
        recent = _flushed_at is not None and time.monotonic() - _flushed_at < PHONE_FLUSH_S
    if recent and waiting < PHONE_FLUSH_BYTES:
        return
    try:
        flush()
    except Exception:
        log.exception("couldn't store how much was read from the shared database")


def record_reading(db: Session, used_bytes: int, day: int, now: datetime | None = None) -> None:
    """Supabase's own figure for this billing month, and the day the month starts: count on from it."""
    now = now or datetime.now(UTC)
    metrics.take()  # already in Supabase's figure
    _load(db, now, lock=True)
    meter = _this_cycle({"day": day}, now) | {"reading": used_bytes, "read_at": now.isoformat()}
    _store(db, meter)
    db.commit()
    _keep(meter)


def usage(db: Session, now: datetime | None = None) -> dict[str, Any] | None:
    """The billing month so far, for the status every page polls. None: the database isn't metered."""
    if not metered(db):
        return None
    now = now or datetime.now(UTC)
    with _lock:
        kept = _kept
    if kept is None or time.monotonic() - kept[0] > FRESH_S:
        _keep(meter := _load(db, now))
    else:
        meter = _this_cycle(kept[1], now)
    by_device = {d: sum(meter["sources"].get(d, {}).values()) for d in ("computer", "phone")}
    used = meter["reading"] + sum(by_device.values())
    share = used / QUOTA_BYTES
    return {
        "used_bytes": used,
        "quota_bytes": QUOTA_BYTES,
        "share": round(share, 4),
        "saver": share >= SAVER_AT,
        "urgent": share >= URGENT_AT,
        "exceeded": share >= 1,
        **by_device,
        "since": meter["since"],
        "reading_bytes": meter["reading"],
        "read_at": meter["read_at"],
        "cycle_day": meter["day"],
        "resets_on": next_cycle(date.fromisoformat(meter["cycle"])).isoformat(),
    }


def saving() -> bool:
    """Saver mode: background reads that can wait, should."""
    from swe_tutor.db.base import session_scope

    with session_scope() as db:
        return bool((used := usage(db)) and used["saver"])
