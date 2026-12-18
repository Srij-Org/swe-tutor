"""Daily backups of the shared database, as SQLite files the Mac app can start from.

Supabase's free tier keeps no backups you can download, so while the data lives there the Mac
copies it into data/backups/tutor-YYYYMMDD.db every three days (keeping two weeks of them and six
months of month-starts). Each copy reads the whole database, which Supabase's free plan meters as
egress, so not daily. To roll back: stop the app, copy a snapshot to data/tutor.db and remove
TUTOR_DATABASE_URL from .env.
"""

import logging
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine

from swe_tutor.db import meter
from swe_tutor.db.base import database_url, get_engine
from swe_tutor.db.copy import copy_all
from swe_tutor.db.migrate import migrate

log = logging.getLogger(__name__)

KEEP_DAYS = 14
KEEP_MONTHS = 6
EVERY = timedelta(days=3) - timedelta(hours=4)  # every three days, whenever the app happens to be running


def export_sqlite(engine: Engine, path: Path) -> Path:
    """Copy the whole database into a new SQLite file at `path` (written beside it, then moved
    into place, so a half-written snapshot never looks like a good one)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(path.name + ".partial")
    partial.unlink(missing_ok=True)
    migrate(partial)
    target = create_engine(database_url(partial))
    try:
        copy_all(engine, target)
    finally:
        target.dispose()
    partial.replace(path)
    return path


def backups_dir() -> Path:
    from swe_tutor.config import get_settings

    return get_settings().data_dir / "backups"


def _day(path: Path) -> date | None:
    try:
        return datetime.strptime(path.stem.removeprefix("tutor-"), "%Y%m%d").date()
    except ValueError:
        return None


def newest() -> Path | None:
    """The latest backup, if there is one."""
    folder = backups_dir()
    return max((p for p in folder.glob("tutor-*.db") if _day(p)), key=_day, default=None) if folder.exists() else None


def reading_source(live: bool = False) -> tuple[Path | str, str]:
    """(database, what to say about it) for a script that only reads: the latest backup when the
    data is on the shared database, as reading that whole database spends Supabase's free egress."""
    from swe_tutor.config import get_settings

    url = get_settings().db_url
    if live or database_url(url).startswith("sqlite") or (backup := newest()) is None:
        return url, "the app's own database"
    return backup, f"the backup of {_day(backup):%d %B %Y} (--live reads the live database instead)"


def prune(folder: Path, today: date) -> list[Path]:
    """Delete snapshots older than KEEP_DAYS, except each month's first for KEEP_MONTHS."""
    snapshots = sorted((p for p in folder.glob("tutor-*.db") if _day(p)), key=_day)
    first_of_month: dict[tuple[int, int], Path] = {}
    for p in snapshots:
        first_of_month.setdefault((_day(p).year, _day(p).month), p)
    keep_months = set(sorted(first_of_month)[-KEEP_MONTHS:])
    removed = []
    for p in snapshots:
        d = _day(p)
        if today - d < timedelta(days=KEEP_DAYS) or ((d.year, d.month) in keep_months and first_of_month[(d.year, d.month)] == p):
            continue
        p.unlink()
        removed.append(p)
    return removed


def snapshot_if_due() -> Path | None:
    """Today's snapshot, if the last one is more than EVERY old (only when the data is remote)."""
    engine = get_engine()
    if engine.dialect.name == "sqlite":
        return None  # the data is already a file on this Mac
    folder = backups_dir()
    newest = max(folder.glob("tutor-*.db"), key=lambda p: p.stat().st_mtime, default=None) if folder.exists() else None
    if newest is not None and datetime.now().timestamp() - newest.stat().st_mtime < EVERY.total_seconds():
        return None
    if meter.saving():
        return None  # it reads the whole database: after the billing month resets (db/meter.py)
    path = export_sqlite(engine, folder / f"tutor-{date.today():%Y%m%d}.db")
    prune(folder, date.today())
    log.info("backed up the shared database to %s", path)
    return path
