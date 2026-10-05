"""SQLAlchemy engine, session factory and schema creation."""

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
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


def init_engine(db_path: Path | str) -> Engine:
    """Create the engine and tables. Pass ':memory:' in tests."""
    global _engine, _SessionLocal
    url = "sqlite://" if str(db_path) == ":memory:" else f"sqlite:///{db_path}"
    # A generous busy timeout: concurrent requests (e.g. background question preparation) wait for each other.
    kwargs: dict = {"connect_args": {"check_same_thread": False, "timeout": 30}}
    if str(db_path) == ":memory:":
        from sqlalchemy.pool import StaticPool

        kwargs["poolclass"] = StaticPool
    _engine = create_engine(url, **kwargs)
    event.listen(_engine, "connect", _enable_sqlite_pragmas)
    _SessionLocal = sessionmaker(bind=_engine, expire_on_commit=False)

    from swe_tutor.db import models  # noqa: F401  (registers tables)

    if str(db_path) == ":memory:":
        Base.metadata.create_all(_engine)  # tests: no migration history needed
    else:
        from swe_tutor.db.migrate import migrate

        migrate(Path(db_path))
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
