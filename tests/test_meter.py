"""The egress meter (db/meter.py): what the Mac and the phone read adds up per billing month, and
saver mode pauses the background reads that can wait, never studying."""

from datetime import UTC, date, datetime

import pytest
from fastapi.testclient import TestClient

from swe_tutor.db import meter, metrics
from swe_tutor.db.settings_store import get_setting

GB = 10**9
NOW = datetime(2026, 12, 18, 9, tzinfo=UTC)


@pytest.fixture
def metered(monkeypatch):
    """A database whose bytes are counted, standing in for the shared one; nothing read yet."""
    monkeypatch.setattr(meter, "metered", lambda _db: True)
    metrics.take()
    meter.forget()
    yield
    metrics.take()
    meter.forget()


def _read(n: int, label: str = "GET /api/today") -> None:
    with metrics.source(label):
        metrics.add_bytes(n)


@pytest.mark.parametrize(("today", "start", "end"), [
    (date(2026, 12, 18), date(2026, 12, 2), date(2027, 1, 2)),
    (date(2026, 12, 2), date(2026, 12, 2), date(2027, 1, 2)),
    (date(2027, 1, 1), date(2026, 12, 2), date(2027, 1, 2)),
    (date(2027, 3, 1), date(2027, 2, 2), date(2027, 3, 2)),
])
def test_billing_months(today, start, end):
    assert meter.cycle_start(2, today) == start
    assert meter.next_cycle(start) == end


def test_reads_add_up_by_device_and_source(db, metered, monkeypatch):
    _read(1000)
    _read(500, "job:snapshot")
    meter.flush(NOW)
    _read(200)
    meter.flush(NOW)
    monkeypatch.setattr("swe_tutor.capabilities.cloud", lambda: True)
    _read(50, "GET /api/pocket/today")
    meter.flush(NOW)
    used = meter.usage(db, NOW)
    assert (used["computer"], used["phone"], used["used_bytes"]) == (1700, 50, 1750)
    assert used["resets_on"] == "2027-01-02" and not used["saver"]
    db.expire_all()
    assert get_setting(db, "egress_meter")["sources"]["computer"] == {"GET /api/today": 1200, "job:snapshot": 500}


def test_a_new_billing_month_starts_again(db, metered):
    meter.record_reading(db, 13 * GB, 2, NOW)
    assert meter.usage(db, NOW)["exceeded"]
    later = datetime(2027, 1, 2, 1, tzinfo=UTC)
    assert meter.usage(db, later)["used_bytes"] == 0  # before anything's stored, too
    _read(70)
    meter.flush(later)
    used = meter.usage(db, later)
    assert used["used_bytes"] == 70 and used["read_at"] is None and not used["saver"]


def test_supabases_own_figure_is_counted_on_from(db, metered):
    _read(900)  # already in the figure
    meter.record_reading(db, 3 * GB, 5, NOW)
    _read(100)
    meter.flush(NOW)
    used = meter.usage(db, NOW)
    assert used["used_bytes"] == 3 * GB + 100 and used["cycle_day"] == 5 and used["resets_on"] == "2027-01-05"


def test_what_couldnt_be_stored_is_counted_next_time(db, metered, monkeypatch):
    _read(300)
    with monkeypatch.context() as m:
        m.setattr(meter, "_store", lambda *_: (_ for _ in ()).throw(RuntimeError("database unreachable")))
        with pytest.raises(RuntimeError):
            meter.flush(NOW)
    meter.flush(NOW)
    assert meter.usage(db, NOW)["used_bytes"] == 300


def test_many_sources_stay_a_small_row(db, metered):
    for i in range(100):
        _read(i + 1, f"GET /api/{i}")
    meter.flush(NOW)
    assert meter.usage(db, NOW)["used_bytes"] == 5050
    db.expire_all()
    stored = get_setting(db, "egress_meter")["sources"]["computer"]
    assert len(stored) == meter.KEEP_SOURCES + 1 and stored["GET /api/99"] == 100


@pytest.mark.parametrize(("gb", "saver", "urgent"), [(3.9, False, False), (4.0, True, False), (4.75, True, True)])
def test_saver_mode_starts_at_80_percent(db, metered, gb, saver, urgent):
    meter.record_reading(db, round(gb * GB), 2)
    used = meter.usage(db)
    assert (used["saver"], used["urgent"]) == (saver, urgent) and meter.saving() is saver


def test_saver_mode_pauses_backups_and_the_catch_up(db, metered, monkeypatch, tmp_path):
    from types import SimpleNamespace

    from swe_tutor.db import snapshot
    from swe_tutor.vault import catchup_sync

    copies, runs = [], []
    monkeypatch.setattr(snapshot, "get_engine", lambda: SimpleNamespace(dialect=SimpleNamespace(name="postgresql")))
    monkeypatch.setattr(snapshot, "backups_dir", lambda: tmp_path)
    monkeypatch.setattr(snapshot, "export_sqlite", lambda _engine, path: copies.append(path) or path)
    monkeypatch.setattr(catchup_sync, "run", lambda _db: runs.append(1) or {})
    monkeypatch.setattr(catchup_sync, "_caught_up", False)
    meter.record_reading(db, 4 * GB, 2)
    assert snapshot.snapshot_if_due() is None and not copies
    catchup_sync.run_now()
    catchup_sync.run_now()
    assert len(runs) == 1  # once when the app opens, then it waits
    meter.record_reading(db, GB, 2)
    catchup_sync.run_now()
    assert len(runs) == 2 and snapshot.snapshot_if_due() is not None


@pytest.fixture
def client(tmp_path, monkeypatch):
    from swe_tutor.config import get_settings

    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TUTOR_VAULT_DIR", str(tmp_path / "vault"))
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_settings_takes_supabases_figure(client, metered):
    assert client.get("/api/status").json()["egress"]["used_bytes"] == 0
    r = client.post("/api/settings/egress", json={"used_gb": 13.28, "cycle_day": 2})
    assert r.status_code == 200 and r.json()["used_bytes"] == 13_280_000_000
    assert client.get("/api/status").json()["egress"]["exceeded"] is True
    assert client.post("/api/settings/egress", json={"used_gb": -1, "cycle_day": 2}).status_code == 422
    assert client.put("/api/settings", json={"settings": {"egress_meter": {}}}).status_code == 400
    assert client.get("/api/today").status_code == 200  # over the limit, studying still works


def test_nothing_is_metered_on_this_computers_own_file(client):
    assert client.get("/api/status").json()["egress"] is None
    assert client.post("/api/settings/egress", json={"used_gb": 1, "cycle_day": 2}).status_code == 400


def test_the_phone_stores_what_it_read_after_a_request(db, metered, monkeypatch):
    monkeypatch.setattr("swe_tutor.capabilities.cloud", lambda: True)
    _read(10)
    meter.flush_phone()
    assert meter.usage(db)["phone"] == 10
    _read(20)
    meter.flush_phone()  # moments later and little: waits
    assert meter.usage(db)["phone"] == 10
    _read(meter.PHONE_FLUSH_BYTES)
    meter.flush_phone()
    assert meter.usage(db)["phone"] == 30 + meter.PHONE_FLUSH_BYTES
