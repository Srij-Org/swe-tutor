"""AI-allowed coding rounds (Phase 6b): a small multi-file project changed with the AI assistant
beside you (the `pair:` chat thread, never a hint), in a timed mock's "ai" round. The hidden tests
run with run_project; `grade_ai_round` (its own purpose, essential) marks decomposition, steering,
verification (from your runs of the tests) and explanation, and the hidden tests cap the mark.
Credit: in full on agt-coding-with-agents and agt-verification, at half weight on the problem's topic."""

import pytest
import yaml
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import ChatMessage, Item
from swe_tutor.engine import interview, interview_import, interview_mock, method_import, mock
from swe_tutor.engine import session as study
from swe_tutor.llm import interview as marker
from swe_tutor.llm.schemas import AiRoundGrade, PointJudgement

SHIPPED = PROJECT_ROOT / "curriculum" / "interview"
TASKS = yaml.safe_load((SHIPPED / "practice" / "ai-round.yaml").read_text())["questions"]

# A fixture transcript: the learner reads first, delegates one piece with a spec, catches a slip.
PAIR = [
    {"role": "user", "content": "Before any code: what does client/errors.py define, and which should be retried?"},
    {"role": "assistant", "content": "TransientError (retry) and PermanentError (don't)."},
    {"role": "user", "content": "Write the retry loop only: catch TransientError, cap the delay at max_delay."},
    {"role": "assistant", "content": "```python\nexcept Exception:\n    sleep(base_delay * 2**attempt)\n```"},
    {"role": "user", "content": "That retries PermanentError and sleeps after the last attempt. Fix both."},
]
RUNS = [
    {"passed": 0, "total": 1, "error": "", "own_tests": False},
    {"passed": 3, "total": 3, "error": "", "own_tests": True},
]


class Grader:
    """Stands in for Claude: records each call, and judges the four points as told."""

    def __init__(self, met: str = "yes"):
        self.calls: list[tuple[str, str, str]] = []
        self.met = met

    def __call__(self, purpose, system, prompt, output, **kw):
        assert output is AiRoundGrade, f"unexpected call {purpose} {output}"
        self.calls.append((purpose, system, prompt))
        j = PointJudgement(met=self.met, note="seen in the chat")
        return AiRoundGrade(decomposition=j, steering=j, verification=j, explanation=j, feedback="Good steering.")


@pytest.fixture
def grader(monkeypatch):
    from swe_tutor.llm.client import llm

    g = Grader()
    monkeypatch.setattr(llm, "structured", g)
    return g


@pytest.fixture
def practice(db, graph):
    method_import.import_method(db, graph, SHIPPED, run_code=False)
    return interview.practice_app(db)


def _task(db, key: str) -> Item:
    return next(i for i in db.scalars(select(Item)) if i.data.get("import_key") == key)


# ---------------------------------------------------------------- the purpose


def test_grade_ai_round_is_a_registered_essential_purpose():
    from swe_tutor.db.settings_store import DEFAULTS, OPUS
    from swe_tutor.llm import prompts
    from swe_tutor.llm.client import EFFORT, NON_ESSENTIAL

    assert DEFAULTS["models"]["grade_ai_round"] == OPUS
    assert EFFORT["grade_ai_round"] == "medium"
    assert "grade_ai_round" not in NON_ESSENTIAL  # a round you've done is always marked
    assert "decomposition" in prompts.AI_ROUND_GRADER and prompts.LEARNER_PROFILE in prompts.AI_ROUND_GRADER


def test_the_budget_never_stops_an_ai_round_being_marked(monkeypatch):
    from swe_tutor.llm import client as client_mod

    monkeypatch.setattr(
        client_mod, "budget_status", lambda *_a, **_k: {"spent": 101, "budget": 100, "warn": True, "exceeded": True}
    )
    client_mod.llm._check_budget("grade_ai_round")  # essential: no BudgetExceeded
    with pytest.raises(client_mod.BudgetExceeded):
        client_mod.llm._check_budget("interview_research")  # (a non-essential one is stopped)


# ---------------------------------------------------------------- the content


def test_the_shipped_tasks_are_multi_file_and_pass_their_checks():
    for q in TASKS:
        assert q["interview"]["ai_round"] and len(q["files"]) > 1
        assert interview_import.check_ai_round(q, q["round"], q["kind"], run_code=True) is None


def test_a_task_whose_solution_fails_its_tests_is_refused():
    q = TASKS[0]
    broken = {**q, "reference_files": dict(q["files"])}  # the "solution" is the unchanged start
    assert "fail" in (interview_import.check_ai_round(broken, "coding", "code", run_code=True) or "")
    assert "files" in (interview_import.check_ai_round({**q, "files": {"../x.py": ""}}, "coding", "code", run_code=False) or "")


# ---------------------------------------------------------------- marking


