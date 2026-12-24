"""HTTP-level smoke tests with a temporary data dir and vault, and a fake Claude."""

import json
import os

import pytest
from fastapi.testclient import TestClient

from swe_tutor.config import get_settings


@pytest.fixture
def client(tmp_path, monkeypatch, request, no_concepts):
    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TUTOR_VAULT_DIR", str(tmp_path / "SWE Brain"))
    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")  # tests drain the preparation queue by hand
    get_settings.cache_clear()
    request.getfixturevalue("fake_llm")
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


@pytest.fixture
def fake_llm(monkeypatch):
    from swe_tutor.db.models import Item
    from swe_tutor.engine import session as sess
    from swe_tutor.llm import generate
    from swe_tutor.llm.schemas import LessonContent, LessonPart, NoteCheck, WorkedExample

    def fake_generate(db, graph, edges, topic_id, level, kinds, n=3, purpose="generate_items", **_kw):
        rows = [Item(topic_id=topic_id, level=level, kind="mcq", prompt=f"Q{i}", model="fake",
                     data={"choices": ["a", "b"], "answer_index": 0, "explanation": "e", "reference_answer": "a"})
                for i in range(n)]
        db.add_all(rows)
        db.flush()
        return rows

    def fake_structured(purpose, system, prompt, output, **kw):
        if output is NoteCheck:
            return NoteCheck(ok=True, comment="")
        return LessonContent(title="t", hook="h", parts=[LessonPart(
            skill="s", explanation_md="e", worked_example=WorkedExample(problem="p", steps=[], final_answer="a"),
            questions=[])], key_takeaways=[], common_mistakes=[])


    def fake_resource_items(db, graph, resource, n=4):
        rows = [Item(topic_id=resource.topic_id, level=1, kind="mcq", prompt=f"About {resource.title} {i}", model="fake",
                     resource_id=resource.id,
                     data={"choices": ["right", "wrong"], "answer_index": 0, "explanation": "e", "reference_answer": "a"})
                for i in range(n)]
        db.add_all(rows)
        db.flush()
        return rows

    monkeypatch.setattr(generate, "generate_items", fake_generate)
    monkeypatch.setattr(generate.llm, "structured", fake_structured)
    monkeypatch.setattr(sess.llm, "structured", fake_structured)
    monkeypatch.setattr(generate, "resource_items", fake_resource_items)


def test_status_and_today(client):
    s = client.get("/api/status").json()
    assert s["api_key"] is False and s["vault_exists"] is True
    t = client.get("/api/today").json()
    assert t["topics_total"] >= 180 and t["due_reviews"] == 0
    assert t["frontier"], "a new learner should have root topics on the frontier"
    assert t["pace"] == {"new_topics": 0, "levels": 0, "new_recently": False} and t["resting"] == []


def test_graph_and_topic(client):
    g = client.get("/api/graph").json()
    states = {t["id"]: t["state"] for t in g["topics"]}
    assert states["py-running-code"] == "frontier"
    assert states["py-functions"] == "locked"
    d = client.get("/api/topics/db-indexes").json()
    assert d["target"] == 4 and "2M" in d["levels"][3]["description"]
    assert d["obsidian_uri"].startswith("obsidian://open?vault=SWE%20Brain")


def test_topic_pages_walk_a_track_in_the_maps_order(client):
    topics = [t for t in client.get("/api/graph").json()["topics"] if t["track_id"] == "databases"]
    order = [t["id"] for t in sorted(topics, key=lambda t: t["order"])]
    walked, at, before = [], order[0], None
    while at:
        page = client.get(f"/api/topics/{at}").json()["in_track"]
        walked.append(at)
        assert (page["nth"], page["of"]) == (len(walked), len(order))
        assert (page["previous"] or {}).get("id") == before
        before, at = at, (page["next"] or {}).get("id")
    assert walked == order


def test_the_graph_opens_on_the_topics_today_lists(client):
    """/api/frontier is what the Map's graph opens on: Today's own list in its order (a goal moves up both),
    then the rest of what's ready."""
    def ready():
        return client.get("/api/frontier").json()["topics"]

    before = ready()
    goal = before[-1]
    client.put(f"/api/topics/{goal}/goal", json={"on": True})
    listed = [f["topic_id"] for f in client.get("/api/today").json()["frontier"]]
    after = ready()
    assert after.index(goal) < before.index(goal)
    assert listed and after[: len(listed)] == listed
    states = {t["id"]: t["state"] for t in client.get("/api/graph").json()["topics"]}
    assert {states[t] for t in after} == {"frontier"} and len(set(after)) == len(after)


def test_daily_session_flow(client):
    sid = client.post("/api/sessions/daily", json={"new_topics": 1}).json()["session_id"]
    step = client.get(f"/api/sessions/{sid}/current").json()
    assert step["type"] == "item" and step["context"] == "pretest" and "answer_index" not in step["item"]
    held_back = client.post(f"/api/sessions/{sid}/answer",
                            json={"response": {"choice": 1}, "confidence": 1, "duration_ms": 9000}).json()
    assert held_back["feedback"] == {"verdict": "pretest"}  # the lesson answers it
    assert client.post(f"/api/sessions/{sid}/next").json()["type"] == "lesson"
    step = client.post(f"/api/sessions/{sid}/next").json()
    assert step["type"] == "item" and step["step"]["pretest"]  # the same question, after the lesson
    result = client.post(f"/api/sessions/{sid}/answer",
                         json={"response": {"choice": 0}, "confidence": 3, "duration_ms": 9000}).json()
    assert result["score"] == 1.0
    summary = client.post(f"/api/sessions/{sid}/end").json()["summary"]
    assert summary["questions"] == 1 and summary["correct"] == 1  # the pretest isn't counted as a miss
    assert summary["learned"] == [] and summary["confirmed"] == []
    stats = client.get("/api/stats").json()
    assert stats["streak"] == 1
    assert any(c["count"] for c in stats["calibration"])


