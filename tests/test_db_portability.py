"""The database layer works the same on SQLite (the Mac, tests) and Postgres (the shared Supabase
database): URLs and pool settings, copying everything between the two, daily snapshots, and
queries written portably."""

from datetime import date, timedelta

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.pool import NullPool, StaticPool

from swe_tutor.db.base import database_url, engine_options


def test_urls_for_files_memory_and_postgres():
    assert database_url(":memory:") == "sqlite://"
    assert database_url("/tmp/x.db") == "sqlite:////tmp/x.db"
    assert database_url("postgres://u:p@h:5432/d") == "postgresql+psycopg://u:p@h:5432/d"
    assert database_url("postgresql://u:p%40x@h/d") == "postgresql+psycopg://u:p%40x@h/d"  # % kept as typed


def test_pool_settings_per_place():
    assert engine_options("sqlite://")["poolclass"] is StaticPool
    assert engine_options("sqlite:////tmp/x.db")["connect_args"]["timeout"] == 30
    mac = engine_options("postgresql+psycopg://u@h/d")
    assert mac["pool_pre_ping"] and mac["pool_size"] == 5
    # A line that died while the Mac slept is noticed in a minute, not the two hours macOS takes by itself.
    silent = mac["connect_args"]
    assert silent["keepalives_idle"] + silent["keepalives_interval"] * silent["keepalives_count"] <= 60
    cloud = engine_options("postgresql+psycopg://u@h:6543/d", serverless=True)
    # Supabase's transaction pooler is the pool, and can't keep prepared statements between calls.
    assert cloud["poolclass"] is NullPool and cloud["connect_args"]["prepare_threshold"] is None


def _sqlite(path):
    from swe_tutor.db.migrate import migrate

    migrate(path)
    return create_engine(database_url(path))


def _seed(engine):
    from sqlalchemy.orm import Session

    from swe_tutor.db.models import Attempt, Item, Setting, StudySession, Topic, Track

    with Session(engine) as db:
        db.add_all([Track(id="python", name="Python"), Topic(id="py-loops", track_id="python", name="Loops")])
        db.flush()
        s = StudySession(kind="daily", state={"queue": [{"type": "review"}], "history": []})
        item = Item(topic_id="py-loops", level=1, kind="short", prompt="Why?\x00", model="t",
                    data={"rubric": ["a"], "weird": float("nan")})
        db.add_all([s, item, Setting(key="k", value={"nested": [1, 2]})])
        db.flush()
        db.add(Attempt(item_id=item.id, session_id=s.id, context="review", score=0.75, response={"text": "x"},
                       feedback={"verdict": "partially_correct"}, dont_know=False))
        db.commit()


def test_copy_moves_every_row_and_cleans_what_postgres_cant_store(tmp_path):
    from swe_tutor.db.copy import copy_all
    from swe_tutor.db.models import Attempt, Item, Setting, StudySession

    src, dst = _sqlite(tmp_path / "a.db"), _sqlite(tmp_path / "b.db")
    _seed(src)
    report = copy_all(src, dst)
    assert report.rows["attempts"] == 1 and report.rows["items"] == 1
    assert {c.split(" ")[0] for c in report.cleaned} == {"items.prompt", "items.data"}
    with dst.connect() as b:
        item = b.execute(select(Item.__table__)).mappings().one()
        assert item["prompt"] == "Why?" and item["data"]["weird"] is None
        assert b.execute(select(Setting.__table__.c.value)).scalar_one() == {"nested": [1, 2]}
        assert b.execute(select(StudySession.__table__.c.state)).scalar_one()["queue"] == [{"type": "review"}]
        assert b.execute(select(func.sum(Attempt.__table__.c.score))).scalar_one() == 0.75


def test_copy_refuses_a_target_with_data_or_another_schema(tmp_path):
    from alembic import command

    from swe_tutor.db.copy import CopyError, copy_all
    from swe_tutor.db.migrate import alembic_config

    src, dst = _sqlite(tmp_path / "a.db"), _sqlite(tmp_path / "b.db")
    _seed(src)
    _seed(dst)
    with pytest.raises(CopyError, match="isn't empty"):
        copy_all(src, dst)
    old = create_engine(database_url(tmp_path / "c.db"))
    with old.begin() as conn:
        cfg = alembic_config()
        cfg.attributes["connection"] = conn
        command.upgrade(cfg, "c3c462469323")  # the first migration only
    with pytest.raises(CopyError, match="different migrations"):
        copy_all(src, old)


def test_copy_reads_one_moment_while_the_app_keeps_writing(tmp_path, monkeypatch):
    from sqlalchemy.orm import Session

    from swe_tutor.db import copy
    from swe_tutor.db.models import Setting

    src, dst = _sqlite(tmp_path / "a.db"), _sqlite(tmp_path / "b.db")
    with src.connect() as conn:
        conn.exec_driver_sql("PRAGMA journal_mode=WAL")  # as the app runs it
    _seed(src)
    verify = copy._verify

    def app_writes_then_verify(*args):
        with Session(src) as db:  # e.g. a Claude call logged mid-backup
            db.add(Setting(key="late", value=1))
            db.commit()
        verify(*args)

    monkeypatch.setattr(copy, "_verify", app_writes_then_verify)
    report = copy.copy_all(src, dst)
    assert report.rows["settings"] == 1
    with src.connect() as a:
        assert a.execute(select(func.count()).select_from(Setting)).scalar_one() == 2


