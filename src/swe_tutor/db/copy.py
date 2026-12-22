"""Copy every table from one database to another: SQLite to Postgres once (moving the data to
Supabase), and Postgres to SQLite every day (a backup the Mac can always start from, since the
free tier keeps none you can download).

Rows go through the models' column types, so dates, JSON and booleans convert between the two.
Both databases must be at the same migration, and the target must be empty.
"""

import logging
import math
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import create_engine, func, insert, select, text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.orm import Session

from swe_tutor.db import models  # noqa: F401  (registers tables)
from swe_tutor.db.base import Base, engine_options

log = logging.getLogger(__name__)

CHUNK = 500


class CopyError(RuntimeError):
    pass


@dataclass
class CopyReport:
    rows: dict[str, int] = field(default_factory=dict)
    # Values Postgres can't store, made storable: NUL characters dropped from text, NaN and
    # infinities in JSON written as null. Each entry: "table.column (row key)".
    cleaned: list[str] = field(default_factory=list)


def _clean(value: Any) -> tuple[Any, bool]:
    """(the value Postgres can store, whether it changed)."""
    if isinstance(value, str):
        return (value.replace("\x00", ""), True) if "\x00" in value else (value, False)
    if isinstance(value, float) and not math.isfinite(value):
        return None, True
    if isinstance(value, dict):
        out, changed = {}, False
        for k, v in value.items():
            out[k], c = _clean(v)
            changed |= c
        return out, changed
    if isinstance(value, list):
        out_list, changed = [], False
        for v in value:
            nv, c = _clean(v)
            out_list.append(nv)
            changed |= c
        return out_list, changed
    return value, False


def _revision(engine: Engine) -> str | None:
    from swe_tutor.db.migrate import current_revision

    return current_revision(engine)


def copy_all(src: Engine, dst: Engine, chunk: int = CHUNK) -> CopyReport:
    """Copy all rows from src to dst, parents before children. Checks first that both are at
    the same migration and dst is empty; afterwards that every table has the same row count."""
    if (a := _revision(src)) != (b := _revision(dst)):
        raise CopyError(f"the databases are at different migrations ({a} and {b}); migrate both first")
    tables = Base.metadata.sorted_tables
    with dst.connect() as conn:
        busy = [t.name for t in tables if conn.execute(select(func.count()).select_from(t)).scalar_one()]
    if busy:
        raise CopyError(f"the target isn't empty: {', '.join(busy)}")
    if src.dialect.name == "sqlite":
        with src.connect() as conn:
            if problems := conn.execute(text("PRAGMA foreign_key_check")).all():
                raise CopyError(f"the source has rows pointing at missing rows: {problems[:5]}")

    report = CopyReport()
    with _snapshot(src) as source:
        with dst.begin() as target:
            _copy_tables(source, target, tables, chunk, report)
        _verify(source, dst, report)
    return report


@contextmanager
def in_memory(db: Session) -> Iterator[Session]:
    """Everything a session sees, its unsaved changes too, in a SQLite database in memory: for work that's
    thousands of small queries, each a trip across the network on the shared database."""
    engine = create_engine("sqlite://", **engine_options("sqlite://"))
    try:
        Base.metadata.create_all(engine)
        db.flush()
        with engine.begin() as target:
            _copy_tables(db.connection(), target, Base.metadata.sorted_tables, CHUNK, CopyReport())
        with Session(engine, expire_on_commit=False) as copy:
            yield copy
    finally:
        engine.dispose()


@contextmanager
def _snapshot(src: Engine) -> Iterator[Connection]:
    """A connection that reads the whole source as of one moment: the daily backup copies a
    database the app (on the Mac or the phone) may be writing to meanwhile, and rows it adds
    mid-copy must be neither half-copied nor counted against the copy."""
    with src.connect() as conn:
        if src.dialect.name == "postgresql":
            conn.execution_options(isolation_level="REPEATABLE READ")
        else:
            conn.exec_driver_sql("BEGIN")  # a read transaction: a snapshot under WAL
        try:
            yield conn
        finally:
            conn.rollback()


def _copy_tables(source: Connection, target: Connection, tables, chunk: int, report: CopyReport) -> None:
    for table in tables:
        key = [c.name for c in table.primary_key.columns]
        n = 0
        result = source.execute(select(table).order_by(*table.primary_key.columns))
        while rows := result.mappings().fetchmany(chunk):
            batch = []
            for row in rows:
                row = dict(row)
                for column, value in row.items():
                    row[column], changed = _clean(value)
                    if changed:
                        report.cleaned.append(f"{table.name}.{column} ({', '.join(str(row[k]) for k in key)})")
                batch.append(row)
            target.execute(insert(table), batch)
            n += len(batch)
        report.rows[table.name] = n
    if target.dialect.name == "postgresql":
        _reset_sequences(target)


def _reset_sequences(conn) -> None:
    """Rows were inserted with their ids, so each id sequence starts after the highest one."""
    for table in Base.metadata.sorted_tables:
        pk = list(table.primary_key.columns)
        if len(pk) == 1 and pk[0].name == "id" and pk[0].type.python_type is int:
            conn.execute(text(f"SELECT setval(pg_get_serial_sequence('{table.name}', 'id'), "
                              f"COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM {table.name}"))


def _verify(a: Connection, dst: Engine, report: CopyReport) -> None:
    """Counts in the target against the snapshot the copy read (not the source as it is now)."""
    with dst.connect() as b:
        for table in Base.metadata.sorted_tables:
            count = select(func.count()).select_from(table)
            if (x := a.execute(count).scalar_one()) != (y := b.execute(count).scalar_one()):
                raise CopyError(f"{table.name}: {x} rows in the source, {y} copied")
        total = select(func.coalesce(func.sum(models.Attempt.score), 0.0))
        if abs(a.execute(total).scalar_one() - b.execute(total).scalar_one()) > 1e-6:
            raise CopyError("attempt scores differ after the copy")
    log.info("copied %d rows in %d tables (%d values cleaned)", sum(report.rows.values()), len(report.rows),
             len(report.cleaned))
