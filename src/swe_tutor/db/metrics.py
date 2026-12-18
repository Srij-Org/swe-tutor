"""How many queries a request makes, how long they take, and how many bytes they bring back.

On SQLite each query is a function call; on the shared Postgres each one is a trip across the
internet (10-20 ms from the Mac). So pages are held to a query budget (tests/test_query_budget.py),
and every API response says what it cost (X-DB-Queries, X-DB-Ms).

Bytes are egress: Supabase's free plan meters every byte the database sends back (5 GB a month),
whether the Mac or the phone asked. On Postgres they're counted exactly from each result (its
values plus the wire's per-row framing); on SQLite only when TUTOR_COUNT_BYTES is set (the egress
profile and its test), estimated from the values the same way. Each byte is put down to a source
(a request's route, a background job), kept in a process-wide tally.
"""

import logging
import os
import re
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

from sqlalchemy import event
from sqlalchemy.engine import Engine

log = logging.getLogger(__name__)


@dataclass
class Counter:
    queries: int = 0
    ms: float = 0.0
    bytes: int = 0


_current: ContextVar[Counter | None] = ContextVar("db_counter", default=None)
_source: ContextVar[str] = ContextVar("db_source", default="other")
_tally: dict[str, int] = {}
_tally_lock = threading.Lock()

# The wire's framing around each row (a DataRow message: type, length, column count) and each value
# (its length); the values themselves come as text.
ROW_OVERHEAD = 7
VALUE_OVERHEAD = 4


def add_bytes(n: int) -> None:
    """Count `n` bytes read from the database against the current block and source."""
    if not n:
        return
    if (counter := _current.get()) is not None:
        counter.bytes += n
    label = _source.get()
    with _tally_lock:
        _tally[label] = _tally.get(label, 0) + n


def tally() -> dict[str, int]:
    """Bytes read so far in this process, by source."""
    with _tally_lock:
        return dict(_tally)


def take() -> dict[str, int]:
    """Bytes read since the last take, by source (the meter stores them); the tally starts again."""
    with _tally_lock:
        out = dict(_tally)
        _tally.clear()
    return out


def put_back(read: dict[str, int]) -> None:
    """Return what `take` gave, when it couldn't be stored."""
    with _tally_lock:
        for label, n in read.items():
            _tally[label] = _tally.get(label, 0) + n


@contextmanager
def source(label: str) -> Iterator[None]:
    """Put the bytes read inside the block down to `label` (a route, a background job)."""
    token = _source.set(label)
    try:
        yield
    finally:
        _source.reset(token)


def route_label(method: str, path: str) -> str:
    """A request's source: ids folded, so /api/topics/12 and /api/topics/13 count together."""
    return f"{method} {re.sub(r'/\d+(?=/|$)', '/:id', path)}"


def _pg_result_bytes(cursor) -> int:
    """What a Postgres (psycopg 3) result weighed on the wire: it's all fetched by execute. Never
    raises: counting must not break the query it counts (psycopg's builds differ a little)."""
    try:
        pg = cursor.pgresult
        if pg is None or not pg.ntuples:
            return 0
        rows, cols = pg.ntuples, pg.nfields
        payload = sum(len(pg.get_value(r, c) or b"") for r in range(rows) for c in range(cols))
        return payload + rows * (ROW_OVERHEAD + VALUE_OVERHEAD * cols)
    except Exception:
        log.debug("couldn't weigh a result", exc_info=True)
        return 0


def value_size(v: Any) -> int:
    """A value's size as Postgres would send it as text."""
    if v is None:
        return 0
    if isinstance(v, (str, bytes)):
        return len(v)
    return len(str(v))


def rows_size(rows: list) -> int:
    return sum(ROW_OVERHEAD + sum(VALUE_OVERHEAD + value_size(v) for v in row) for row in rows)


class CountingCursor(sqlite3.Cursor):
    """A SQLite cursor that counts what it fetches as if Postgres had sent it."""

    def fetchone(self):
        row = super().fetchone()
        if row is not None:
            add_bytes(rows_size([row]))
        return row

    def fetchmany(self, size: int | None = None):
        rows = super().fetchmany(self.arraysize if size is None else size)
        add_bytes(rows_size(rows))
        return rows

    def fetchall(self):
        rows = super().fetchall()
        add_bytes(rows_size(rows))
        return rows


class CountingConnection(sqlite3.Connection):
    def cursor(self, factory=CountingCursor):  # type: ignore[override]
        return super().cursor(factory)


def count_sqlite_bytes() -> bool:
    """Count SQLite's bytes too (the egress profile and its test); off otherwise, as it costs time."""
    return os.environ.get("TUTOR_COUNT_BYTES", "").lower() in ("1", "true", "yes")


def watch(engine: Engine) -> None:
    """Count the queries run on this engine against whatever request (or block) is counting."""

    @event.listens_for(engine, "before_cursor_execute")
    def _before(conn, cursor, statement, parameters, context, executemany):
        conn.info.setdefault("query_started", []).append(time.perf_counter())

    @event.listens_for(engine, "after_cursor_execute")
    def _after(conn, cursor, statement, parameters, context, executemany):
        started = conn.info["query_started"].pop()
        if engine.dialect.name == "postgresql":
            add_bytes(_pg_result_bytes(cursor))
        if (counter := _current.get()) is not None:
            counter.queries += 1
            counter.ms += (time.perf_counter() - started) * 1000


@contextmanager
def counting() -> Iterator[Counter]:
    """Count the queries made inside the block (and in threads it hands work to)."""
    counter = Counter()
    token = _current.set(counter)
    try:
        yield counter
    finally:
        _current.reset(token)
