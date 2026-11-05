"""Interview prep: applications, profiles, the CV, exclusions and steering (engine/interview.py,
api/interviews.py)."""

import pytest
from fastapi.testclient import TestClient

from swe_tutor.config import get_settings
from swe_tutor.db.models import Attempt, Item, JobApplication, StudySession
from swe_tutor.engine import interview, mastery


@pytest.fixture
def client(tmp_path, monkeypatch, request):
    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


PROFILE = {
    "summary": "Two coding rounds and a system design round.",
    "level": "graduate",
    "rounds": [
        {"type": "coding", "count": 2, "minutes": 45, "format": {"can_run_code": True}},
        {"type": "System design", "minutes": 45},
        {"type": "behavioural", "minutes": 30},
    ],
    "focus": [{"topic_id": "dsa-arrays-hashing", "round": "coding", "why": "Most reported problems"},
              {"topic_id": "no-such-topic", "round": "coding"},
              {"topic_id": "ds-caching", "round": "design"}],
    "reported": [{"round": "coding", "title": "Two Sum", "leetcode_slug": "two-sum", "source_url": "https://x.test/a",
                  "topic_ids": ["dsa-arrays-hashing", "nope"]}],
}


def test_a_profile_keeps_only_what_fits(graph):
    fitted = interview.fit_profile(graph, PROFILE)
    assert [r["type"] for r in fitted.profile["rounds"]] == ["coding", "design"]  # behavioural left out
    assert [f["topic_id"] for f in fitted.profile["focus"]] == ["dsa-arrays-hashing", "ds-caching"]
    assert fitted.profile["reported"][0]["topic_ids"] == ["dsa-arrays-hashing"]
    assert fitted.profile["rounds"][1]["minutes"] == 45 and fitted.profile["rounds"][1]["format"]["can_run_code"] is False
    assert any("behavioural" in w for w in fitted.warnings) and any("no-such-topic" in w for w in fitted.warnings)


def test_applications_are_created_edited_and_archived(client):
    r = client.post("/api/interviews", json={"company": " Acme  AI ", "role": "Backend Engineer",
                                             "job_description": "Python, Postgres, queues."})
    assert r.status_code == 200, r.text
    app_id = r.json()["id"]
    assert r.json()["company"] == "Acme AI" and r.json()["source"] == "manual" and not r.json()["reviewed"]

    r = client.patch(f"/api/interviews/{app_id}", json={"profile": PROFILE, "reviewed": True})
    body = r.json()
    assert body["reviewed"] and body["edited_in_app"]
    assert [f["topic_id"] for f in body["focus"]] == ["dsa-arrays-hashing", "ds-caching"]
    assert body["focus"][0]["name"] and body["warnings"]

    listed = client.get("/api/interviews").json()
    assert [a["id"] for a in listed["applications"]] == [app_id] and listed["has_cv"] is False
    assert listed["exclusions"][0]["topic_ids"] == ["tool-shell", "tool-http-cli"]

    r = client.patch(f"/api/interviews/{app_id}", json={"status": "archived"})
    assert r.json()["status"] == "archived" and r.json()["archived_at"]
    assert client.patch(f"/api/interviews/{app_id}", json={"status": "gone"}).status_code == 422
    assert client.get("/api/interviews/999").status_code == 404
    assert client.post("/api/interviews", json={"company": " ", "role": "x"}).status_code == 422


def test_the_cv_is_kept_out_of_settings(client):
    assert client.get("/api/interviews/cv").json()["text"] == ""
    client.put("/api/interviews/cv", json={"text": "Built a notes API in FastAPI."})
    assert client.get("/api/interviews/cv").json()["text"] == "Built a notes API in FastAPI."
    assert client.get("/api/interviews").json()["has_cv"] is True
    assert "notes API" not in client.get("/api/settings").text  # the phone can read settings


def test_the_phone_never_reaches_interview_prep():
    from swe_tutor.capabilities import cloud_allows

    for method, path in [("GET", "/api/interviews"), ("POST", "/api/interviews"), ("GET", "/api/interviews/cv"),
                         ("PUT", "/api/interviews/cv"), ("GET", "/api/interviews/3"), ("PATCH", "/api/interviews/3"),
                         ("POST", "/api/interviews/import"), ("POST", "/api/interviews/3/drill")]:
        assert not cloud_allows(method, path), (method, path)


def test_exclusions_are_edited_with_topics_that_exist(client):
    r = client.put("/api/interviews/exclusions", json={"exclusions": [
        {"label": "Shell commands", "topic_ids": ["tool-shell", "nope"]},
        {"label": "shell commands", "topic_ids": []},  # a repeat
        {"label": "  ", "topic_ids": ["tool-git-basics"]},
    ]})
    assert r.json()["exclusions"] == [{"label": "Shell commands", "topic_ids": ["tool-shell"], "unless": ""}]
    assert client.get("/api/interviews").json()["exclusions"] == r.json()["exclusions"]


