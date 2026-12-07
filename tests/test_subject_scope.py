"""Each subject is its own space (scope.py): a request in one subject (the `X-Tutor-Subject` header)
sees nothing of another, its sessions are its own, and another subject's reviews wait rather than
crowd it out. No header keeps the old behaviour: every subject you're studying."""

from datetime import UTC, datetime, timedelta

import pytest
from fsrs import Card
from sqlalchemy import select

from swe_tutor import scope
from swe_tutor.config import get_settings
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import LLMCall, ReviewUnit, StudySession, Topic, Track
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine.graph import load_graph


def due_unit(topic: str, due: datetime) -> ReviewUnit:
    return ReviewUnit(topic_id=topic, level=1, card=Card(due=due).to_dict(), due=due)

PSY = {"X-Tutor-Subject": "psychology"}
SWE = {"X-Tutor-Subject": "swe"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        with session_scope() as db:
            set_setting(db, "active_subjects", ["swe", "psychology"])
            yesterday = datetime.now(UTC) - timedelta(days=1)
            for topic in ("py-functions", "psy-science"):
                db.add(due_unit(topic, yesterday))
            set_setting(db, "goals", ["py-classes", "psy-research-designs"])
        yield c
    get_settings.cache_clear()


def subject_of_topics(ids) -> set[str]:
    with session_scope() as db:
        return {db.get(Track, db.get(Topic, t).track_id).subject_id for t in ids}


def test_a_request_in_one_subject_sees_nothing_of_another(client):
    graph = client.get("/api/graph", headers=PSY).json()
    assert {t["subject_id"] for t in graph["tracks"]} == {"psychology"}
    assert subject_of_topics(t["id"] for t in client.get("/api/brain", headers=PSY).json()["topics"]) == {"psychology"}
    assert client.get("/api/status", headers=PSY).json()["features"] == []  # no Interviews, Codebases, ...
    assert client.get("/api/status", headers=SWE).json()["features"]

    today = client.get("/api/today", headers=PSY).json()
    assert today["due_reviews"] == 1  # psychology's, not software engineering's
    assert subject_of_topics(f["topic_id"] for f in today["frontier"]) == {"psychology"}
    assert subject_of_topics(f["topic_id"] for f in client.get("/api/pulse", headers=PSY).json()["frontier"]) <= {
        "psychology"
    }

    assert [g["id"] for g in client.get("/api/goals", headers=PSY).json()["own"]] == ["psy-research-designs"]
    assert [g["id"] for g in client.get("/api/goals", headers=SWE).json()["own"]] == ["py-classes"]
    assert all(lab["topics"] == [] for lab in client.get("/api/labs", headers=PSY).json()["labs"])

    for path in ("/api/progress", "/api/stats"):
        names = {t.get("name") or t.get("track") for t in client.get(path, headers=PSY).json()["tracks"]}
        with session_scope() as db:
            psy = {t.name for t in db.scalars(select(Track).where(Track.subject_id == "psychology"))}
        assert names and names <= psy, path


def test_no_header_is_every_subject_you_study(client):
    assert client.get("/api/today").json()["due_reviews"] == 2
    graph = client.get("/api/graph").json()
    assert {t["subject_id"] for t in graph["tracks"]} == {"swe", "psychology"}


def test_a_subject_you_are_not_studying_is_ignored(client):
    with session_scope() as db:
        set_setting(db, "active_subjects", ["swe"])
    assert client.get("/api/today", headers=PSY).json()["due_reviews"] == 1  # software engineering's
    assert {t["subject_id"] for t in client.get("/api/graph", headers=PSY).json()["tracks"]} == {"swe"}


def test_each_subject_has_its_own_session_and_the_other_waits(client):
    swe_id = client.post("/api/sessions/daily", json={}, headers=SWE).json()["session_id"]
    psy_id = client.post("/api/sessions/daily", json={}, headers=PSY).json()["session_id"]
    with session_scope() as db:
        swe, psy = db.get(StudySession, swe_id), db.get(StudySession, psy_id)
        assert (swe.subject_id, psy.subject_id) == ("swe", "psychology")
        assert swe.ended_at is None  # starting psychology's leaves software engineering's waiting
        assert subject_of_topics(st["topic_id"] for st in psy.state["queue"] if st.get("topic_id")) == {"psychology"}
    assert client.get("/api/today", headers=SWE).json()["open_session"]["id"] == swe_id
    assert client.get("/api/pulse", headers=PSY).json()["open_session"]["id"] == psy_id

    again = client.post("/api/sessions/daily", json={}, headers=PSY).json()["session_id"]
    with session_scope() as db:
        assert db.get(StudySession, psy_id).ended_at is not None  # one at a time within a subject
        assert db.get(StudySession, swe_id).ended_at is None
        assert db.get(StudySession, again).ended_at is None


def test_another_subjects_overdue_reviews_never_crowd_this_one_out(db):
    from swe_tutor.engine import session as sess

    set_setting(db, "active_subjects", ["swe", "psychology"])
    long_ago = datetime.now(UTC) - timedelta(days=30)
    swe_topics = [t.id for t in db.scalars(select(Topic).join(Track).where(Track.subject_id == "swe"))]
    for t in swe_topics[: sess.REVIEW_CAP + 60]:  # more than the old window of most-overdue units
        db.add(due_unit(t, long_ago))
    db.add(due_unit("psy-science", datetime.now(UTC) - timedelta(hours=1)))
    db.flush()
    steps = sess.plan_daily(db, load_graph(db, subject="psychology"), consume_recall=False)
    assert "psy-science" in {st.get("topic_id") for st in steps if st["type"] == "review"}


def test_the_graph_takes_the_request_subject(db):
    set_setting(db, "active_subjects", ["swe", "psychology"])
    with scope.use("psychology"):
        graph = load_graph(db)
    assert graph.subject == "psychology" and graph.studying() == "psychology"
    assert graph.active("psy-science") and not graph.active("py-functions") and not graph.in_scope("py-functions")
    assert load_graph(db).subject is None and load_graph(db).studying() is None  # both subjects


def test_spend_is_logged_with_the_calls_subject(db):
    from swe_tutor.llm import prompts
    from swe_tutor.llm.client import LLM, llm

    LLM._system(prompts.ITEM_WRITER, "psy-science")
    llm._log("generate_items", "claude-sonnet-5-5")
    LLM._system(prompts.INTERVIEWER, "py-functions")  # no placeholders, still its topic's subject
    llm._log("generate_items", "claude-sonnet-5-5")
    with session_scope() as own:
        assert [c.subject_id for c in own.scalars(select(LLMCall).order_by(LLMCall.id))][-2:] == ["psychology", "swe"]


# ---------------------------------------------------------------- each subject's own settings


def test_each_subject_has_its_own_about_you_weekly_target_and_welcome(client):
    from swe_tutor.db.models import Setting

    put = client.put("/api/settings", headers=PSY,
                     json={"settings": {"learner_profile": "A nurse, curious about why people act as they do.",
                                        "weekly_target_minutes": 120, "onboarded": True}})
    assert put.status_code == 200, put.text
    psy = client.get("/api/settings", headers=PSY).json()["settings"]
    assert (psy["learner_profile"], psy["weekly_target_minutes"], psy["onboarded"]) == (
        "A nurse, curious about why people act as they do.", 120, True)
    for headers in (SWE, {}):  # software engineering's are the plain rows, untouched
        own = client.get("/api/settings", headers=headers).json()["settings"]
        assert (own["learner_profile"], own["weekly_target_minutes"]) == ("", 420)
    with session_scope() as db:
        assert db.get(Setting, "weekly_target_minutes") is None
        assert db.get(Setting, "subject_settings").value["psychology"]["weekly_target_minutes"] == 120
    assert client.get("/api/pulse", headers=PSY).json()["weekly_target_minutes"] == 120
    assert client.get("/api/pulse", headers=SWE).json()["weekly_target_minutes"] == 420


def test_settings_the_app_keeps_cannot_be_set_and_accents_are_presets(client):
    for bad in ({"subject_settings": {}}, {"last_subject": "swe"}, {"accent": "green"},
                {"subject_budget_usd": -5}, {"subject_budget_usd": True}):
        assert client.put("/api/settings", json={"settings": bad}, headers=PSY).status_code >= 400, bad
    ok = client.put("/api/settings", json={"settings": {"accent": "violet", "subject_budget_usd": 10}}, headers=PSY)
    assert ok.status_code == 200 and ok.json()["settings"]["accent"] == "violet"
    assert client.get("/api/settings", headers=SWE).json()["settings"]["accent"] is None


def test_prompts_carry_the_about_you_of_the_topics_subject(db):
    from swe_tutor.llm import prompts
    from swe_tutor.llm.client import LLM

    set_setting(db, "active_subjects", ["swe", "psychology"])
    set_setting(db, "learner_profile", "I build web apps.")
    set_setting(db, "learner_profile", "New to psychology, reading for fun.", subject="psychology")
    db.commit()
    assert "New to psychology, reading for fun." in LLM._system(prompts.ITEM_WRITER, "psy-science")
    assert "I build web apps." in LLM._system(prompts.ITEM_WRITER, "py-functions")
    with scope.use("psychology"):  # no topic: the subject the request is in
        assert "New to psychology" in LLM._system(prompts.TUTOR)


def test_each_subject_has_its_own_depth_plan(db):
    from swe_tutor.config import PROJECT_ROOT
    from swe_tutor.curriculum.loader import load_curriculum

    def target(topic: str) -> int:
        return db.get(Topic, topic).target_level

    swe_before = target("py-functions")
    plan = {"deep_tracks": ["psy-methods"], "deep_level": 5, "breadth_level": 2, "deep_weight": 2, "wip_limit": 3}
    set_setting(db, "depth_plan", plan, subject="psychology")
    load_curriculum(db, PROJECT_ROOT / "curriculum")
    assert target("psy-science") == 5  # a deep track of psychology's
    assert target("py-functions") == swe_before  # software engineering has no plan
    with scope.use("psychology"):
        set_setting(db, "active_subjects", ["swe", "psychology"])
        from swe_tutor.db.settings_store import get_setting
        assert get_setting(db, "depth_plan") == plan
    assert get_setting(db, "depth_plan") is None


def test_streak_and_calibration_count_only_the_subject_you_are_in(db):
    from swe_tutor.db.models import Attempt, Item
    from swe_tutor.engine import stats

    set_setting(db, "active_subjects", ["swe", "psychology"])
    for topic, confidence in (("py-functions", 4), ("psy-science", 1)):
        item = Item(topic_id=topic, level=1, kind="mcq", prompt="Q", data={}, model="fake")
        db.add(item)
        db.flush()
        db.add(Attempt(item_id=item.id, context="practice", response={}, score=1.0, feedback={}, confidence=confidence))
    db.flush()
    with scope.use("psychology"):
        counts = {c["confidence"]: c["count"] for c in stats.calibration(db)}
        assert counts == {1: 1, 2: 0, 3: 0, 4: 0} and stats.streak(db) == 1
    with scope.use("swe"):
        assert {c["confidence"]: c["count"] for c in stats.calibration(db)}[4] == 1
    assert sum(c["count"] for c in stats.calibration(db)) == 2  # no subject: everything


def test_a_subjects_own_limit_stops_its_optional_work_only(db):
    from swe_tutor.llm.client import BudgetExceeded, budget_status, llm

    set_setting(db, "active_subjects", ["swe", "psychology"])
    set_setting(db, "subject_budget_usd", 1.0, subject="psychology")
    db.add(LLMCall(purpose="generate_items", model="claude-sonnet-5-5", cost_usd=1.5, subject_id="psychology"))
    db.commit()
    with pytest.raises(BudgetExceeded, match="This subject's monthly limit"):
        llm._check_budget("resources", "psy-science")
    llm._check_budget("resources", "py-functions")  # software engineering has no limit of its own
    llm._check_budget("grade", "psy-science")  # marking your answers is never stopped
    with scope.use("psychology"):
        status = budget_status()
    assert status["exceeded"] and status["subject"] == {"id": "psychology", "spent": 1.5, "budget": 1.0,
                                                        "warn": True, "exceeded": True}
    assert not budget_status()["exceeded"] and budget_status()["subject"] is None


def test_writing_ahead_follows_the_subject_you_were_last_in(client):
    from swe_tutor.db.settings_store import get_setting

    client.post("/api/sessions/daily", json={}, headers=PSY)
    with session_scope() as db:
        assert get_setting(db, "last_subject") == "psychology"


def test_the_switcher_hears_what_waits_in_each_subject(client):
    listed = {s["id"]: s for s in client.get("/api/subjects", headers=PSY).json()["subjects"]}
    assert (listed["swe"]["due"], listed["psychology"]["due"]) == (1, 1)  # whichever subject you're in
    assert (listed["swe"]["accent"], listed["psychology"]["accent"]) == ("orange", "violet")
    assert client.put("/api/settings", json={"settings": {"accent": "teal", "onboarded": True}}, headers=PSY).status_code == 200
    listed = {s["id"]: s for s in client.get("/api/subjects").json()["subjects"]}
    assert listed["psychology"]["accent"] == "teal" and listed["psychology"]["onboarded"]
    assert listed["swe"]["accent"] == "orange" and not listed["swe"]["onboarded"]
