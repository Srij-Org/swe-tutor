"""Phase 4b labs: the git lab (shell tasks on real repositories) and the debugging and incidents lab
(`debug` questions: a small package with a failing test to fix and explain; log forensics as shell
tasks; postmortems as design questions)."""

import pytest

from swe_tutor.curriculum.loader import LABS
from swe_tutor.engine import mastery
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate, grade
from swe_tutor.llm.schemas import GeneratedItem, ProjectFile
from swe_tutor.runner import code_runner, shell_runner

needs_bash = pytest.mark.skipif(not shell_runner.available(), reason="no bash here")

# ---------------------------------------------------------------- the git lab


def test_git_topics_are_a_lab_and_their_tasks_get_git_rules(db, graph):
    assert LABS["git"] and graph.topics["tool-git-basics"].lab == "git"
    assert graph.topics["tool-git-branching"].lab == "git"
    request = generate.item_request(db, graph, {}, "tool-git-branching", 2, ["shell", "short"], 2)
    assert "GIT_AUTHOR_DATE" in request and "git bisect run" in request and "add -p" in request
    assert "GIT_AUTHOR_DATE" not in generate.item_request(db, graph, {}, "tool-shell", 2, ["shell"], 2)


@needs_bash
def test_git_runs_without_prompts_on_main_and_shows_the_repository_afterwards():
    setup = "git init -q && echo a > a.txt && git add a.txt && git commit -qm 'First commit'"
    result = shell_runner.run_task(
        setup, "git switch -qc feature && git log --oneline | cat", '[ "$(git branch --show-current)" = feature ]'
    )
    assert result.passed, result
    assert "First commit" in result.repo and "feature" in result.repo
    run, files, repo = shell_runner.run_commands(setup, "git branch --show-current")
    assert run.stdout.strip() == "main" and "a.txt" in files and "First commit" in repo
    assert shell_runner.run_commands("", "ls")[2] == ""  # no repository, nothing to show


# ---------------------------------------------------------------- debugging

STATS_BUG = "def mean(xs):\n    return sum(xs) / len(xs) - 1\n"
STATS_FIXED = "def mean(xs):\n    return sum(xs) / len(xs)\n"
REPORT = 'from calc.stats import mean\n\n\ndef summary(xs):\n    return f"mean={mean(xs):.1f}"\n'
TESTS = "from calc.report import summary\n\n\ndef test_summary():\n    assert summary([1, 2, 3]) == 'mean=2.0'\n"


def _g(**over):
    base = dict(
        kind="debug",
        difficulty=2,
        prompt="summary([1, 2, 3]) says mean=1.0. Fix it and say why it happened.",
        choices=[],
        answer_index=-1,
        expected_output="",
        parsons_lines=[],
        starter_code="",
        tests=TESTS,
        reference_answer="mean subtracted 1 after dividing; drop the - 1.",
        rubric=["The bug is in calc/stats.py's mean (it subtracts 1), not in the report's formatting"],
        explanation="Follow the traceback's values down to the function that computes them.",
        concepts=[],
        files=[
            ProjectFile(path="calc/__init__.py", content=""),
            ProjectFile(path="calc/stats.py", content=STATS_BUG),
            ProjectFile(path="calc/report.py", content=REPORT),
        ],
        reference_files=[ProjectFile(path="calc/stats.py", content=STATS_FIXED)],
    )
    return GeneratedItem(**{**base, **over})


def _item(db):
    g = generate.validate_item(_g())
    assert g is not None
    row = generate._to_row("py-debugging", 2, g, "t")
    db.add(row)
    db.flush()
    return row


def test_a_package_runs_its_tests_and_only_safe_paths_are_written():
    files = {"calc/__init__.py": "", "calc/stats.py": STATS_FIXED, "calc/report.py": REPORT}
    assert code_runner.run_project(files, TESTS).passed == 1
    broken = code_runner.run_project({**files, "calc/stats.py": STATS_BUG}, TESTS)
    assert broken.passed == 0 and broken.total == 1 and "mean=1.0" in broken.output
    with pytest.raises(ValueError):
        code_runner.run_project({"../escape.py": ""}, TESTS)
    with pytest.raises(ValueError):
        code_runner.run_project({"/abs.py": ""}, TESTS)


