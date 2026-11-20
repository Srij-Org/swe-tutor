"""Codebases: change tasks. Add a feature, fix a bug or refactor the real code: plan it out loud,
change the files, and the repo's own tests (plus the task's hidden checks) run on your change in a
sandbox (runner/repo_runner.py); marked against the rubric, capped when the tests fail."""

import sys
from pathlib import Path

import pytest
import yaml
from platforms import needs_bash
from repo_fixture import git
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.db.models import Item
from swe_tutor.engine import codebase, repo_import
from swe_tutor.runner import repo_runner

CURRICULUM = PROJECT_ROOT / "curriculum"
PY = Path(sys.executable).as_posix()  # in a bash command: Git Bash reads C:/... but not backslashes

CALC = """def add(a, b):
    return a - b


def scale(xs, k):
    return [x * k for x in xs]
"""

TESTS = """import unittest

from app.calc import scale


class ScaleTest(unittest.TestCase):
    def test_scale(self):
        self.assertEqual(scale([1, 2], 3), [3, 6])
"""

CHECKS = """import unittest

from app.calc import add


class AddTest(unittest.TestCase):
    def test_add(self):
        self.assertEqual(add(2, 3), 5)
"""

FIXED = CALC.replace("a - b", "a + b")


@pytest.fixture
def calc(tmp_path) -> tuple[Path, str]:
    """A repo with a bug in add and a passing test of scale: (path, sha)."""
    path = tmp_path / "calc"
    (path / "app").mkdir(parents=True)
    (path / "tests").mkdir()
    (path / "app" / "__init__.py").write_text("")
    (path / "tests" / "__init__.py").write_text("")
    (path / "app" / "calc.py").write_text(CALC)
    (path / "tests" / "test_scale.py").write_text(TESTS)
    git(path, "init", "-q")
    git(path, "add", ".")
    git(path, "commit", "-q", "-m", "calc")
    return path, git(path, "rev-parse", "HEAD")


def profile(path: Path, sha: str, tests: dict | None = None) -> dict:
    return {
        "repo": {
            "name": "Calc",
            "location": str(path),
            "commit": sha,
            "owner": "me",
            "modes": ["breakdown", "mastery", "navigate"],
        },
        "overview": {"one_line": "Arithmetic."},
        "tests": tests
        if tests is not None
        else {"setup": "true", "command": f"{PY} -m unittest discover -s tests -q", "timeout": 60},
    }


TRACK = {
    "id": "repo-calc",
    "name": "Calc",
    "description": "Calc.",
    "topics": [
        {
            "id": "rp-calc-maths",
            "name": "Calc maths",
            "kind": "module",
            "summary": "Its functions.",
            "prereqs": [],
            "concepts": ["add"],
        }
    ],
}


def task(**over) -> dict:
    return {
        "import_key": "c1",
        "topic_id": "rp-calc-maths",
        "level": 3,
        "kind": "change",
        "task": "bugfix",
        "prompt": "Users report that adding gives the wrong total. Find it and fix it.",
        "files": ["app/calc.py"],
        "checks": {"file": "tests/test_add_hidden.py", "text": CHECKS},
        "rubric": ["Finds that add subtracts", "Changes only add, keeping scale as it is"],
        "reference_answer": "add returns a - b: make it a + b.",
        "key_concept": "add",
        "follow_ups": [
            {
                "question": "How will you know it's fixed?",
                "answer": "A test of add.",
                "points": ["Names a test that would have caught it"],
            }
        ],
        **over,
    }


def write(data_dir: Path, path: Path, sha: str, questions: list[dict], tests: dict | None = None) -> Path:
    folder = data_dir / "repos" / "calc"
    (folder / "bank").mkdir(parents=True, exist_ok=True)
    (folder / "profile.yaml").write_text(yaml.safe_dump(profile(path, sha, tests)))
    (folder / "track.yaml").write_text(yaml.safe_dump(TRACK))
    (folder / "bank" / "q.yaml").write_text(yaml.safe_dump({"questions": questions}))
    return folder


def do_import(db, calc, questions: list[dict], tests: dict | None = None) -> repo_import.ImportReport:
    path, sha = calc
    folder = write(get_settings().data_dir, path, sha, questions, tests)
    return repo_import.import_repo(db, folder, CURRICULUM, get_settings().added_topics_path)


def imported(db, calc, **over) -> Item:
    report = do_import(db, calc, [task(**over)])
    assert not report.errors, report.as_dict()
    return db.scalars(select(Item).where(Item.data["import_key"].as_string() == "c1")).one()


# ---------------------------------------------------------------- importing


