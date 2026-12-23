"""While Claude works for a minute or two, the rest of the app carries on: nothing else has to wait for it, and what you
do meanwhile isn't undone when it's finished."""

import sqlite3

import pytest
from fastapi.testclient import TestClient

from swe_tutor.config import get_settings
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import JobApplication, Milestone, Project
from swe_tutor.llm import interview_research, projects
from swe_tutor.llm import subject_builder as builder
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import CodeReview, ProjectProposals, ProjectSpec


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app(), headers={"X-Tutor-Subject": "swe"}) as c:
        yield c
    get_settings.cache_clear()


def _claude(monkeypatch, reply, meanwhile=lambda: None):
    """Claude's reply, and what you do in the app while it's on its way; returns what Claude was asked."""
    asked = []

    def structured(purpose, system, prompt, output, **kw):
        asked.append(prompt)
        meanwhile()
        return reply

    monkeypatch.setattr(llm, "structured", structured)
    return asked


def _write_elsewhere():
    """An answer saved in another request: it can't be, if this one holds the database."""
    other = sqlite3.connect(get_settings().db_path, timeout=0.1)
    with other:
        other.execute("INSERT INTO settings (key, value) VALUES ('meanwhile', 'true')")
    other.close()


IDEAS = ProjectProposals(projects=[ProjectSpec(
    title="A new idea", pitch="P.", why_this_helps="W.", topic_ids=[], est_hours=8, stack=[], milestones=[], scale_challenges=[])])


def test_answers_can_be_saved_while_project_ideas_are_written(client, monkeypatch):
    with session_scope() as db:
        db.add(Project(title="An old idea", pitch="", status="proposed"))
    asked = _claude(monkeypatch, IDEAS, _write_elsewhere)
    assert client.post("/api/projects/propose").status_code == 200
    assert [p["title"] for p in client.get("/api/projects").json()] == ["A new idea"]  # in the old one's place
    assert "An old idea" in asked[0].split("don't repeat")[1]  # and asked for something else


def _project(db, *statuses):
    p = Project(title="Notes", pitch="", status="active")
    p.milestones = [Milestone(order_index=i, title=f"Part {i + 1}", topic_ids=[], status=s) for i, s in enumerate(statuses)]
    db.add(p)
    db.flush()
    return p


PASSED = CodeReview(summary="Good.", strengths=[], issues=[], design_questions=[], acceptance_met=[], passed=True, topic_evidence=[])


def test_a_milestone_marked_done_while_another_is_reviewed_still_counts(client, monkeypatch, tmp_path):
    (tmp_path / "code").mkdir()
    (tmp_path / "code" / "a.py").write_text("x = 1\n")
    with session_scope() as db:
        first, second = _project(db, "todo", "todo").milestones
    _claude(monkeypatch, PASSED, lambda: client.post(f"/api/milestones/{first.id}/status", json={"status": "done"}))
    r = client.post(f"/api/milestones/{second.id}/review", json={"repo_path": str(tmp_path / "code")})
    assert r.status_code == 200, r.text
    [project] = client.get("/api/projects").json()
    assert [m["status"] for m in project["milestones"]] == ["done", "done"]
    assert project["status"] == "done"


def test_an_interview_drill_during_its_research_keeps_its_place(client, monkeypatch):
    app_id = client.post("/api/interviews", json={"company": "Beta", "role": "SWE"}).json()["id"]

    def drill():
        with session_scope() as db:
            app = db.get(JobApplication, app_id)
            app.state = {**app.state, "rounds": {"coding": {"rung": 3}}}

    def research(db, graph, app):
        db.commit()
        drill()
        return {"summary": "Two rounds.", "proposals": []}, []

    monkeypatch.setattr(interview_research, "research", research)
    assert client.post(f"/api/interviews/{app_id}/research").status_code == 200
    with session_scope() as db:
        state = db.get(JobApplication, app_id).state
    assert state["rounds"] == {"coding": {"rung": 3}} and state["edited_in_app"]


def test_a_subject_whose_drafting_was_cut_short_can_be_tried_again(client, monkeypatch):
    """The app was quit while Claude drafted it: nothing is drafting it now, so its page must not wait for ever."""
    settings = get_settings()
    folder = builder.drafts_dir(settings.data_dir) / "astronomy"
    folder.mkdir(parents=True)
    builder._set_status(folder, slug="astronomy", state="writing", request={"what": "Astronomy", "depth": "light"}, error="", problems=[])
    shown = client.get("/api/subjects/drafts/astronomy").json()
    assert shown["state"] == "failed" and "closed" in shown["error"]
    assert client.get("/api/subjects").json()["drafts"][0]["state"] == "failed"


def test_nothing_of_the_projects_you_have_is_lost_when_ideas_fail(client, monkeypatch):
    from swe_tutor.llm.client import LLMError

    with session_scope() as db:
        db.add(Project(title="An old idea", pitch="", status="proposed"))

    def structured(*_a, **_kw):
        raise LLMError("Claude is busy.")

    monkeypatch.setattr(projects.llm, "structured", structured)
    client.post("/api/projects/propose")
    assert [p["title"] for p in client.get("/api/projects").json()] == ["An old idea"]
