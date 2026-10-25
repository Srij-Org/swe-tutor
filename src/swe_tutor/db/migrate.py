"""Apply Alembic migrations on startup so the database always matches the models."""

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect
from sqlalchemy.engine import Engine

from swe_tutor.config import PROJECT_ROOT


def alembic_config() -> Config:
    cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    cfg.attributes["configure_logger"] = False
    return cfg


def migrate(target: Engine | Path | str) -> None:
    """Bring a database (an engine, or a SQLite file path) up to the latest migration. The
    connection is handed to Alembic directly: a URL in the config would be read through
    ConfigParser, which chokes on a % in a password."""
    from swe_tutor.db.base import database_url

    own = not isinstance(target, Engine) or target.dialect.name == "sqlite"
    # SQLite gets an engine of its own, without the app's foreign_keys pragma: batch migrations
    # rebuild tables, which foreign keys being enforced would block.
    engine = create_engine(target.url if isinstance(target, Engine) else database_url(target)) if own else target
    try:
        with engine.begin() as connection:
            cfg = alembic_config()
            cfg.attributes["connection"] = connection
            tables = set(inspect(connection).get_table_names())
            if "tracks" in tables and "alembic_version" not in tables:
                # Created before migrations existed; its schema is the baseline.
                command.stamp(cfg, "head")
            else:
                command.upgrade(cfg, "head")
            if connection.dialect.name == "postgresql":
                lock_tables(connection)
    finally:
        if own:
            engine.dispose()


def lock_tables(connection) -> None:
    """Row-level security on, with no policies, on every table: Supabase publishes tables to the
    web through its Data API, and this way its public roles can read and write nothing. (The app
    connects as the owner, which row-level security doesn't apply to.)"""
    from sqlalchemy import text

    for (name,) in connection.execute(text(
            "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = current_schema() AND c.relkind = 'r' AND NOT c.relrowsecurity")):
        connection.execute(text(f'ALTER TABLE "{name}" ENABLE ROW LEVEL SECURITY'))


def current_revision(engine: Engine) -> str | None:
    """The database's migration revision (None before the first one)."""
    from alembic.runtime.migration import MigrationContext

    with engine.connect() as connection:
        return MigrationContext.configure(connection).get_current_revision()


def head_revision() -> str:
    from alembic.script import ScriptDirectory

    return ScriptDirectory.from_config(alembic_config()).get_current_head()