def test_the_session_page_reports_its_active_time(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import StudySession

    sid = client.post("/api/sessions/daily", json={"new_topics": 1}).json()["session_id"]
    assert client.post(f"/api/sessions/{sid}/active", json={"seconds": 60}).status_code == 200
    client.post(f"/api/sessions/{sid}/active", json={"seconds": 45})
    # A report covers a minute or so: a clock that jumped can't add an evening, nor take time away.
    client.post(f"/api/sessions/{sid}/active", json={"seconds": 99_999})
    client.post(f"/api/sessions/{sid}/active", json={"seconds": -30})
    with session_scope() as db:
        assert db.get(StudySession, sid).active_seconds == 60 + 45 + 300
    assert client.post("/api/sessions/999999/active", json={"seconds": 5}).status_code == 404


def test_diagnostic_from_scratch_marks_onboarded(client):
    r = client.post("/api/sessions/diagnostic", json={"track_id": "python", "from_scratch": True}).json()
    assert r["ended"] is True
    assert client.get("/api/status").json()["onboarded"] is True


def test_settings_roundtrip_and_validation(client):
    s = client.get("/api/settings").json()["settings"]
    s["models"]["tutor"] = "claude-opus-5-5"
    r = client.put("/api/settings", json={"settings": {"models": s["models"], "monthly_budget_usd": 60}})
    assert r.status_code == 200 and r.json()["settings"]["monthly_budget_usd"] == 60
    bad = client.put("/api/settings", json={"settings": {"models": {"tutor": "gpt-5"}}})
    assert bad.status_code == 400


def test_code_run(client):
    r = client.post("/api/code/run", json={"code": "print(6 * 7)"}).json()
    assert r["stdout"].strip() == "42"


def test_shell_try_it_runs_in_the_starting_folder(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item
    from swe_tutor.runner import shell_runner

    if not shell_runner.available():
        pytest.skip("needs bash")
    with session_scope() as db:
        item = Item(topic_id="tool-shell", level=2, kind="shell", prompt="Count the files", difficulty=1,
                    data={"starter_code": "touch a b c", "tests": "true"})
        db.add(item)
        db.flush()
        item_id = item.id
    r = client.post("/api/shell/run", json={"item_id": item_id, "commands": "ls | wc -l"}).json()
    assert r["stdout"].strip() == "3" and r["returncode"] == 0
    assert client.post("/api/shell/run", json={"item_id": 999999, "commands": "ls"}).status_code == 404


def test_relearn_and_project_path(client):
    sid = client.post("/api/sessions/relearn", json={"topic_id": "py-loops"}).json()["session_id"]
    assert sid
    path = client.get("/api/projects/path").json()
    assert path[0]["state"] == "available"
    started = client.post(f"/api/projects/path/{path[0]['key']}/start").json()
    assert started["status"] == "active"
    assert client.get("/api/today").json()["project"]["milestones_total"] == len(started["milestones"])
    locked = client.post(f"/api/projects/path/{path[1]['key']}/start")
    assert locked.status_code == 400


def test_leetcode_list(client):
    data = client.get("/api/leetcode").json()
    assert len(data["problems"]) == 150
    assert data["recommended"] == []  # nothing unlocked for a new learner
    # Every set is locked, each with what opens it: its topic last, after the topics it builds on.
    assert len(data["locked"]) == len({p["pattern"] for p in data["problems"]})
    trees = data["locked"]["Trees"]
    assert trees["topic_id"] == "dsa-trees" and trees["steps"][-1]["id"] == "dsa-trees"
    assert {"dsa-linked-lists", "py-recursion"} <= {s["id"] for s in trees["steps"]}


def test_leetcode_submissions_listed(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import LeetCodeSubmission

    assert client.get("/api/leetcode/two-sum/submissions").json() == {"submissions": []}
    with session_scope() as db:
        db.add(LeetCodeSubmission(slug="two-sum", code="x = 1", minutes=9, review={"score": 0.7, "feedback": "ok"}))
    [kept] = client.get("/api/leetcode/two-sum/submissions").json()["submissions"]
    assert kept["code"] == "x = 1" and kept["minutes"] == 9 and kept["review"]["feedback"] == "ok"
    assert client.get("/api/leetcode/no-such-problem/submissions").status_code == 404


def test_llm_features_without_key_explain_themselves(client):
    r = client.post("/api/topics/py-loops/resources/find")
    assert r.status_code == 400 and r.json()["code"] == "no_api_key"


def test_starting_a_session_prepares_all_of_it(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item, Lesson
    from swe_tutor.engine.prepare import preparer

    sid = client.post("/api/sessions/focus", json={"topic_id": "py-running-code"}).json()["session_id"]
    status = client.get(f"/api/prepare/status?session_id={sid}").json()
    assert status["queued"] >= 2 and status["ready_steps"] == 0 and status["total_steps"] == 5
    preparer.drain()
    # The lesson and enough questions for every practice step (plus a spare) are now written.
    with session_scope() as db:
        assert db.query(Lesson).filter_by(topic_id="py-running-code").count() == 1
        assert db.query(Item).filter_by(topic_id="py-running-code").count() >= 4
    status = client.get(f"/api/prepare/status?session_id={sid}").json()
    assert status["ready_steps"] == status["total_steps"] == 5 and status["next_ready"] and not status["preparing"]
    assert client.get(f"/api/sessions/{sid}/current").json()["context"] == "pretest"


def test_a_studied_lesson_can_be_reopened(client):
    assert client.get("/api/lessons/py-running-code/1").status_code == 404  # never written on demand
    sid = client.post("/api/sessions/focus", json={"topic_id": "py-running-code"}).json()["session_id"]
    client.get(f"/api/sessions/{sid}/current")  # the question before the lesson
    client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 1}, "confidence": 1})
    assert client.post(f"/api/sessions/{sid}/next").json()["type"] == "lesson"
    client.post(f"/api/sessions/{sid}/next")  # that question again
    client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 0}, "confidence": 3})
    step = client.post(f"/api/sessions/{sid}/next").json()
    assert step["type"] == "item" and step["context"] == "practice" and step["has_lesson"]
    reopened = client.get("/api/lessons/py-running-code/1").json()
    assert reopened["lesson"]["title"]