def test_the_round_is_marked_on_a_fixture_transcript(db, practice, grader):
    item = _task(db, "ai-retry-backoff")
    out = marker.grade_ai_round(
        item, {"files": item.data["reference_files"], "text": "Retries only transient errors."}, PAIR, RUNS
    )
    purpose, system, prompt = grader.calls[0]
    assert purpose == "grade_ai_round" and system == marker.prompts.AI_ROUND_GRADER
    assert "That retries PermanentError" in prompt  # the chat with the assistant
    assert "1. 0/1 passed (the visible examples)" in prompt and "2. 3/3 passed (with tests they wrote)" in prompt
    assert "Retries only transient errors." in prompt and "client/fetch.py" in prompt
    f = out.feedback
    assert f["passed"] == f["total"] > 0 and out.score == 1.0  # all four met, every hidden test passing
    assert [p["dimension"] for p in f["points"]] == ["decomposition", "steering", "verification", "explanation"]
    assert f["ai_round"] and f["pair_used"] and f["runs"] == 2 and f["verification"] == 1.0


def test_failing_hidden_tests_cap_the_mark(db, practice, grader):
    item = _task(db, "ai-retry-backoff")
    out = marker.grade_ai_round(item, {"files": dict(item.data["files"]), "text": "Done."}, PAIR, RUNS)
    assert out.feedback["passed"] < out.feedback["total"]
    assert out.score == marker.TESTS_FAIL_CAP and out.feedback["verification"] == marker.TESTS_FAIL_CAP


def test_only_the_projects_own_files_count(db, practice):
    item = _task(db, "ai-retry-backoff")
    edits = marker.ai_round_edits(
        item,
        {
            "client/fetch.py": "x = 1\n",
            "evil.py": "import os",
            "client/errors.py": item.data["files"]["client/errors.py"],
        },
    )
    assert edits == {"client/fetch.py": "x = 1\n"}


# ---------------------------------------------------------------- in a mock


def test_a_mock_ai_round_runs_end_to_end(db, graph, practice, grader):
    s = interview_mock.start_mock(db, None, 45, ["ai"])
    assert [st.get("mock_round") for st in s.state["queue"]] == ["ai"]
    step = study.current(db, s)
    info = step["interview"]
    assert info["ai_allowed"] and info["ai_round"]["files"] and info["ai_round"]["example_tests"]
    assert info["primer"] is None  # the plain coding primer (approach boxes) doesn't fit an AI round
    item = db.get(Item, step["item"]["id"])
    assert interview.is_ai_round(item)

    # Run the visible tests twice (the start fails them; the fix passes): each run is kept.
    first = interview.run_ai_round(db, s, dict(item.data["files"]))
    assert first["ran"] and not first["passed"] and first["runs"] == 1
    fixed = {**item.data["files"], **item.data["reference_files"]}
    second = interview.run_ai_round(db, s, fixed, own_tests="def test_mine():\n    assert True\n")
    assert second["passed"] and second["runs"] == 2

    # Asking the AI pair is free: it's not a hint.
    db.add_all([ChatMessage(thread=f"pair:{item.id}", role=m["role"], content=m["content"]) for m in PAIR])
    db.flush()
    r = study.submit(db, s, {"files": fixed, "text": "Retry loop; tested give-up and the cap."}, 3, 600_000)
    from swe_tutor.db.models import Attempt

    attempt = db.get(Attempt, r["attempt_id"])
    assert attempt.hints_used == 0 and attempt.score == 1.0
    assert "2. 2/2 passed (with tests they wrote)" in grader.calls[-1][2]  # the example and their own
    ev = {e["topic_id"]: e for e in attempt.feedback["evidence"]}
    assert ev["agt-coding-with-agents"]["full"] and ev["agt-verification"]["full"]
    assert not ev[item.topic_id]["primary"] and not ev[item.topic_id].get("full")  # half weight
    held = mock.hold(s, r)
    assert held["held"]  # a mock's marks wait for the debrief
    with pytest.raises(ValueError):
        interview.run_ai_round(db, s, fixed)  # answered: nothing left to run


def test_drills_and_the_plain_coding_round_never_ask_an_ai_round(db, graph, practice):
    ai_ids = {i.id for i in db.scalars(select(Item)) if interview.is_ai_round(i)}
    assert len(ai_ids) == len(TASKS)
    assert not ai_ids & {i.id for i in interview.practice_bank(db, practice_owner(db), set())}
    s = interview_mock.start_mock(db, None, 60, ["coding"])
    assert not ai_ids & {st["item_id"] for st in s.state["queue"]}


def practice_owner(db):
    """Any application other than the practice one (practice_bank serves other applications' drills)."""
    from swe_tutor.db.models import JobApplication

    app = JobApplication(
        slug="other",
        source="manual",
        company="Other",
        role="SWE",
        job_description="",
        profile={},
        debriefs=[],
        state={},
    )
    db.add(app)
    db.flush()
    return app
