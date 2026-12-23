"""Long jobs you can leave running (engine/jobs.py): one of each at a time, what became of them kept until you've seen it,
and one the app was closed on says so."""

import json
import threading

import pytest
from fastapi.testclient import TestClient

from swe_tutor import scope
from swe_tutor.config import get_settings
from swe_tutor.engine import jobs
from swe_tutor.llm.client import BudgetExceeded, LLMError, NoAPIKey, NoCredits, RateLimited, Refused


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


def finish():
    """Wait for the jobs running now."""
    for t in threading.enumerate():
        if t.name.startswith("job-"):
            t.join(5)
            assert not t.is_alive()


@pytest.fixture
def threads(monkeypatch):
    """Jobs in threads of their own, as in the app (tests run them inside the request)."""
    monkeypatch.setattr(jobs, "RUN_IN_THREAD", True)
    go = threading.Event()
    yield go
    go.set()
    finish()  # none outlives its test


def fails(error):
    def work(*_args):
        raise error

    return work


def test_a_job_runs_while_you_do_something_else(threads):
    begun = jobs.start("project_ideas", lambda: threads.wait(5) and {"projects": 3})
    assert begun["state"] == "running" and begun["finished"] is None
    assert [j["state"] for j in jobs.listing()] == ["running"]
    threads.set()
    finish()
    [job] = jobs.listing()
    assert job["id"] == begun["id"] and job["state"] == "done" and job["result"] == {"projects": 3} and not job["seen"]
    assert job["finished"] >= job["started"]


def test_pressing_again_joins_the_one_running(threads):
    paid = []

    def work():
        paid.append(1)
        threads.wait(5)

    first = jobs.start("milestone_review", work, about=4)
    assert jobs.start("milestone_review", work, about=4)["id"] == first["id"]
    assert jobs.start("milestone_review", work, about=5)["id"] != first["id"]  # another milestone's is its own
    threads.set()
    finish()
    assert len(paid) == 2
    assert jobs.start("milestone_review", work, about=4)["id"] != first["id"]  # it had finished: this is a new one


def test_one_cut_short_by_quitting_says_so_and_can_be_started_again(threads):
    jobs.start("curriculum_research", lambda: threads.wait(5))
    [left] = (get_settings().data_dir / "jobs").glob("*.json")
    text = left.read_text(encoding="utf-8")
    threads.set()
    finish()
    left.write_text(text, encoding="utf-8")  # what a killed app leaves: "running", with nothing running it
    [job] = jobs.listing()
    assert job["state"] == "stopped" and "closed" in job["error"] and not job["seen"]
    jobs.start("curriculum_research", lambda: {"found": 1})
    finish()
    [job] = jobs.listing()
    assert job["state"] == "done" and job["error"] == ""


@pytest.mark.parametrize("error", [NoAPIKey("No key."), NoCredits("No credit."), BudgetExceeded("Spent."), Refused("No."),
                                   RateLimited("Busy."), LLMError("Folder not found."), ValueError("Not that.")],
                         ids=lambda e: type(e).__name__)
def test_a_failure_says_what_its_request_would_have(client, monkeypatch, error):
    """The page shows it the same way: the words, and the code that offers Settings or billing."""
    from swe_tutor.api import content

    monkeypatch.setattr(content, "load_graph", fails(error))
    reply = client.get("/api/graph").json()
    job = jobs.start("project_ideas", fails(error))
    assert job["state"] == "failed" and (job["error"], job["code"]) == (reply["detail"], reply["code"])


def test_a_crash_keeps_its_insides_to_the_log(caplog):
    job = jobs.start("project_ideas", fails(KeyError("prereqs")))
    assert job["state"] == "failed" and "prereqs" not in job["error"] and "prereqs" in caplog.text


def test_a_job_works_in_the_subject_it_was_started_in(threads):
    for subject in ("psychology", "swe"):  # the same kind of job in each: two of them
        with scope.use(subject):
            jobs.start("curriculum_research", lambda: {"in": scope.requested()})
    finish()
    assert {j["about"]: (j["subject"], j["result"]) for j in jobs.listing()} == {
        "psychology": ("psychology", {"in": "psychology"}), "swe": ("swe", {"in": "swe"})}


def test_what_the_last_one_found_stays_until_the_next_finds_something(threads):
    jobs.start("curriculum_research", lambda: {"found": 1})
    finish()
    assert jobs.start("curriculum_research", lambda: threads.wait(5) and {"found": 2})["result"] == {"found": 1}
    threads.set()
    finish()
    assert jobs.listing()[0]["result"] == {"found": 2}
    jobs.start("curriculum_research", fails(LLMError("Claude is busy.")))
    finish()
    [job] = jobs.listing()
    assert job["state"] == "failed" and job["result"] == {"found": 2}


def test_seen_and_used(client, threads):
    running = jobs.start("lesson_build", lambda: threads.wait(5), about=1)
    assert not client.post(f"/api/jobs/{running['id']}/seen").json()[0]["seen"]  # nothing to have seen yet
    threads.set()
    finish()
    assert client.post(f"/api/jobs/{running['id']}/seen").json()[0]["seen"]
    assert client.post("/api/jobs/no-such-job/seen").status_code == 200  # an older page's: nothing to do
    jobs.forget("lesson_build", 1)
    assert client.get("/api/jobs").json() == []


def test_using_what_was_found_while_looking_again_leaves_the_search_running(threads):
    jobs.start("curriculum_research", lambda: {"found": 1})
    finish()
    again = jobs.start("curriculum_research", lambda: threads.wait(5) and {"found": 2})
    jobs.forget("curriculum_research")
    [job] = jobs.listing()
    assert job["id"] == again["id"] and job["state"] == "running" and job["result"] is None


def test_starting_the_app_clears_what_youve_seen_but_not_what_is_kept_nowhere_else():
    for kind, keep in (("lesson_build", False), ("curriculum_research", True), ("project_ideas", False)):
        job = jobs.start(kind, dict, keep=keep)
        if kind != "project_ideas":
            jobs.see(job["id"])
    jobs.tidy()
    assert {j["kind"] for j in jobs.listing()} == {"curriculum_research", "project_ideas"}


def test_a_file_that_cant_be_read_is_left_out():
    jobs.start("project_ideas", dict)
    folder = get_settings().data_dir / "jobs"
    (folder / "half.json").write_text("{", encoding="utf-8")
    (folder / "other.json").write_text(json.dumps({"kind": "x"}), encoding="utf-8")
    assert [j["kind"] for j in jobs.listing()] == ["project_ideas"]


def test_where_its_kept_cant_be_chosen_from_outside():
    """What a job is about ends up in its file's name, and a request can say anything."""
    with scope.use("../../elsewhere"):
        jobs.start("curriculum_research", dict)
    assert [p.parent.name for p in get_settings().data_dir.rglob("*.json")] == ["jobs"]


def test_the_list_reads_no_database(client):
    """The header asks for it every second while one runs, and the shared database meters what's read."""
    jobs.start("project_ideas", dict)
    assert client.get("/api/jobs").headers["X-DB-Queries"] == "0"