def test_an_earlier_step_can_be_looked_back_at(client):
    sid = client.post("/api/sessions/focus", json={"topic_id": "py-running-code"}).json()["session_id"]
    client.get(f"/api/sessions/{sid}/current")
    client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 1}, "confidence": 1})
    assert client.get(f"/api/sessions/{sid}/past/0").status_code == 404  # still on screen
    lesson = client.post(f"/api/sessions/{sid}/next").json()
    assert lesson["progress"]["past"] == 1
    back = client.get(f"/api/sessions/{sid}/past/0")
    assert back.json()["type"] == "item" and back.json()["result"]["feedback"] == {"verdict": "pretest"}
    assert int(back.headers["X-DB-Queries"]) <= 12
    assert client.get(f"/api/sessions/{sid}/current").json()["type"] == "lesson"  # still where you were


def test_a_silly_mistake_is_erased_over_http(client):
    sid = client.post("/api/sessions/focus", json={"topic_id": "py-running-code"}).json()["session_id"]
    client.get(f"/api/sessions/{sid}/current")  # the question before the lesson
    client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 1}, "confidence": 1})
    client.post(f"/api/sessions/{sid}/next")  # the lesson
    client.post(f"/api/sessions/{sid}/next")  # that question again, now a check
    missed = client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 1}, "confidence": 3}).json()
    erased = client.post(f"/api/attempts/{missed['attempt_id']}/slip")
    assert erased.status_code == 200 and erased.json() == {"slips": 1}
    assert client.post(f"/api/sessions/{sid}/next").json()["type"] in ("item", "complete")  # moves on
    assert client.post(f"/api/attempts/{missed['attempt_id']}/slip").status_code == 400  # once only
    topic = client.get("/api/topics/py-running-code").json()
    assert topic["slips"] == 1 and missed["attempt_id"] not in [a["id"] for a in topic["attempts"]]


def test_status_names_the_build_being_served(client):
    dist = get_settings().frontend_dist
    assert client.get("/api/status").json()["build"] is None  # none built
    dist.mkdir()
    page = '<link rel="icon" href="/favicon.svg"><script type="module" crossorigin src="/assets/index-{0}.js"></script>' \
           '<link rel="stylesheet" crossorigin href="/assets/index-{0}.css">'
    for built in ("a", "b"):  # the names as a window finds them in its own page (frontend/src/build.ts)
        (dist / "index.html").write_text(page.format(built))
        assert client.get("/api/status").json()["build"] == f"/assets/index-{built}.js /assets/index-{built}.css"


def test_a_file_that_is_missing_is_not_kept_as_missing(client):
    # vercel.json has a phone keep everything under /assets for a year, and a later deploy may bring the file back.
    from swe_tutor.api.app import create_app

    dist = get_settings().frontend_dist
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<title>Personal Tutor</title>", encoding="utf-8", newline="\n")
    (dist / "assets/here.js").write_text("1", encoding="utf-8", newline="\n")
    with TestClient(create_app()) as c:
        assert c.get("/assets/here.js").status_code == 200 and "Cache-Control" not in c.get("/assets/here.js").headers
        gone = c.get("/assets/gone.js")
        assert gone.status_code == 404 and gone.headers["Cache-Control"] == "no-store"


def test_a_browser_is_told_when_a_file_has_changed(client):
    # On the phone's deployment every file has one date, and a new build's page is often the size of the last one's:
    # only its scripts' names change. A browser asks if its copy is current by the ETag and the date it came with.
    from swe_tutor.api.app import create_app

    dist = get_settings().frontend_dist
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("", encoding="utf-8", newline="\n")
    with TestClient(create_app()) as c:

        def sent(name, build):
            (dist / name).write_text(f'<a href="/assets/index-{build}.js">', encoding="utf-8", newline="\n")
            os.utime(dist / name, (1_540_000_000, 1_540_000_000))
            r = c.get("/" if name == "index.html" else f"/{name}")
            assert f"index-{build}.js" in r.text
            return r.headers

        for name, kind in (("index.html", "text/html; charset=utf-8"), ("favicon.svg", "image/svg+xml"),
                           ("manifest.webmanifest", "application/manifest+json")):
            first, same, changed = sent(name, "a"), sent(name, "a"), sent(name, "b")
            assert first["ETag"] == same["ETag"] != changed["ETag"], name
            assert "Last-Modified" not in changed, name  # by itself, it would say nothing had changed
            assert changed["Content-Type"] == kind
        assert c.get("/map").headers["Cache-Control"] == "no-cache"  # the page, whatever its address: always asked about


def test_today_warms_up_the_start_of_the_planned_session(client):
    from swe_tutor.engine.prepare import WARM_STEPS, preparer

    assert client.get("/api/prepare/status").json()["ready_steps"] == 0
    assert client.get("/api/today").json()["open_session"] is None
    assert preparer.drain() == 0  # its data is fetched when you only point at a link to it: nothing is written, or paid for
    assert client.post("/api/prepare", json={}).status_code == 200  # the page is open
    assert preparer.drain() >= 2
    status = client.get("/api/prepare/status").json()
    # The first steps are written now, so Start is instant; the rest once you start (full price) or
    # by tonight's batch (half price) if you don't.
    assert status["kind"] == "planned" and WARM_STEPS <= status["ready_steps"] < status["total_steps"]


def test_finishing_a_resource_means_questions_on_it_now_and_in_a_week(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item, Resource
    from swe_tutor.db.settings_store import get_setting
    from swe_tutor.engine.prepare import preparer

    with session_scope() as db:
        r = Resource(topic_id="py-loops", url="https://example.com", title="Loops explained", kind="video")
        db.add(r)
        db.flush()
        rid = r.id
    assert client.patch(f"/api/resources/{rid}", json={"status": "done"}).json()["status"] == "done"
    preparer.drain()  # the questions are written as soon as it's marked done
    with session_scope() as db:
        assert db.query(Item).filter_by(resource_id=rid).count() == 4
    sid = client.post("/api/sessions/daily", json={"new_topics": 0}).json()["session_id"]
    for _ in range(2):
        step = client.get(f"/api/sessions/{sid}/current").json()
        assert step["context"] == "recall" and step["source"]["title"] == "Loops explained"
        assert step["item"]["prompt"].startswith("About Loops explained")
        client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 0}, "confidence": 3})
        client.post(f"/api/sessions/{sid}/next")
    with session_scope() as db:
        [follow_up] = get_setting(db, "recall_queue")
    assert follow_up["resource_id"] == rid and follow_up["round"] == 2


