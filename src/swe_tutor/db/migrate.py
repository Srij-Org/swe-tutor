"""Apply Alembic migrations on startup so the database always matches the models."""

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect

from swe_tutor.config import PROJECT_ROOT


def migrate(db_path: Path) -> None:
    cfg = Config(str(PROJECT_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(PROJECT_ROOT / "migrations"))
    cfg.set_main_option("sqlalchemy.url", f"sqlite:///{db_path}")
    cfg.attributes["configure_logger"] = False
    engine = create_engine(f"sqlite:///{db_path}")
    try:
        tables = set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
    if "tracks" in tables and "alembic_version" not in tables:
        # Created before migrations existed; its schema is the baseline.
        command.stamp(cfg, "head")
    else:
        command.upgrade(cfg, "head")
