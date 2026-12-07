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