def test_a_resource_status_change_survives_a_vault_it_cannot_write(client, monkeypatch):
    from pathlib import Path

    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Resource

    with session_scope() as db:
        r = Resource(topic_id="py-loops", url="https://example.com/a", title="A", kind="article")
        db.add(r)
        db.flush()
        rid = r.id

    def blocked(*args, **kwargs):
        raise PermissionError(1, "Operation not permitted")

    monkeypatch.setattr(Path, "write_text", blocked)
    r = client.patch(f"/api/resources/{rid}", json={"status": "done"})
    assert r.status_code == 200 and r.json()["status"] == "done"
    from swe_tutor.vault.writer import error_message

    # The setting to change for this OS (macOS: Privacy & Security; Windows: Controlled folder access).
    expected = error_message(PermissionError(1, "Operation not permitted"))
    assert client.get("/api/status").json()["vault_error"] == expected


def test_quit_needs_a_json_confirmation(client, monkeypatch):
    from swe_tutor.api import meta

    stopped = []
    monkeypatch.setattr(meta, "_stop_server", lambda: stopped.append(True))
    # A cross-site form or text/plain POST (no CORS preflight) is rejected, and so is a body with
    # no Content-Type at all (another site can send one), which FastAPI would otherwise read as JSON.
    assert client.post("/api/shutdown", content="confirm=true",
                       headers={"Content-Type": "text/plain"}).status_code == 415
    assert client.post("/api/shutdown", content=b'{"confirm": true}').status_code == 415
    assert client.post("/api/shutdown", json={"confirm": False}).json() == {"stopping": False}
    assert stopped == []
    assert client.post("/api/shutdown", json={"confirm": True}).json() == {"stopping": True}
    assert stopped == [True]


def test_pasting_the_api_key_saves_it_to_env(client, monkeypatch):
    from swe_tutor import config
    from swe_tutor.llm import client as llm_client

    checked = []
    monkeypatch.setattr(llm_client, "check_key", lambda key: checked.append(key) or True)
    config.ENV_FILE.write_text("TUTOR_PORT=8800\nANTHROPIC_API_KEY=sk-ant-old\n")
    assert client.get("/api/status").json()["api_key"] is False
    r = client.post("/api/settings/api-key", json={"key": '  ANTHROPIC_API_KEY="sk-ant-api03-Abc_12-x"\n'})
    assert r.status_code == 200 and r.json() == {"api_key": True, "checked": True}
    assert checked == ["sk-ant-api03-Abc_12-x"]
    # The old key is replaced, other lines kept, and only you can read the file.
    assert config.ENV_FILE.read_text() == "TUTOR_PORT=8800\nANTHROPIC_API_KEY=sk-ant-api03-Abc_12-x\n"
    if os.name == "posix":  # Windows has no mode bits: your user folder's access rules keep it yours
        assert config.ENV_FILE.stat().st_mode & 0o077 == 0
    assert client.get("/api/status").json()["api_key"] is True


def test_a_bad_api_key_is_not_saved(client, monkeypatch):
    from swe_tutor import config
    from swe_tutor.llm import client as llm_client

    def rejected(key):
        raise llm_client.NoAPIKey("Anthropic didn't accept that key.")

    monkeypatch.setattr(llm_client, "check_key", rejected)
    r = client.post("/api/settings/api-key", json={"key": "sk-ant-revoked"})
    assert r.status_code == 400 and r.json()["code"] == "no_api_key"
    r = client.post("/api/settings/api-key", json={"key": "my password"})
    assert r.status_code == 400 and "sk-ant-" in r.json()["detail"]
    assert client.post("/api/settings/api-key", content=b'{"key": "sk-ant-x"}').status_code == 415
    assert not config.ENV_FILE.exists()
    assert client.get("/api/status").json()["api_key"] is False


def test_unknown_api_calls_explain_themselves(client):
    r = client.post("/api/no-such-thing", json={})
    assert r.status_code == 404 and "start it again" in r.json()["detail"]
    assert client.get("/api/status").status_code == 200


def test_undoing_done_cancels_the_questions_on_it(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Resource
    from swe_tutor.db.settings_store import get_setting

    with session_scope() as db:
        r = Resource(topic_id="py-loops", url="https://example.com/b", title="B", kind="video")
        db.add(r)
        db.flush()
        rid = r.id
    client.patch(f"/api/resources/{rid}", json={"status": "done"})
    undone = client.patch(f"/api/resources/{rid}", json={"status": "todo"}).json()
    assert undone["status"] == "todo"
    with session_scope() as db:
        assert get_setting(db, "recall_queue") == []


def test_new_to_me_over_http(client, monkeypatch):
    from swe_tutor.engine import catchup
    from swe_tutor.llm import generate
    from swe_tutor.llm.schemas import CatchupTopic

    concepts = [{"name": "Comparisons", "what": "Checking if values match", "phrase": ""}]
    monkeypatch.setattr(generate, "breakdown", lambda db, graph, item: concepts)
    monkeypatch.setattr(catchup, "plan", lambda graph, item, unfamiliar: [CatchupTopic(
        concept="Comparisons", existing_topic_id="py-conditionals", level=1, new_track_id="", new_id="", new_name="",
        new_summary="", new_key_terms=[], new_prereq_ids=[])])
    sid = client.post("/api/sessions/focus", json={"topic_id": "py-loops"}).json()["session_id"]
    client.get(f"/api/sessions/{sid}/current")  # the question before the lesson
    client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 1}, "confidence": 1})
    client.post(f"/api/sessions/{sid}/next")  # the lesson
    item = client.post(f"/api/sessions/{sid}/next").json()["item"]
    r = client.post(f"/api/sessions/{sid}/answer", json={"unfamiliar": True}).json()
    assert r["feedback"]["verdict"] == "dont_know" and "explanation" not in r["feedback"]
    assert client.get(f"/api/items/{item['id']}/breakdown").json()["concepts"] == concepts
    plan = client.post(f"/api/sessions/{sid}/catchup",
                       json={"attempt_id": r["attempt_id"], "unknown": ["Comparisons"]}).json()
    assert [st["kind"] for st in plan["steps"]] == ["topic", "retry"] and plan["minutes"] > 0
    assert plan["steps"][0]["topic"] == "Conditionals" and plan["steps"][0]["practice"] == 2
    assert "explanation" in client.post(f"/api/attempts/{r['attempt_id']}/reveal").json()
    step = client.post(f"/api/sessions/{sid}/next").json()
    assert step["type"] == "lesson" and step["topic"]["id"] == "py-conditionals" and step["catchup"]["total"] == 4
    practice = client.post(f"/api/sessions/{sid}/next").json()
    assert practice["type"] == "item" and practice["catchup"]
    right = client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 0}, "confidence": 3}).json()
    assert right["tally"]["right"] == 1  # a catch-up's answers count in the session's running count
    assert client.get(f"/api/sessions/{sid}/current").json()["progress"]["tally"]["right"] == 1