def test_a_change_task_carries_the_real_files_and_its_hidden_checks(db, calc):
    item = imported(db, calc)
    assert item.kind == "change" and item.data["task"] == "bugfix" and item.data["mode"] == "navigate"
    assert item.data["files"] == {"app/calc.py": CALC.rstrip("\n")} and item.data["commit"] == calc[1]
    assert item.data["checks"] == {"file": "tests/test_add_hidden.py", "text": CHECKS}
    # The plan's follow-ups are asked before the editor opens, not as an exchange after it.
    assert item.data["plan"]["follow_ups"][0]["question"] == "How will you know it's fixed?"
    assert "interview" not in item.data and not codebase.is_exchange(item)
    assert codebase.by_slug(db, "calc").profile["tests"]["command"].endswith("-q")


@pytest.mark.parametrize(
    "over, message",
    [
        ({"task": "rewrite"}, "task must be one of"),
        ({"files": ["app/nope.py"]}, "isn't in the repo"),
        ({"files": []}, "the files it starts from"),
        ({"checks": {"file": "../escape.py", "text": "x = 1"}}, "inside the repo"),
        ({"checks": {"file": "tests/t.py", "text": "def broken(:"}}, "isn't valid Python"),
        ({"rubric": []}, "needs a rubric"),
    ],
)
def test_a_change_task_must_match_the_code(db, calc, over, message):
    report = do_import(db, calc, [task(**over)])
    assert any(message in str(e) for e in report.errors), report.as_dict()["errors"]


def test_a_change_task_goes_stale_when_its_files_change(db, calc):
    path, _ = calc
    imported(db, calc)
    (path / "app" / "calc.py").write_text(CALC + "\n# moved on\n")
    git(path, "commit", "-qam", "more")
    report = do_import(db, (path, git(path, "rev-parse", "HEAD")), [task()])
    assert report.stale == ["c1"]


# ---------------------------------------------------------------- running the repo's tests


@pytest.fixture
def prepared(db, calc):
    item = imported(db, calc)
    repo = codebase.by_slug(db, "calc")
    result = repo_runner.prepare(repo)
    assert result.ok, result.output
    return repo, item


@needs_bash
def test_your_change_runs_against_the_repo_tests_and_the_hidden_checks(prepared):
    repo, item = prepared
    assert repo_runner.status(repo)["prepared"]
    wrong = repo_runner.run(item, {"app/calc.py": CALC})
    assert wrong.ran and not wrong.passed and "test_add" in wrong.output
    right = repo_runner.run(item, {"app/calc.py": FIXED})
    assert right.ran and right.passed, right.output
    assert "-    return a - b" in right.diff and "+    return a + b" in right.diff
    assert "test_add_hidden" not in right.diff  # the checks are never part of your change
    # Each run starts from the commit again: nothing from the last one is left behind.
    again = repo_runner.run(item, {})
    assert not again.passed and again.diff == ""


@needs_bash
def test_the_checkout_keeps_the_commit_s_line_endings(prepared):
    # Git for Windows turns LF into CRLF on checkout by default, and every line of the diff would change.
    repo, _ = prepared
    work = repo_runner.env_dir(repo.slug) / "work"
    assert git(work, "config", "core.autocrlf") == "false"


@needs_bash
def test_a_change_can_add_a_file_but_never_reach_outside_the_repo(prepared):
    _, item = prepared
    added = repo_runner.run(item, {"app/calc.py": FIXED, "app/util.py": "X = 1\n"})
    assert added.passed and "+X = 1" in added.diff
    for bad in ("../outside.py", "/etc/x", ".git/config"):
        assert repo_runner.run(item, {bad: "x"}).error


def test_without_a_prepared_env_nothing_runs(db, calc):
    item = imported(db, calc)
    result = repo_runner.run(item, {"app/calc.py": FIXED})
    assert not result.ran and "Prepare" in result.error


@needs_bash
def test_a_slow_test_suite_times_out(db, calc):
    tests = {"setup": "true", "command": f"{PY} -c 'import time; time.sleep(30)'", "timeout": 2}
    report = do_import(db, calc, [task()], tests=tests)
    assert not report.errors
    repo = codebase.by_slug(db, "calc")
    assert repo_runner.prepare(repo).ok
    item = db.scalars(select(Item).where(Item.data["import_key"].as_string() == "c1")).one()
    result = repo_runner.run(item, {"app/calc.py": FIXED})
    assert result.ran and result.timed_out and not result.passed


# ---------------------------------------------------------------- marking