def test_writing_keeps_the_real_failure_and_drops_what_is_not_a_bug():
    g = generate.validate_item(_g())
    assert g is not None and "mean=1.0" in g.expected_output  # the failing run, shown as the traceback
    assert (
        generate.validate_item(
            _g(files=[*_g().files[:1], ProjectFile(path="calc/stats.py", content=STATS_FIXED), _g().files[2]])
        )
        is None
    )  # nothing fails: no bug
    assert generate.validate_item(_g(reference_files=[ProjectFile(path="calc/stats.py", content=STATS_BUG)])) is None
    assert generate.validate_item(_g(reference_files=[ProjectFile(path="calc/other.py", content="")])) is None
    assert generate.validate_item(_g(files=[*_g().files, ProjectFile(path="../x.py", content="")])) is None


def test_the_learner_sees_the_package_test_and_failure_but_not_the_fix(db):
    p = sess.item_payload(_item(db))
    assert set(p["files"]) == {"calc/__init__.py", "calc/stats.py", "calc/report.py"}
    assert p["test_file"] == TESTS and "mean=1.0" in p["traceback"]
    assert "reference_files" not in p and "reference_answer" not in p


def _cause(score):
    def fake(item, response, deep, context=""):
        assert "root cause" in context.lower()
        return grade.Outcome(score, "claude", {"points": []})

    return fake


def test_a_fix_is_marked_on_the_tests_and_the_root_cause(db, monkeypatch):
    item = _item(db)
    monkeypatch.setattr(grade, "grade_with_claude", _cause(1.0))
    fixed = grade.grade(item, {"files": {"calc/stats.py": STATS_FIXED}, "root_cause": "mean subtracts 1"})
    assert fixed.score == 1.0 and fixed.feedback["debug"]["passed"] and "- 1" in fixed.feedback["diff"]
    monkeypatch.setattr(grade, "grade_with_claude", _cause(0.5))
    assert (
        grade.grade(item, {"files": {"calc/stats.py": STATS_FIXED}, "root_cause": "a typo"}).score
        >= mastery.CORRECT_SCORE
    )
    monkeypatch.setattr(grade, "grade_with_claude", _cause(1.0))
    unfixed = grade.grade(item, {"files": {}, "root_cause": "mean subtracts 1"})
    assert unfixed.score < mastery.PARTLY_SCORE and not unfixed.feedback["debug"]["passed"]
    # Only the package's own files can be changed: the test file is not one of them.
    cheat = grade.grade(item, {"files": {"test_debug.py": "def test_x(): pass"}, "root_cause": "x"})
    assert not cheat.feedback["debug"]["passed"]


def test_trying_a_fix_runs_the_tests_without_submitting(db):
    from swe_tutor.api.learn import DebugBody, run_debug

    item = _item(db)
    r = run_debug(DebugBody(item_id=item.id, files={"calc/stats.py": STATS_FIXED}), db)
    assert r["ran"] and r["passed"] and "calc/stats.py" in r["diff"]


def test_debugging_and_incident_topics_ask_hands_on_questions(db, graph):
    assert graph.topics["py-debugging"].lab == "debug" and graph.topics["inf-monitoring"].lab == "debug"
    assert generate.kinds_for("python", 2, lab="debug")[0] == "debug"
    assert "debug" not in generate.kinds_for_step("python", "review", 2, lab="debug")
    incident = generate.kinds_for("infra", 4, lab="debug")
    assert "design" in incident and "debug" not in incident
    if shell_runner.available():
        assert generate.kinds_for("infra", 2, lab="debug")[0] == "shell"
    request = generate.item_request(db, graph, {}, "inf-monitoring", 4, ["design", "scenario"], 2)
    assert "postmortem" in request.lower()
    assert "log" in generate.item_request(db, graph, {}, "inf-monitoring", 2, ["shell", "short"], 2).lower()


def test_a_debugging_lab_session_practises_with_debug_questions_from_level_2(db, graph):
    mastery.infer_known(db, "py-debugging", 3)
    db.flush()
    steps = [st for st in sess.plan_lab(db, graph, "debug") if st.get("lab") == "debug"]
    assert steps and all(
        st["kinds"] == ["debug"] and st["level"] >= 2 for st in steps if st["topic_id"] == "py-debugging"
    )