def test_new_to_me_on_a_lesson_part_over_http(client, monkeypatch):
    from swe_tutor.engine import catchup
    from swe_tutor.llm import generate
    from swe_tutor.llm.schemas import CatchupTopic

    concepts = [{"name": "Comparisons", "what": "Checking if values match", "phrase": ""}]
    asked = []
    monkeypatch.setattr(generate, "lesson_breakdown", lambda db, graph, lesson, part: asked.append(part) or concepts)
    monkeypatch.setattr(catchup, "plan", lambda graph, source, unfamiliar: [CatchupTopic(
        concept="Comparisons", existing_topic_id="py-conditionals", level=1, new_track_id="", new_id="", new_name="",
        new_summary="", new_key_terms=[], new_prereq_ids=[])])
    sid = client.post("/api/sessions/focus", json={"topic_id": "py-loops"}).json()["session_id"]
    client.get(f"/api/sessions/{sid}/current")
    client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 1}, "confidence": 1})
    lesson = client.post(f"/api/sessions/{sid}/next").json()
    assert lesson["type"] == "lesson"
    lid = lesson["lesson_id"]
    assert client.get(f"/api/lesson-breakdown/{lid}?part=0").json()["concepts"] == concepts and asked == [0]
    assert client.get("/api/lesson-breakdown/99999").status_code == 404
    assert client.post(f"/api/sessions/{sid}/catchup", json={"unknown": ["Comparisons"]}).status_code == 400
    plan = client.post(f"/api/sessions/{sid}/catchup",
                       json={"lesson_id": lid, "part": 0, "unknown": ["Comparisons"]}).json()
    assert [st["kind"] for st in plan["steps"]] == ["topic", "revisit"] and plan["from"] == "lesson"
    step = client.post(f"/api/sessions/{sid}/next").json()
    assert step["topic"]["id"] == "py-conditionals" and step["catchup"]["from"] == "lesson"
    assert client.get("/api/catchups?status=active").json()[0]["gist"] == plan["gist"]


def test_keeping_a_tutor_answer_over_http(client, monkeypatch):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Lesson
    from swe_tutor.engine import clarifications
    from swe_tutor.llm import tutor
    from swe_tutor.llm.schemas import ClarificationDraft

    with session_scope() as db:
        lesson = Lesson(topic_id="tool-shell", level=1, style="worked", content={
            "title": "Redirection", "hook": "", "key_takeaways": [], "common_mistakes": [],
            "parts": [{"skill": "Appending", "explanation_md": "PART-TEXT about >>", "worked_example": {}}]})
        db.add(lesson)
        db.flush()
        lid = lesson.id
    sent = []

    def stream(purpose, system, messages, **kw):
        sent.append(messages[-1]["content"])
        yield "It creates the file."

    monkeypatch.setattr(tutor.llm, "stream", stream)
    events = client.post("/api/tutor/chat", json={"thread": "topic:tool-shell", "message": "missing file?",
                                                   "lesson_id": lid, "part": 0}).text
    assert "PART-TEXT about >>" in sent[0]  # the tutor sees the part being read
    done = json.loads(events.strip().split("\n\n")[-1][5:])
    assert done["done"] and isinstance(done["message_id"], int)
    history = client.get("/api/tutor/history?thread=topic:tool-shell").json()
    assert history[-1]["id"] == done["message_id"]

    monkeypatch.setattr(clarifications.llm, "structured",
                        lambda *a, **k: ClarificationDraft(question="What if the file is missing?", answer_md="It's created."))
    draft = client.post("/api/clarifications/draft", json={"message_id": done["message_id"], "lesson_id": lid,
                                                           "part": 0}).json()
    assert draft == {"question": "What if the file is missing?", "answer": "It's created."}
    assert client.get("/api/topics/tool-shell/clarifications?level=1").json() == []  # a draft isn't kept
    assert client.post("/api/clarifications", json={"topic_id": "tool-shell", "level": 1, "part": "Appending",
                                                    "question": " ", "answer": "x"}).status_code == 400
    kept = client.post("/api/clarifications", json={"topic_id": "tool-shell", "level": 1, "part": "Appending",
                                                    **draft}).json()
    assert kept["part"] == "Appending"
    edited = client.patch(f"/api/clarifications/{kept['id']}", json={"answer": "It's created, empty."}).json()
    assert edited["answer"] == "It's created, empty."
    assert [c["id"] for c in client.get("/api/topics/tool-shell/clarifications?level=1").json()] == [kept["id"]]
    client.patch(f"/api/clarifications/{kept['id']}", json={"archived": True})
    assert client.get("/api/topics/tool-shell/clarifications?level=1").json() == []
    assert client.patch("/api/clarifications/99999", json={"archived": True}).status_code == 404


