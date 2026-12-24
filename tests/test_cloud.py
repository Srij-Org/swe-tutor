"""The phone's deployment (TUTOR_MODE=cloud): signed in or nothing, only the phone's routes, no
code runners, vault or worker threads, and phone reviews that work end to end."""

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from swe_tutor.config import get_settings

PASSWORD = "correct horse battery staple"
ORIGIN = {"Origin": "https://testserver"}


@pytest.fixture
def cloud(tmp_path, monkeypatch):
    """A cloud-mode app on a migrated SQLite file standing in for the shared database."""
    from swe_tutor.api.auth import hash_password
    from swe_tutor.config import PROJECT_ROOT
    from swe_tutor.curriculum.loader import load_curriculum
    from swe_tutor.db.base import init_engine, session_scope

    db_file = tmp_path / "shared.db"
    init_engine(db_file)  # the Mac migrated it and synced the curriculum
    with session_scope() as db:
        load_curriculum(db, PROJECT_ROOT / "curriculum")
    for key, value in {"TUTOR_MODE": "cloud", "TUTOR_DATABASE_URL": f"sqlite:///{db_file}",
                       "TUTOR_DATA_DIR": str(tmp_path / "tmp"), "TUTOR_VAULT_DIR": str(tmp_path / "no-vault"),
                       "TUTOR_FRONTEND_DIST": str(tmp_path / "no-dist"), "TUTOR_SESSION_SECRET": "s3cret",
                       "TUTOR_AUTH_PASSWORD_HASH": hash_password(PASSWORD), "TUTOR_AUTH_USERNAME": "me",
                       "TUTOR_CRON_SECRET": "cron-secret"}.items():
        monkeypatch.setenv(key, value)
    get_settings.cache_clear()
    from swe_tutor.api import cloud as cloud_app
    from swe_tutor.api.app import create_app

    cloud_app._cache.update(epoch=None, schema=None)
    with TestClient(create_app(), base_url="https://testserver") as client:
        yield client
    get_settings.cache_clear()


def _sign_in(client):
    r = client.post("/api/login", json={"username": "me", "password": PASSWORD}, headers=ORIGIN)
    assert r.status_code == 200, r.text
    return r


def test_nothing_but_the_health_check_works_signed_out(cloud):
    assert cloud.get("/api/health").json()["ok"]
    for path in ("/api/pocket/today", "/api/status", "/api/progress"):
        r = cloud.get(path)
        assert r.status_code == 401 and r.json()["code"] == "auth", path


def test_signing_in_sets_a_year_long_locked_down_cookie(cloud):
    r = _sign_in(cloud)
    cookie = r.headers["set-cookie"]
    assert cookie.startswith("__Host-tutor_session=")
    for flag in ("HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=31536000"):
        assert flag.lower() in cookie.lower()
    assert cloud.get("/api/pocket/today").status_code == 200
    assert cloud.get("/api/auth").json() == {"signed_in": True}
    # The phone draws a still sketch of the brain, so it may read it (but not its history).
    assert cloud.get("/api/brain").status_code == 200
    assert cloud.get("/api/brain/history").status_code == 403


def test_wrong_passwords_are_refused_then_rate_limited(cloud):
    for _ in range(5):
        r = cloud.post("/api/login", json={"username": "me", "password": "guess"}, headers=ORIGIN)
        assert r.status_code == 401
    r = cloud.post("/api/login", json={"username": "me", "password": PASSWORD}, headers=ORIGIN)
    assert r.status_code == 429 and "Retry-After" in r.headers  # even the right one, for a while


def test_a_forged_old_or_signed_out_cookie_is_refused(cloud):
    from swe_tutor.api import auth

    _sign_in(cloud)
    good = cloud.cookies.get(auth.COOKIE)
    cloud.cookies.clear()
    payload, _ = good.rsplit(".", 1)
    cloud.cookies.set(auth.COOKIE, f"{payload}.forged")
    assert cloud.get("/api/pocket/today").status_code == 401
    old = auth.make_cookie(0, now=(auth.time.time() - timedelta(days=366).total_seconds()))
    cloud.cookies.clear()
    cloud.cookies.set(auth.COOKIE, old)
    assert cloud.get("/api/pocket/today").status_code == 401
    cloud.cookies.clear()
    cloud.cookies.set(auth.COOKIE, good)
    assert cloud.get("/api/pocket/today").status_code == 200
    assert cloud.post("/api/logout-all", headers=ORIGIN).status_code == 200
    cloud.cookies.set(auth.COOKIE, good)
    assert cloud.get("/api/pocket/today").status_code == 401  # signed out everywhere


