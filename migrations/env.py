"""Alembic environment: migrates the tutor's SQLite database.

Create a migration after changing src/swe_tutor/db/models.py:

    uv run alembic revision --autogenerate -m "describe the change"

Migrations are applied automatically when the app starts (see swe_tutor.db.migrate).
"""

from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool

from swe_tutor.config import get_settings
from swe_tutor.db import models  # noqa: F401  (registers tables on Base.metadata)
from swe_tutor.db.base import Base

config = context.config
if config.config_file_name is not None and config.attributes.get("configure_logger", True):
    fileConfig(config.config_file_name)

if not config.get_main_option("sqlalchemy.url"):
    config.set_main_option("sqlalchemy.url", f"sqlite:///{get_settings().db_path}")

target_metadata = Base.metadata


def render_item(type_, obj, autogen_context):
    # UTCDateTime is stored as a plain DATETIME column.
    if type_ == "type" and isinstance(obj, models.UTCDateTime):
        return "sa.DateTime()"
    return False


def run_migrations_offline() -> None:
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        render_as_batch=True,
        render_item=render_item,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = config.attributes.get("connection")
    if connectable is None:
        connectable = engine_from_config(config.get_section(config.config_ini_section, {}), prefix="sqlalchemy.",
                                         poolclass=pool.NullPool)
        with connectable.connect() as connection:
            _run(connection)
    else:
        _run(connectable)


def _run(connection) -> None:
    # render_as_batch: SQLite can't ALTER most things in place; batch mode rebuilds tables.
    context.configure(connection=connection, target_metadata=target_metadata, render_as_batch=True,
                      render_item=render_item)
    with context.begin_transaction():
        context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