def test_lesson_help_over_http(client, monkeypatch):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Lesson
    from swe_tutor.engine import lesson_help
    from swe_tutor.llm.schemas import HelpCard

    with session_scope() as db:
        lesson = Lesson(topic_id="tool-shell", level=1, style="worked", content={
            "title": "Redirection", "hook": "", "key_takeaways": [], "common_mistakes": [],
            "parts": [{"skill": "Appending", "explanation_md": "PART-TEXT about >>", "worked_example": {}}]})
        db.add(lesson)
        db.flush()
        lid = lesson.id
    asked = []

    def structured(purpose, system, prompt, output, **kw):
        asked.append(prompt)
        return HelpCard(fits=True, title=f"Card {len(asked)}", body_md="Another way to see it.", check=None)

    monkeypatch.setattr(lesson_help.llm, "structured", structured)
    first = client.post(f"/api/lessons/{lid}/help", json={"part": 0, "kind": "example", "focus": "the >> bit"}).json()
    assert first["kind"] == "example" and first["part"] == "Appending" and first["title"] == "Card 1"
    assert "PART-TEXT about >>" in asked[0] and "the >> bit" in asked[0]
    again = client.post(f"/api/lessons/{lid}/help", json={"part": 0, "kind": "example", "previous_id": first["id"],
                                                         "unclear": "still lost"}).json()
    assert again["round"] == 1 and "still lost" in asked[1]
    assert client.post(f"/api/lessons/{lid}/help", json={"part": 0, "kind": "dance"}).status_code == 400
    assert client.post("/api/lessons/99999/help", json={"part": 0, "kind": "example"}).status_code == 404
    assert client.post(f"/api/lessons/{lid}/help", json={"part": 0, "kind": "example",
                                                         "previous_id": 99999}).status_code == 404

    listed = client.get("/api/topics/tool-shell/help?level=1").json()
    assert [h["id"] for h in listed] == [first["id"], again["id"]]
    kept = client.patch(f"/api/lesson-help/{first['id']}", json={"kept": True}).json()
    assert kept["kept"] and kept["expires_at"] is None
    client.patch(f"/api/lesson-help/{again['id']}", json={"archived": True})
    assert [h["id"] for h in client.get("/api/topics/tool-shell/help?level=1").json()] == [first["id"]]
    assert client.patch("/api/lesson-help/99999", json={"kept": True}).status_code == 404
    assert listed[0]["check"] is None and listed[0]["checked"] is None
    assert client.post(f"/api/lesson-help/{first['id']}/check", json={"response": {"text": "x"}}).status_code == 400
    assert client.post("/api/lesson-help/99999/check", json={"response": {}}).status_code == 404

    from swe_tutor.llm.schemas import PartRewrite, WorkedExample

    monkeypatch.setattr(lesson_help.llm, "structured", lambda *a, **k: PartRewrite(
        explanation_md="NEW-TEXT", worked_example=WorkedExample(problem="p", steps=[], final_answer="")))
    monkeypatch.setattr(lesson_help, "_explain_code", lambda *a: None)
    rewritten = client.post(f"/api/lessons/{lid}/parts/0/rewrite").json()
    assert rewritten["explanation_md"] == "NEW-TEXT" and rewritten["skill"] == "Appending"
    assert client.get("/api/lessons/tool-shell/1").json()["lesson"]["parts"][0]["explanation_md"] == "NEW-TEXT"
    assert client.post("/api/lessons/99999/parts/0/rewrite").status_code == 404


def test_lesson_help_check_over_http(client, monkeypatch):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Item, Lesson
    from swe_tutor.engine import lesson_help
    from swe_tutor.llm.schemas import GeneratedItem, HelpCard

    with session_scope() as db:
        lesson = Lesson(topic_id="tool-shell", level=1, style="worked", content={
            "title": "Redirection", "hook": "", "key_takeaways": [], "common_mistakes": [],
            "parts": [{"skill": "Appending", "explanation_md": ">> appends", "worked_example": {}}]})
        db.add(lesson)
        db.flush()
        lid = lesson.id
    check = GeneratedItem(kind="mcq", difficulty=1, prompt="How many lines after two `echo a >> f`?",
                          choices=["One", "Two", "None"], answer_index=1, expected_output="", parsons_lines=[],
                          starter_code="", tests="", reference_answer="", rubric=[], explanation="Each appends one.",
                          concepts=[])
    monkeypatch.setattr(lesson_help.llm, "structured",
                        lambda *a, **k: HelpCard(fits=True, title="Card", body_md="Body", check=check))
    made = client.post(f"/api/lessons/{lid}/help", json={"part": 0, "kind": "example"}).json()
    assert made["check"]["kind"] == "mcq" and "answer_index" not in made["check"]
    with session_scope() as db:
        key = db.get(Item, made["check"]["id"]).data["answer_index"]
    right = client.post(f"/api/lesson-help/{made['id']}/check", json={"response": {"choice": key}}).json()
    assert right["score"] == 1.0 and right["mastery"] is None and right["knocked_out"] == []
    [listed] = client.get("/api/topics/tool-shell/help?level=1").json()
    assert listed["checked"]["score"] == 1.0

    # A written answer disputed: re-marked, with no mastery to correct (it never counted).
    from swe_tutor.engine import mastery
    from swe_tutor.llm import grade

    short = check.model_copy(update={"kind": "short", "choices": [], "answer_index": -1, "rubric": ["two lines"],
                                     "reference_answer": "Two"})
    monkeypatch.setattr(lesson_help.llm, "structured",
                        lambda *a, **k: HelpCard(fits=True, title="Card", body_md="Body", check=short))
    monkeypatch.setattr(grade, "grade_with_claude", lambda *a, **k: grade.Outcome(0.0, "claude", {}))
    monkeypatch.setattr(grade, "regrade_disputed", lambda *a, **k: grade.Outcome(1.0, "claude", {}))
    written = client.post(f"/api/lessons/{lid}/help", json={"part": 0, "kind": "picture"}).json()
    missed = client.post(f"/api/lesson-help/{written['id']}/check", json={"response": {"text": "2"}}).json()
    with session_scope() as db:
        row = mastery.get_or_create(db, "tool-shell", 1)
        before = (row.alpha, row.beta)
    assert client.post(f"/api/attempts/{missed['attempt_id']}/dispute", json={"reason": "2 is two"}).json()["score"] == 1.0
    with session_scope() as db:
        row = mastery.get_or_create(db, "tool-shell", 1)
        assert (row.alpha, row.beta) == before



def test_notes_over_http(client):
    from swe_tutor.engine.prepare import preparer

    note = client.post("/api/notes", json={"topic_id": "tool-shell", "level": 2, "text": "`>` replaces the file"}).json()
    assert note["check"] is None and note["checking"]  # checked in the background
    preparer.drain()
    checked = client.get(f"/api/notes/{note['id']}").json()
    assert checked["check"] is not None and not checked["checking"]
    assert [n["id"] for n in client.get("/api/topics/tool-shell/notes?up_to=2").json()] == [note["id"]]
    assert client.get("/api/topics/tool-shell/notes?up_to=1").json() == []
    edited = client.patch(f"/api/notes/{note['id']}", json={"text": "`>` replaces; `>>` appends"}).json()
    assert edited["check"] is None and edited["text"].endswith("appends")  # checked again
    client.patch(f"/api/notes/{note['id']}", json={"archived": True})
    assert client.get("/api/topics/tool-shell/notes").json() == []
    assert client.post("/api/notes", json={"topic_id": "tool-shell", "level": 2, "text": "  "}).status_code == 400


