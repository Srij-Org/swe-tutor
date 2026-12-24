"""SQLAlchemy engine, session factory and schema creation."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


class Base(DeclarativeBase):
    pass


_engine: Engine | None = None
_SessionLocal: sessionmaker[Session] | None = None


def _enable_sqlite_pragmas(dbapi_connection, _record) -> None:
    cursor = dbapi_connection.cursor()
    # WAL lets the UI read while a long LLM-backed write is in progress.
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.close()


def database_url(target: Path | str) -> str:
    """A SQLAlchemy URL for ':memory:', a SQLite file path, or a database URL."""
    target = str(target)
    if target == ":memory:":
        return "sqlite://"
    if "://" not in target:
        return f"sqlite:///{target}"
    if target.startswith(("postgres://", "postgresql://")):
        return "postgresql+psycopg://" + target.split("://", 1)[1]  # psycopg 3, not psycopg2
    return target


def engine_options(url: str, serverless: bool = False) -> dict[str, Any]:
    """create_engine arguments for a URL. SQLite: a busy timeout and threads sharing connections.
    Postgres: from the Mac, a small pool through Supabase's session pooler; from a serverless
    function, no pool of our own (the transaction pooler is the pool) and no prepared
    statements, which a transaction pooler can't keep across calls."""
    if make_url(url).get_backend_name() == "sqlite":
        # A generous busy timeout: concurrent requests (e.g. background question preparation) wait for each other.
        kwargs: dict[str, Any] = {"connect_args": {"check_same_thread": False, "timeout": 30}}
        from swe_tutor.db import metrics

        if metrics.count_sqlite_bytes():
            kwargs["connect_args"]["factory"] = metrics.CountingConnection
        if url == "sqlite://":
            from sqlalchemy.pool import StaticPool

            kwargs["poolclass"] = StaticPool
        return kwargs
    connect_args: dict[str, Any] = {"connect_timeout": 10,
                                    "application_name": "swe-tutor-cloud" if serverless else "swe-tutor-mac"}
    if serverless:
        from sqlalchemy.pool import NullPool

        return {"poolclass": NullPool, "connect_args": {**connect_args, "prepare_threshold": None}}
    # A line that died while the Mac slept is noticed within a minute. macOS by itself takes two hours, and a request
    # that was waiting for an answer on it would wait as long.
    connect_args |= {"keepalives_idle": 30, "keepalives_interval": 10, "keepalives_count": 3}
    return {"pool_size": 5, "max_overflow": 5, "pool_pre_ping": True, "pool_recycle": 300,
            "connect_args": connect_args}


def init_engine(target: Path | str, migrate: bool = True, serverless: bool = False) -> Engine:
    """Create the engine and bring the schema up to date. Pass ':memory:' in tests; a path for a
    SQLite file; or a URL (Postgres). migrate=False: the schema is someone else's job (the
    phone's deployment never migrates; the Mac does)."""
    global _engine, _SessionLocal
    url = database_url(target)
    if _engine is not None:
        _engine.dispose()
    _engine = create_engine(url, **engine_options(url, serverless))
    if _engine.dialect.name == "sqlite":
        event.listen(_engine, "connect", _enable_sqlite_pragmas)
    from swe_tutor.db import meter, metrics

    metrics.watch(_engine)
    from swe_tutor.engine.graph import forget_curriculum
    from swe_tutor.llm.generate import forget_bank_text

    forget_curriculum()  # the graph's kept rows, and the questions' kept wording, were another database's
    forget_bank_text()
    meter.forget()
    _SessionLocal = sessionmaker(bind=_engine, expire_on_commit=False)

    from swe_tutor.db import models  # noqa: F401  (registers tables)
    from swe_tutor.db.private import install

    install()  # a private codebase's content never reaches the shared database

    if url == "sqlite://":
        Base.metadata.create_all(_engine)  # tests: no migration history needed
    elif migrate:
        from swe_tutor.db.migrate import migrate as run_migrations

        run_migrations(_engine)
    return _engine


def get_engine() -> Engine:
    if _engine is None:
        raise RuntimeError("Database not initialised; call init_engine() first")
    return _engine


@contextmanager
def session_scope() -> Iterator[Session]:
    """A transactional scope: commits on success, rolls back on error."""
    if _SessionLocal is None:
        raise RuntimeError("Database not initialised; call init_engine() first")
    session = _SessionLocal()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def get_db() -> Iterator[Session]:
    """FastAPI dependency."""
    with session_scope() as session:
        yield session