def _interview_item(db, app: JobApplication, topic_id="dsa-arrays-hashing", level=2, prompt="Interview Q") -> Item:
    item = Item(topic_id=topic_id, level=level, kind="mcq", prompt=prompt, model="t", application_id=app.id,
                data={"choices": ["a", "b"], "answer_index": 0})
    db.add(item)
    db.flush()
    return item


def test_interview_questions_stay_out_of_other_sessions(db, graph):
    from swe_tutor.llm import generate

    app = JobApplication(company="Acme", role="SWE", profile={}, state={}, debriefs=[])
    db.add(app)
    db.flush()
    mine = _interview_item(db, app)
    normal = Item(topic_id="dsa-arrays-hashing", level=2, kind="mcq", prompt="A bank question", model="t",
                  data={"choices": ["a", "b"], "answer_index": 0})
    db.add(normal)
    db.flush()
    unseen = generate.unseen_items(db, "dsa-arrays-hashing", 2, ["mcq"])
    assert [i.id for i in unseen] == [normal.id]
    edges = mastery.topic_edges(db)
    picked = generate.select_item(db, graph, edges, "dsa-arrays-hashing", 2, ["mcq"], exclude={normal.id},
                                  generate=False)
    assert picked is None  # never falls back to an interview question
    assert generate.load_bank(db, {("dsa-arrays-hashing", 2)})[("dsa-arrays-hashing", 2)][0] == [normal]
    assert "Interview Q" not in generate.item_request(db, graph, edges, "dsa-arrays-hashing", 2, ["mcq"], 2)
    assert mine.id not in {i.id for i in unseen}


def test_interview_answers_stay_off_the_topic_page(client):
    from swe_tutor.db.base import session_scope

    with session_scope() as db:
        app = JobApplication(company="Acme", role="SWE", profile={}, state={}, debriefs=[])
        s = StudySession(kind="interview", state={})
        db.add_all([app, s])
        db.flush()
        item = _interview_item(db, app, "py-loops", 1, prompt="About my CV project")
        db.add(Attempt(item_id=item.id, session_id=s.id, context="interview", score=1.0, response={},
                       feedback={"verdict": "correct"}))
    page = client.get("/api/topics/py-loops").json()
    assert "About my CV project" not in str(page)


def test_steering_pulls_focus_topics_and_holds_back_exclusions(db, graph):
    app = JobApplication(company="Acme", role="SWE", profile=interview.fit_profile(graph, PROFILE).profile,
                         state={}, debriefs=[])
    db.add(app)
    db.flush()
    edges = mastery.topic_edges(db)
    assert interview.steering(db, graph, edges).goals == []  # not reviewed yet: no steering

    from datetime import UTC, datetime

    app.reviewed_at = datetime.now(UTC)
    s = interview.steering(db, graph, edges)
    assert s.goals[:2] == ["dsa-arrays-hashing", "ds-caching"]
    assert "tool-git-basics" in s.held_back and "tool-shell" in s.held_back

    # An exclusion on the way to a focus topic isn't held back: tool-shell is under tool-pytest.
    app.profile = {**app.profile, "focus": app.profile["focus"] + [{"topic_id": "tool-pytest", "round": "coding"}]}
    assert "tool-shell" not in interview.steering(db, graph, edges).held_back

    # An application can ask for an excluded area after all.
    app.profile = {**app.profile, "exclusion_overrides": ["Tool trivia (git commands, editor and IDE features, CLI tools)"]}
    assert "tool-git-basics" not in interview.steering(db, graph, edges).held_back

    app.status = "archived"
    assert interview.steering(db, graph, edges).held_back == set()


def test_an_active_application_steers_the_daily_plan(db, graph):
    from datetime import UTC, datetime

    from swe_tutor.engine import session as study
    from swe_tutor.engine.frontier import compute_frontier

    held = {"tool-shell", "tool-http-cli", "tool-editor", "tool-git-basics", "tool-git-branching", "tool-github",
            "tool-linting"}
    edges = mastery.topic_edges(db)
    assert held & {f.topic_id for f in compute_frontier(graph, edges)}  # without one, they're on offer

    db.add(JobApplication(company="Acme", role="SWE", status="active", reviewed_at=datetime.now(UTC),
                          profile=interview.fit_profile(graph, PROFILE).profile, state={}, debriefs=[]))
    db.flush()
    steps = study.plan_daily(db, graph, new_topics=6, consume_recall=False)
    taught = {st["topic_id"] for st in steps if st["type"] in ("lesson", "practice", "pretest")}
    assert not taught & held
    from swe_tutor.engine.frontier import path_to

    toward = set(path_to(graph, edges, "dsa-arrays-hashing")) | set(path_to(graph, edges, "ds-caching"))
    assert taught & toward  # the way to the focus topics comes first