def test_a_note_that_was_not_checked_can_be_checked_and_says_why_not(client, monkeypatch):
    from swe_tutor.engine.prepare import preparer
    from swe_tutor.llm.client import NoCredits, llm

    note = client.post("/api/notes", json={"topic_id": "tool-shell", "level": 2, "text": "`>` replaces the file"}).json()
    working = llm.structured

    def no_credits(*_a, **_kw):
        raise NoCredits("Your Anthropic account is out of credits.")

    monkeypatch.setattr(llm, "structured", no_credits)
    preparer.drain()
    waiting = client.get(f"/api/notes/{note['id']}").json()
    assert waiting["check"] is None and not waiting["checking"]  # not "checking" for ever
    refused = client.post(f"/api/notes/{note['id']}/check")
    assert refused.status_code == 402 and "out of credits" in refused.json()["detail"]
    monkeypatch.setattr(llm, "structured", working)
    assert client.post(f"/api/notes/{note['id']}/check").json()["check"] is not None
    assert client.post("/api/notes/99999/check").status_code == 404


def test_progress_over_http(client):
    p = client.get("/api/progress").json()
    assert {"hero", "growth", "accuracy_weekly", "daily_minutes", "best", "worst", "tracks", "milestones"} <= set(p)



READ_ENDPOINTS = ["/api/status", "/api/today", "/api/graph", "/api/frontier", "/api/brain", "/api/resources",
                  "/api/leetcode", "/api/projects",
                  "/api/projects/path", "/api/progression", "/api/settings", "/api/stats", "/api/progress",
                  "/api/prepare/status", "/api/catchups", "/api/catchups?status=pending",
                  "/api/tutor/history?thread=general"]


def test_every_page_loads_before_and_after_studying(client):
    """Every read endpoint behind a page answers, on a new install and after a session: a broken
    one leaves a page blank, and the UI can't be clicked through in tests."""
    def all_ok():
        for path in READ_ENDPOINTS:
            r = client.get(path)
            assert r.status_code == 200, (path, r.status_code, r.text[:300])
            r.json()
    all_ok()
    sid = client.post("/api/sessions/daily", json={"new_topics": 1}).json()["session_id"]
    client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 1}, "confidence": 1, "duration_ms": 9000})
    client.post(f"/api/sessions/{sid}/next")
    all_ok()
    assert client.get(f"/api/sessions/{sid}/current").status_code == 200
    summary = client.post(f"/api/sessions/{sid}/end").json()["summary"]
    assert {"questions", "correct", "minutes", "learned", "confirmed"} <= summary.keys()
    all_ok()


def test_every_topic_page_loads(client):
    topics = client.get("/api/graph").json()["topics"]
    assert len(topics) > 150
    for t in topics:
        r = client.get(f"/api/topics/{t['id']}")
        assert r.status_code == 200, (t["id"], r.text[:300])
        body = r.json()
        assert {"projects", "can_go_deeper", "levels", "unlocks"} <= body.keys()
        assert len(body["levels"]) == 5
    assert client.get("/api/topics/no-such-topic").status_code == 404


def test_missing_things_say_so(client):
    assert client.get("/api/sessions/999999/current").status_code == 404
    assert client.get("/api/topics/no-such-topic").json()["detail"]


def test_progression_shape(client):
    p = client.get("/api/progression").json()
    assert {"coding", "build", "path"} <= p.keys()
    assert p["build"]["gate"]["level"] == 3 and p["build"]["every"] > 0
    assert p["path"][0]["state"] == "available"  # the first project is open from the start


def test_labs_lists_each_lab_and_a_session_needs_a_topic_started(client):
    labs = client.get("/api/labs").json()["labs"]
    sql = next(lab for lab in labs if lab["id"] == "sql")
    assert [t["id"] for t in sql["topics"]] == ["db-sql-basics", "db-sql-joins"]
    assert sql["ready"] is False and sql["questions"] == 0
    r = client.post("/api/sessions/lab", json={"lab": "sql"})
    assert r.status_code == 400 and "Relational model and SQL basics" in r.text
    assert client.post("/api/sessions/lab", json={"lab": "nope"}).status_code == 404


def test_pulse_has_what_every_page_shows_and_starts_no_writing(client):
    """The menu, the brain's callouts and the palette read /pulse, which never queues the session's
    questions to be written ahead (that costs money, and only Today needs it)."""
    from swe_tutor.engine.prepare import preparer

    before = preparer.status()["queued"]
    p = client.get("/api/pulse").json()
    assert {"streak", "minutes_today", "minutes_this_week", "weekly_target_minutes", "onboarded", "open_session",
            "frontier"} <= p.keys()
    assert len(p["frontier"]) <= 1 and preparer.status()["queued"] == before
    client.post("/api/prepare", json={})
    assert preparer.status()["queued"] > before  # Today, once open, does start it


def test_goals_lists_yours_and_the_ones_applications_add(client):
    from datetime import UTC, datetime

    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import JobApplication

    assert client.get("/api/goals").json() == {"own": [], "automatic": []}
    client.put("/api/topics/py-functions/goal", json={"on": True})
    with session_scope() as db:
        a = JobApplication(company="Acme", role="Backend engineer", reviewed_at=datetime.now(UTC),
                           profile={"focus": [{"topic_id": "db-indexes"}]})
        db.add(a)
        db.flush()
        aid = a.id
    g = client.get("/api/goals").json()
    [own] = g["own"]
    assert own["id"] == "py-functions" and own["name"] == "Functions" and own["to_go"] > 0 and own["track"]
    [app] = g["automatic"]
    assert app["kind"] == "application" and app["name"] == "Acme: Backend engineer" and app["link"] == f"/interviews/{aid}"
    assert [t["id"] for t in app["topics"]] == ["db-indexes"]
    client.put("/api/topics/py-functions/goal", json={"on": False})
    assert client.get("/api/goals").json()["own"] == []