class Marker:
    """Claude, faked: every rubric point met."""

    def __init__(self) -> None:
        self.prompts: list[str] = []

    def __call__(self, purpose, system, prompt, output, **_kw):
        from swe_tutor.llm.schemas import AnswerGrade, PointJudgement

        self.prompts.append(prompt)
        section = prompt.split("Rubric (key points):\n", 1)[1].split("\n\n", 1)[0]
        n = sum(1 for line in section.splitlines() if line[:1].isdigit())
        return AnswerGrade(
            points=[PointJudgement(met="yes", note="n") for _ in range(n)], misconceptions=[], feedback="Good."
        )


@pytest.fixture
def marker(monkeypatch):
    from swe_tutor.llm.client import llm

    m = Marker()
    monkeypatch.setattr(llm, "structured", m)
    return m


def answer(files: dict[str, str]) -> dict:
    return {
        "plan": "add subtracts; make it add.",
        "files": files,
        "follow_ups": [{"question": "How will you know it's fixed?", "answer": "A test of add."}],
    }


@needs_bash
def test_a_change_that_passes_is_marked_on_the_rubric(prepared, marker):
    from swe_tutor.llm import grade

    _, item = prepared
    out = grade.grade(item, answer({"app/calc.py": FIXED}))
    assert out.score == 1.0 and out.feedback["repo_tests"]["passed"]
    sent = marker.prompts[-1]
    assert "add subtracts; make it add." in sent and "+    return a + b" in sent and "A test of add." in sent
    assert "The tests passed" in sent


@needs_bash
def test_a_change_that_fails_its_tests_is_never_right(prepared, marker):
    from swe_tutor.engine.mastery import CORRECT_SCORE
    from swe_tutor.llm import grade

    _, item = prepared
    out = grade.grade(item, answer({"app/calc.py": CALC.replace("a - b", "a * b")}))
    assert out.score < CORRECT_SCORE and not out.feedback["repo_tests"]["passed"]


def test_without_a_test_env_it_is_marked_on_the_rubric_and_says_so(db, calc, marker):
    from swe_tutor.llm import grade

    item = imported(db, calc)
    out = grade.grade(item, answer({"app/calc.py": FIXED}))
    assert out.score == 1.0 and not out.feedback["repo_tests"]["ran"]
    assert "+    return a + b" in marker.prompts[-1]  # the diff is made without running anything


# ---------------------------------------------------------------- the step: plan, follow-up, editor


def test_the_interviewer_asks_about_your_plan_before_the_editor_opens(db, calc, monkeypatch):
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import FollowUpChoice

    item = imported(db, calc)
    seen: list[str] = []

    def picker(purpose, system, prompt, output, **_kw):
        seen.append(prompt)
        return FollowUpChoice(choice=0)

    monkeypatch.setattr(llm, "structured", picker)
    # One follow-up on the task: asked straight away, then none (the editor opens).
    assert codebase.plan_follow_up(item, "Make add add.", []) == "How will you know it's fixed?"
    answered = [{"question": "How will you know it's fixed?", "answer": "A test of add."}]
    assert codebase.plan_follow_up(item, "Make add add.", answered) is None


def test_a_change_task_s_payload_has_its_files_never_its_checks(db, calc):
    from swe_tutor.engine.session import item_payload

    p = item_payload(imported(db, calc))
    assert p["files"] == {"app/calc.py": CALC.rstrip("\n")} and p["task"] == "bugfix" and p["minutes"] == 25
    assert "checks" not in p and "test_add" not in str(p)


@pytest.fixture
def client(tmp_path, monkeypatch, calc):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    write(get_settings().data_dir, calc[0], calc[1], [task()])
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


@needs_bash
def test_the_api_prepares_the_env_and_runs_a_change_without_submitting(client):
    d = client.get("/api/codebases/calc").json()
    assert d["tests"] == {**d["tests"], "configured": True, "prepared": False}
    from swe_tutor.db.base import session_scope

    with session_scope() as s:
        item_id = s.scalars(select(Item.id).where(Item.kind == "change")).one()
    r = client.post(f"/api/codebases/change/{item_id}/run", json={"files": {"app/calc.py": FIXED}}).json()
    assert not r["ran"] and "Prepare" in r["error"] and "+    return a + b" in r["diff"]
    assert client.post("/api/codebases/calc/prepare").json()["ok"]
    assert client.get("/api/codebases/calc").json()["tests"]["prepared"]
    r = client.post(f"/api/codebases/change/{item_id}/run", json={"files": {"app/calc.py": FIXED}}).json()
    assert r["ran"] and r["passed"]
    assert client.post("/api/codebases/change/999999/run", json={"files": {}}).status_code == 404
