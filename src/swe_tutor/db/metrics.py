"""How many queries a request makes, and how long they take.

On SQLite each query is a function call; on the shared Postgres each one is a trip across the
internet (10-20 ms from the Mac). So pages are held to a query budget (tests/test_query_budget.py),
and every API response says what it cost (X-DB-Queries, X-DB-Ms).
"""

import time
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass

from sqlalchemy import event
from sqlalchemy.engine import Engine


@dataclass
class Counter:
    queries: int = 0
    ms: float = 0.0


_current: ContextVar[Counter | None] = ContextVar("db_counter", default=None)


def watch(engine: Engine) -> None:
    """Count the queries run on this engine against whatever request (or block) is counting."""

    @event.listens_for(engine, "before_cursor_execute")
    def _before(conn, cursor, statement, parameters, context, executemany):
        conn.info.setdefault("query_started", []).append(time.perf_counter())

    @event.listens_for(engine, "after_cursor_execute")
    def _after(conn, cursor, statement, parameters, context, executemany):
        started = conn.info["query_started"].pop()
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