def test_a_hard_level_shows_why_on_its_topic_page_and_progress_and_can_be_unflagged(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.engine import mastery

    with session_scope() as db:
        row = mastery.get_or_create(db, "tool-shell", 3)
        row.alpha, row.beta, row.direct_attempts = 7.0, 4.0, 14
    level = client.get("/api/topics/tool-shell").json()["levels"][2]
    assert level["status"] == "hard" and level["hard_reason"] == "14 answers without learning it"
    assert [(h["topic_id"], h["level"]) for h in client.get("/api/progress").json()["hard"]] == [("tool-shell", 3)]
    assert client.put("/api/topics/tool-shell/levels/3/hard", json={"on": True}).status_code == 400
    assert client.put("/api/topics/tool-shell/levels/3/hard", json={"on": False}).json() == {"ok": True}
    assert client.get("/api/topics/tool-shell").json()["levels"][2]["status"] == "learning"
    assert client.get("/api/progress").json()["hard"] == []


def test_open_topics_can_be_parked_and_unparked(client):
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Attempt, Item

    with session_scope() as db:
        item = Item(topic_id="py-running-code", level=1, kind="short", prompt="q", model="fake", data={})
        db.add(item)
        db.flush()
        db.add(Attempt(item_id=item.id, context="practice", response={}, score=1.0, feedback={}))
    open_ = client.get("/api/open-topics").json()
    assert [t["topic_id"] for t in open_["open"]] == ["py-running-code"] and open_["parked"] == []
    assert open_["counted"] == 1  # not resting: it counts toward the limit
    assert client.put("/api/topics/py-running-code/park", json={"on": True}).status_code == 200
    open_ = client.get("/api/open-topics").json()
    assert open_["open"] == [] and [t["topic_id"] for t in open_["parked"]] == ["py-running-code"]
    client.put("/api/topics/py-running-code/park", json={"on": False})
    assert [t["topic_id"] for t in client.get("/api/open-topics").json()["open"]] == ["py-running-code"]


def test_shelving_takes_known_tracks_only(client):
    assert (
        client.put("/api/settings", json={"settings": {"shelved_tracks": ["frontend", "javascript"]}}).status_code
        == 200
    )
    assert client.put("/api/settings", json={"settings": {"shelved_tracks": ["no-such-track"]}}).status_code == 400


def test_open_in_obsidian_explains_an_unknown_vault_instead_of_opening(client, monkeypatch, tmp_path):
    import sys

    from swe_tutor import desktop
    from tests.test_desktop import _obsidian_knows as obsidian_knows

    opened = []
    monkeypatch.setattr(desktop, "open_uri", lambda uri, platform=sys.platform: opened.append(uri))
    obsidian_knows(monkeypatch, tmp_path, tmp_path / "SWE Brain (moved)")
    status = client.get("/api/status").json()
    assert "Open folder as vault" in status["vault_obsidian"]
    r = client.post("/api/vault/open", json={})
    assert r.status_code == 400 and "Open folder as vault" in r.json()["detail"] and opened == []

    obsidian_knows(monkeypatch, tmp_path, tmp_path / "SWE Brain")
    assert client.get("/api/status").json()["vault_obsidian"] is None
    assert client.post("/api/vault/open", json={}).status_code == 200 and len(opened) == 1


def test_a_custom_session_previews_starts_and_is_remembered(client):
    body = {"topics": [], "tracks": ["databases"], "minutes": 45, "style": "quick"}
    preview = client.post("/api/sessions/custom/preview", json=body).json()
    assert preview["title"] == "Databases and data modelling"
    assert preview["path"][0]["check"] and preview["path"][0]["prereq"] and preview["path"][0]["in_session"]
    assert preview["total_minutes"] > preview["session_minutes"] > 0
    started = client.post("/api/sessions/custom", json={**body, "save_as": "DB"})
    assert started.status_code == 200 and started.json()["goal"] >= 1
    step = client.get(f"/api/sessions/{started.json()['session_id']}/current").json()
    assert step["context"] == "testout" and step["progress"]["goal"]["total"] == started.json()["goal"]
    picks = client.get("/api/sessions/custom/picks").json()
    assert [p["name"] for p in picks["saved"]] == ["DB"] and picks["recent"][0]["tracks"] == ["databases"]
    assert client.delete("/api/sessions/custom/picks/DB").json() == {"ok": True}
    bad = client.post("/api/sessions/custom", json={"topics": ["iv-design-requirements"], "minutes": 30})
    assert bad.status_code == 400 and "interview drills" in bad.json()["detail"]


def _answers(sid: int) -> int:
    from swe_tutor.db.base import session_scope
    from swe_tutor.db.models import Attempt

    with session_scope() as db:
        return db.query(Attempt).filter_by(session_id=sid).count()


def test_an_answer_sent_again_is_marked_once(client):
    # "Try again" while marking resends the same answer: it gets the first mark back, not a second one.
    sid = client.post("/api/sessions/daily", json={"new_topics": 1}).json()["session_id"]
    client.get(f"/api/sessions/{sid}/current")
    body = {"response": {"choice": 1}, "confidence": 1, "duration_ms": 9000}
    first = client.post(f"/api/sessions/{sid}/answer", json=body).json()
    again = client.post(f"/api/sessions/{sid}/answer", json=body).json()
    assert again == first
    assert _answers(sid) == 1


def test_an_answer_resent_while_marking_waits_for_the_first(client, monkeypatch):
    import threading
    import time

    from swe_tutor.llm import grade

    real = grade.grade

    def slow(*args, **kwargs):
        time.sleep(0.3)  # Claude taking its time
        return real(*args, **kwargs)

    monkeypatch.setattr(grade, "grade", slow)
    sid = client.post("/api/sessions/daily", json={"new_topics": 1}).json()["session_id"]
    client.get(f"/api/sessions/{sid}/current")
    body = {"response": {"choice": 1}, "confidence": 1}
    replies: list[dict] = []
    sends = [threading.Thread(target=lambda: replies.append(client.post(f"/api/sessions/{sid}/answer", json=body).json()))
             for _ in range(2)]
    for t in sends:
        t.start()
        time.sleep(0.05)  # the second goes while the first is being marked
    for t in sends:
        t.join()
    assert len(replies) == 2 and replies[0] == replies[1]
    assert _answers(sid) == 1