def test_snapshot_is_a_database_the_app_can_start_from(tmp_path):
    from swe_tutor.db.migrate import current_revision, head_revision
    from swe_tutor.db.snapshot import export_sqlite

    src = _sqlite(tmp_path / "a.db")
    _seed(src)
    path = export_sqlite(src, tmp_path / "backups" / "tutor-20261025.db")
    snap = create_engine(database_url(path))
    assert current_revision(snap) == head_revision()
    with snap.connect() as conn:
        assert conn.exec_driver_sql("SELECT count(*) FROM attempts").scalar_one() == 1
    assert not list((tmp_path / "backups").glob("*.partial"))


def test_a_copy_in_memory_has_unsaved_changes_and_leaves_the_database_alone(tmp_path):
    from sqlalchemy.orm import Session

    from swe_tutor.db.copy import in_memory
    from swe_tutor.db.models import Attempt, Setting

    src = _sqlite(tmp_path / "a.db")
    _seed(src)
    with Session(src) as db:
        db.add(Setting(key="unsaved", value=1))
        with in_memory(db) as copy:
            assert copy.get(Setting, "unsaved").value == 1
            attempt = copy.scalars(select(Attempt)).one()
            assert attempt.item.prompt == "Why?" and attempt.feedback == {"verdict": "partially_correct"}
            attempt.score = 0.0
            copy.commit()
        assert db.scalars(select(Attempt.score)).one() == 0.75


def test_snapshots_keep_two_weeks_and_six_month_starts(tmp_path):
    from swe_tutor.db.snapshot import prune

    today = date(2026, 10, 25)
    days = [today - timedelta(days=n) for n in range(0, 300, 3)]
    for d in days:
        (tmp_path / f"tutor-{d:%Y%m%d}.db").write_text("x")
    prune(tmp_path, today)
    kept = sorted(p.stem.removeprefix("tutor-") for p in tmp_path.glob("tutor-*.db"))
    recent = [d for d in days if (today - d).days < 14]
    assert all(f"{d:%Y%m%d}" in kept for d in recent)
    months = {k[:6] for k in kept if k not in {f"{d:%Y%m%d}" for d in recent}}
    assert len(months) <= 6 and len(kept) == len(recent) + len(months)


def test_scripts_that_only_read_use_the_latest_backup_of_a_shared_database(tmp_path, monkeypatch):
    from swe_tutor.config import get_settings
    from swe_tutor.db.snapshot import reading_source

    backups = tmp_path / "backups"
    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path))
    get_settings.cache_clear()
    assert reading_source()[0] == get_settings().db_url  # a local file costs nothing to read
    shared = "postgresql://someone@example.com/db"
    monkeypatch.setenv("TUTOR_DATABASE_URL", shared)
    get_settings.cache_clear()
    assert reading_source()[0] == shared  # nothing else to read
    backups.mkdir()
    for name in ("tutor-20261201.db", "tutor-20261217.db", "tutor-20261217.db.partial", "pre-open-book-1.db"):
        (backups / name).write_text("x")
    source, said = reading_source()
    assert source == backups / "tutor-20261217.db" and "17 December 2026" in said
    assert reading_source(live=True)[0] == shared
    get_settings.cache_clear()


def test_json_lookups_are_portable(db):
    """Re-tests and build tasks are found through JSON fields, written without SQLite's json_extract."""
    from swe_tutor.db.models import Item
    from swe_tutor.llm import generate

    retest = Item(topic_id="py-loops", level=1, kind="mcq", prompt="again", model="t", data={"retest_of": 7})
    build = Item(topic_id="py-loops", level=2, kind="code", prompt="build", model="t",
                 data={"build_topics": ["py-loops", "py-functions"]})
    plain = Item(topic_id="py-loops", level=2, kind="code", prompt="plain", model="t", data={})
    db.add_all([retest, build, plain])
    db.flush()
    assert generate.retest_items(db, 7) == [retest] and generate.retest_items(db, 8) == []
    assert generate.build_items(db, ["py-loops", "py-functions"]) == [build]


def test_the_phone_knows_every_migration():
    """The phone's deployment checks the shared database's revision against db/schema_head.py
    (it doesn't ship Alembic's history): it must list them all, oldest first."""
    from alembic.script import ScriptDirectory

    from swe_tutor.db.migrate import alembic_config
    from swe_tutor.db.schema_head import HEAD, REVISIONS, schema_state

    history = [r.revision for r in ScriptDirectory.from_config(alembic_config()).walk_revisions()][::-1]
    assert list(REVISIONS) == history, "add the new migration's revision to db/schema_head.py"
    assert schema_state(HEAD) == "current" and schema_state(REVISIONS[0]) == "behind"
    assert schema_state("a-newer-one") == "ahead" and schema_state(None) == "behind"