def test_changes_must_come_from_the_site_itself(cloud):
    _sign_in(cloud)
    r = cloud.post("/api/sessions/pocket", json={"minutes": 5}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403 and r.json()["code"] == "origin"
    assert cloud.post("/api/sessions/pocket", json={"minutes": 5}).status_code == 403  # no Origin at all


@pytest.mark.parametrize("method,path", [
    ("POST", "/api/code/run"), ("POST", "/api/shell/run"), ("POST", "/api/shutdown"), ("POST", "/api/vault/open"),
    ("POST", "/api/sessions/daily"), ("POST", "/api/tutor/chat"), ("POST", "/api/milestones/1/review"),
    ("GET", "/api/resources"), ("POST", "/api/curriculum/research"), ("POST", "/api/settings/reload-key"),
    ("POST", "/api/settings/api-key"), ("GET", "/api/jobs"),
])
def test_mac_only_routes_dont_exist_on_the_phone(cloud, method, path):
    _sign_in(cloud)
    r = cloud.request(method, path, json={}, headers=ORIGIN)
    assert r.status_code == 403 and r.json()["code"] == "mac_only"


def test_the_phone_changes_only_its_own_settings(cloud):
    _sign_in(cloud)
    assert cloud.put("/api/settings", json={"settings": {"weekly_target_minutes": 300}}, headers=ORIGIN).status_code == 200
    r = cloud.put("/api/settings", json={"settings": {"monthly_budget_usd": 1000}}, headers=ORIGIN)
    assert r.status_code == 403 and r.json()["code"] == "mac_only"


def test_a_tick_with_nothing_new_skips_planning(cloud, monkeypatch):
    """The tick runs every ten minutes, and planning reads much of the shared database (metered
    as egress), so it plans only when something changed or a new part of the day began."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import StudySession
    from swe_tutor.engine import prepare
    from swe_tutor.llm import batch

    planned = []
    monkeypatch.setattr(batch, "collect_batches", lambda **_: 0)
    monkeypatch.setattr(prepare, "prepare_planned", lambda: planned.append(1) or 0)
    tick = lambda: cloud.post("/api/cron/tick", headers={"Authorization": "Bearer cron-secret"})  # noqa: E731
    assert tick().json() == {"collected": 0, "prepared": 0}
    assert tick().json()["unchanged"] is True
    assert planned == [1]
    with session_scope() as db:  # a session started (on the phone, say): the next tick plans again
        db.add(StudySession(kind="pocket", state={}))
    assert "unchanged" not in tick().json()
    assert planned == [1, 1]


def test_scheduled_calls_need_the_cron_secret(cloud):
    assert cloud.get("/api/cron/daily").status_code == 401
    assert cloud.get("/api/cron/daily", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert cloud.get("/api/cron/daily", headers={"Authorization": "Bearer cron-secret"}).status_code == 200


def test_nothing_mac_only_runs_in_the_engine_either(cloud):
    from swe_tutor.capabilities import MacOnly
    from swe_tutor.engine import prepare
    from swe_tutor.runner import code_runner, shell_runner
    from swe_tutor.vault.notes import get_vault
    from swe_tutor.vault.writer import NullVault

    with pytest.raises(MacOnly):
        code_runner.run_python("print(1)")
    with pytest.raises(MacOnly):
        shell_runner.run_commands("", "ls")
    assert isinstance(get_vault(), NullVault)
    assert not prepare.preparer.submit(("resources", "py-loops"), lambda: None, 0)


def test_a_phone_review_session_end_to_end(cloud):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item, StudySession
    from swe_tutor.engine import mastery, scheduler

    with session_scope() as db:
        mastery.infer_known(db, "net-internet-basics", 2)
        scheduler.ensure_unit(db, "net-internet-basics", 2).due = scheduler.now_utc() - timedelta(hours=2)
        db.add(Item(topic_id="net-internet-basics", level=2, kind="mcq", prompt="What does DNS look up?", model="t",
                    data={"choices": ["An address", "A port"], "answer_index": 0, "explanation": "e"}))
        db.add(StudySession(kind="daily", state={"queue": [], "current": None, "history": []}))
    _sign_in(cloud)
    today = cloud.get("/api/pocket/today").json()
    assert today["due"] == 1 and today["open_session"] is None
    sid = cloud.post("/api/sessions/pocket", json={"minutes": 5}, headers=ORIGIN).json()["session_id"]
    shown = cloud.get(f"/api/sessions/{sid}/current").json()
    assert shown["step"]["phone"] and shown["item"]["kind"] == "mcq"
    answered = cloud.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 0}, "confidence": 3}, headers=ORIGIN).json()
    assert answered["score"] == 1.0
    assert cloud.post(f"/api/sessions/{sid}/next", headers=ORIGIN).json()["type"] == "complete"
    assert cloud.get("/api/sessions/1/current").json()["code"] == "mac_only"  # the Mac's session stays there
    assert not (get_settings().vault_dir).exists()


def test_the_phone_is_in_one_subject_at_a_time(cloud):
    """Each subject is its own space on the phone too: the header says which, its reviews and its
    weekly target are its own, and the switcher's list says what waits in the others."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item, StudySession
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.engine import mastery, scheduler
    from swe_tutor.scope import use

    with session_scope() as db:
        set_setting(db, "active_subjects", ["swe", "psychology"])
        for topic in ("net-internet-basics", "psy-science"):
            mastery.infer_known(db, topic, 2)
            scheduler.ensure_unit(db, topic, 2).due = scheduler.now_utc() - timedelta(hours=2)
            db.add(Item(topic_id=topic, level=2, kind="mcq", prompt=f"A question on {topic}?", model="t",
                        data={"choices": ["Yes", "No"], "answer_index": 0, "explanation": "e"}))
    _sign_in(cloud)
    listed = {s["id"]: s["due"] for s in cloud.get("/api/subjects").json()["subjects"] if s["active"]}
    assert listed == {"swe": 1, "psychology": 1}

    psy = {**ORIGIN, "X-Tutor-Subject": "psychology"}
    assert cloud.get("/api/pocket/today", headers=psy).json()["due"] == 1
    sid = cloud.post("/api/sessions/pocket", json={"minutes": 5}, headers=psy).json()["session_id"]
    assert cloud.get(f"/api/sessions/{sid}/current", headers=psy).json()["topic"]["id"] == "psy-science"
    assert cloud.put("/api/settings", json={"settings": {"weekly_target_minutes": 90}}, headers=psy).status_code == 200
    with session_scope() as db:
        assert db.get(StudySession, sid).subject_id == "psychology"
        with use("psychology"):
            assert get_setting(db, "weekly_target_minutes") == 90
        with use("swe"):
            assert get_setting(db, "weekly_target_minutes") == 420  # software engineering's own is untouched


def test_without_sign_in_set_up_it_says_so(cloud, monkeypatch):
    monkeypatch.delenv("TUTOR_SESSION_SECRET")
    get_settings.cache_clear()
    r = cloud.get("/api/pocket/today")
    assert r.status_code == 503 and r.json()["code"] == "setup"
    assert cloud.get("/api/health").status_code == 200


@pytest.mark.parametrize("phone,place", [(True, "Raise it on your computer (Settings → Spending)"), (False, "Raise it in Settings → Spending")])
def test_a_budget_reached_says_where_to_raise_it(db, monkeypatch, phone, place):
    """Settings is only on the computer."""
    from swe_tutor import capabilities
    from swe_tutor.db.models import LLMCall
    from swe_tutor.db.settings_store import set_setting
    from swe_tutor.llm.client import BudgetExceeded, llm

    monkeypatch.setattr(capabilities, "cloud", lambda: phone)
    set_setting(db, "active_subjects", ["swe", "psychology"])
    set_setting(db, "monthly_budget_usd", 2.0)
    set_setting(db, "subject_budget_usd", 1.0, subject="psychology")
    db.add(LLMCall(purpose="generate_items", model="claude-sonnet-5-5", cost_usd=3.0, subject_id="psychology"))
    db.commit()
    for topic, limit in (("py-functions", "Monthly budget of $2"), ("psy-science", "This subject's monthly limit of $1")):
        with pytest.raises(BudgetExceeded) as reached:
            llm._check_budget("resources", topic)
        assert str(reached.value).startswith(limit) and place in str(reached.value)


def test_torch_is_off_on_the_phone(monkeypatch):
    from swe_tutor import capabilities

    monkeypatch.setattr(capabilities, "cloud", lambda: True)
    assert capabilities.caps()["torch"] is False
    assert capabilities.torch_installed() is False
