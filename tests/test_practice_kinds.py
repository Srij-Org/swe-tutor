"""The hands-on question kinds (modify, fix, shell, numeric, review_diff), session lengths,
relearning, the project path and the tutor's hidden reference."""

from pathlib import Path

import pytest

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import Attempt, Item, Mastery, ReviewUnit
from swe_tutor.engine import mastery, project_path
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate, grade, prompt_runner
from swe_tutor.llm.schemas import GeneratedItem
from swe_tutor.runner import code_runner, numeric, shell_runner

needs_shell = pytest.mark.skipif(not shell_runner.available(), reason="needs bash")


def _item(**kw) -> GeneratedItem:
    base = {
        "kind": "short",
        "difficulty": 1,
        "prompt": "Q",
        "choices": [],
        "answer_index": -1,
        "expected_output": "",
        "parsons_lines": [],
        "starter_code": "",
        "tests": "",
        "reference_answer": "",
        "rubric": [],
        "explanation": "",
        "concepts": [],
    }
    return GeneratedItem(**{**base, **kw})


def _row(g: GeneratedItem, level: int = 2) -> Item:
    return generate._to_row("py-functions", level, g, "test")


# ---------------------------------------------------------------- numeric


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        ("0.25", "1/4"),
        ("25%", "0.25"),
        ("$\\frac{\\sqrt{2}}{2}$", "sqrt(2)/2"),
        ("2x + x", "3*x"),
        ("e^2", "exp(2)"),
        ("0.7071", "sqrt(2)/2"),
        ("1,000", "1000"),
    ],
)
def test_numeric_accepts_equivalent_forms(given, expected):
    assert numeric.equivalent(given, expected)


@pytest.mark.parametrize(("given", "expected"), [("0.3", "1/4"), ("2x", "x^2"), ("", "1"), ("banana(", "1")])
def test_numeric_rejects_wrong_or_unreadable(given, expected):
    assert not numeric.equivalent(given, expected)


def test_numeric_estimates_use_their_tolerance():
    assert numeric.equivalent("1.3e6", "1e6", tolerance=0.5)
    assert not numeric.equivalent("1.3e6", "1e6")


def test_numeric_item_validates_and_grades():
    assert generate.validate_item(_item(kind="numeric", expected_output="not maths (")) is None
    g = generate.validate_item(_item(kind="numeric", expected_output="3/4", tolerance=0))
    assert g is not None and g.tolerance == numeric.DEFAULT_TOLERANCE
    item = _row(g)
    assert grade.grade(item, {"text": "0.75"}).score == 1.0
    assert grade.grade(item, {"text": "0.7"}).score == 0.0
    assert grade.grade(item, {}, dont_know=True).feedback["expected_output"] == "3/4"


PIPELINE = "u = 3t + 1, v = u^2, s = 5v. What is ds/dt at t = 1? Give a single number."
WORKING = "At t=1, u=4. du/dt=3, dv/du=2u=8, ds/dv=5. Product: 3*8*5 = 120."


def test_a_numeric_answer_that_contradicts_its_own_working_is_caught():
    assert numeric.worked_answer_disagrees("240", WORKING) == "120"
    assert numeric.worked_answer_disagrees("120", WORKING) is None
    assert numeric.worked_answer_disagrees("7", "No values stated here.") is None  # nothing to check against
    assert numeric.mentions("A v = (0,-14). The sum", "-14") and not numeric.mentions("A v = (0,-14)", "-11")
    # Never written into the bank...
    assert (
        generate.validate_item(_item(kind="numeric", prompt=PIPELINE, expected_output="240", reference_answer=WORKING))
        is None
    )


def test_a_right_answer_to_a_self_contradicting_question_is_settled_by_solving_it_again(monkeypatch):
    from swe_tutor.llm.schemas import NumericSolution

    def solved(answer):
        monkeypatch.setattr(grade.llm, "structured", lambda *a, **k: NumericSolution(answer=answer))

    item = Item(
        topic_id="math-derivatives",
        level=2,
        kind="numeric",
        prompt=PIPELINE,
        data={"expected_output": "240", "tolerance": 0.01, "reference_answer": WORKING, "explanation": ""},
    )
    solved("120")
    out = grade.grade(item, {"text": "120"})
    assert out.score == 1.0 and item.data["expected_output"] == "120" and "corrected" in out.feedback["feedback"]
    other = Item(
        topic_id="math-derivatives",
        level=2,
        kind="numeric",
        prompt=PIPELINE,
        data={"expected_output": "240", "tolerance": 0.01, "reference_answer": WORKING, "explanation": ""},
    )
    solved("240")  # the stored answer was right after all, and the working wrong: retired either way
    assert grade.grade(other, {"text": "120"}).score == 0.0 and other.retired
    assert grade.grade(other, {"text": "7"}).score == 0.0  # an answer matching neither isn't a contradiction


def test_printed_output_then_an_explanation_is_right():
    item = Item(
        topic_id="tool-shell",
        level=2,
        kind="predict_output",
        prompt="What does it print?",
        data={"expected_output": "gamma\ndelta"},
    )
    explained = "gamma\ndelta\n\nthis is because > overwrites the file and >> appends."
    assert grade.grade(item, {"output": explained}).score == 1.0
    assert grade.grade(item, {"output": "gamma\ndelta\nalpha"}).score < 1.0  # more output isn't an explanation
    assert grade.grade(item, {"output": "gamma\n\nwrong because reasons were given here"}).score < 1.0


def test_a_multiple_choice_question_is_kept_only_if_answered_blind_to_its_key(monkeypatch):
    from swe_tutor.llm.schemas import KeyCheck

    monkeypatch.setattr(generate, "CHECK_KEYS", True)
    seen = []

    def checker(purpose, system, prompt, output, **k):
        """Answers truthfully: from /home/lee/data/raw, cd ../.. goes to /home/lee."""
        seen.append(prompt)
        options = [line[3:] for line in prompt.splitlines() if line[:3] in ("A. ", "B. ", "C. ", "D. ")]
        return KeyCheck(answer="ABCD"[options.index("/home/lee")])

    monkeypatch.setattr(generate.llm, "structured", checker)
    q = _item(
        kind="mcq",
        prompt="From /home/lee/data/raw, where does cd ../.. go?",
        choices=["/home/lee", "/home/lee/data", "/home", "/"],
        answer_index=0,
    )
    assert generate.validate_item(q.model_copy()) is not None
    assert generate.validate_item(q.model_copy(update={"answer_index": 1})) is None  # keyed /home/lee/data
    assert "Options:" in seen[0] and "keyed" not in seen[0].lower()  # never told which one is keyed


# ---------------------------------------------------------------- modify and fix

TESTS = "from solution import *\n\ndef test_total():\n    assert total([1, 2, 3]) == 6\n\ndef test_empty():\n    assert total([]) == 0\n"
FIXED = "def total(xs):\n    s = 0\n    for x in xs:\n        s += x\n    return s\n"
BUGGY = "def total(xs):\n    s = 0\n    for x in xs[1:]:\n        s += x\n    return s\n"


def test_fix_needs_a_failing_start_and_a_passing_reference():
    assert generate.validate_item(_item(kind="fix", starter_code=BUGGY, tests=TESTS, reference_answer=FIXED))
    # Nothing to fix: the starting code already passes.
    assert generate.validate_item(_item(kind="fix", starter_code=FIXED, tests=TESTS, reference_answer=FIXED)) is None
    # A reference that fails its own tests.
    assert generate.validate_item(_item(kind="modify", starter_code=BUGGY, tests=TESTS, reference_answer=BUGGY)) is None


def test_fix_is_graded_by_running_the_tests():
    item = _row(_item(kind="fix", starter_code=BUGGY, tests=TESTS, reference_answer=FIXED))
    assert grade.grade(item, {"code": FIXED}).score == 1.0
    assert grade.grade(item, {"code": BUGGY}).score < 1.0
    assert sess.item_payload(item)["starter_code"] == BUGGY


@pytest.mark.parametrize("kind", ["code", "modify", "fix", "delegate"])
@pytest.mark.parametrize("passed, total, score", [(5, 5, 1.0), (4, 5, 0.75), (9, 10, 0.75), (2, 4, 0.5), (0, 0, 0.0)])
def test_code_with_a_failing_test_is_partly_right_at_most(monkeypatch, kind, passed, total, score):
    """Four of five passing used to be 80%: right, though it breaks on some inputs. An agent's code, written
    from your spec, is marked the same way. The result says so where that lowered the mark."""
    ran = code_runner.TestResult(passed, total, [code_runner.TestCase(f"test_{n}", n < passed) for n in range(total)])
    monkeypatch.setattr(grade, "run_tests", lambda *a, **k: ran)
    monkeypatch.setattr(prompt_runner, "implement", lambda spec, topic: "the agent's code")
    out = grade.grade(_row(_item(kind=kind, tests=TESTS)), {"code": "mine", "text": "a spec"})
    assert out.score == score and out.feedback["passed"] == passed
    assert out.feedback.get("capped", False) is (total > 0 and passed / total > score)
    assert out.feedback["verdict"] == ("correct" if passed == total > 0 else grade._verdict(score))


def test_a_failing_test_is_never_right_and_can_be_partly():
    assert mastery.PARTLY_SCORE <= grade.FAILED_TEST_CAP < mastery.CORRECT_SCORE


def test_a_prompt_is_still_marked_by_the_share_of_cases_it_gets_right(monkeypatch):
    """A model's replies vary, so one of six hidden cases missed isn't a bug in it."""
    cases = [prompt_runner.CaseResult("in", "out", "out", n > 0) for n in range(6)]
    monkeypatch.setattr(prompt_runner, "run_cases", lambda *a, **k: cases)
    out = grade.grade(Item(topic_id="ai-prompting", level=3, kind="prompt", prompt="q", model="t", data={}), {"text": "p"})
    assert out.score == 0.833 and out.feedback["verdict"] == "correct"


# ---------------------------------------------------------------- shell

SETUP = "mkdir logs\nprintf 'ok\\nERROR a\\nERROR b\\n' > logs/app.log\n"
CHECK = '[ "$(cat errors.txt)" = "2" ]\n'
ANSWER = "grep -c ERROR logs/app.log > errors.txt\n"


@needs_shell
def test_shell_item_validates_and_grades():
    g = generate.validate_item(_item(kind="shell", starter_code=SETUP, tests=CHECK, reference_answer=ANSWER))
    assert g is not None
    # A check that passes before any command has nothing to teach.
    assert (
        generate.validate_item(_item(kind="shell", starter_code=SETUP, tests="true", reference_answer=ANSWER)) is None
    )
    item = _row(g)
    good = grade.grade(item, {"text": ANSWER})
    assert good.score == 1.0 and "errors.txt" in good.feedback["shell"]["files"]
    assert grade.grade(item, {"text": "echo 3 > errors.txt"}).score == 0.0


@needs_shell
def test_shell_runs_in_its_own_folder(tmp_path: Path):
    run, files, _ = shell_runner.run_commands("touch a.txt", "pwd; ls")
    assert "a.txt" in run.stdout and files == "a.txt"
    if shell_runner.SANDBOX:  # macOS: writes outside the folder are refused
        outside = tmp_path / "escaped.txt"
        run, _, _ = shell_runner.run_commands("", f"echo hi > {outside}")
        assert not outside.exists() and run.returncode != 0


@needs_shell
def test_shell_predict_output_is_checked_by_running_it():
    prompt = "What does this print?\n```bash\nfor i in 1 2 3; do echo $((i * 2)); done\n```"
    g = generate.validate_item(_item(kind="predict_output", prompt=prompt, expected_output="2\n4\n6"))
    assert g is not None and g.expected_output == "2\n4\n6\n"
    assert generate.validate_item(_item(kind="predict_output", prompt=prompt, expected_output="1\n2\n3")) is None
    broken = "```bash\nexit 3\n```"
    assert generate.validate_item(_item(kind="predict_output", prompt=broken, expected_output="")) is None


def test_an_output_question_whose_code_prints_something_else_is_dropped():
    """The block is run as a script, so a question about importing it (where the guarded line never
    runs) got the wrong answer stored, and a right answer was marked wrong."""
    code = '```python\nprint("A")\nif __name__ == "__main__":\n    print("B")\n```'

    def check(prompt, predicted):
        return generate.validate_item(_item(kind="predict_output", prompt=prompt, expected_output=predicted))

    assert check(f"`a.py` contains:\n\n{code}\n\nAnother file runs `import a`. What does it print?", "A") is None
    run = f"What does `python a.py` print?\n\n{code}"
    assert check(run, "A\nB").expected_output == "A\nB\n"
    assert check(run, "A \n\nB").expected_output == "A\nB\n"  # only whitespace differs
    assert check(run, "").expected_output == "A\nB\n"  # nothing predicted: nothing to disagree with


# ---------------------------------------------------------------- review_diff


def test_review_diff_needs_a_diff_and_a_rubric():
    diff = "Review this change:\n```diff\n-    if x > 0:\n+    if x >= 0:\n```"
    assert generate.validate_item(_item(kind="review_diff", prompt=diff, rubric=["zero is now accepted"]))
    assert generate.validate_item(_item(kind="review_diff", prompt="no diff here", rubric=["x"])) is None
    assert generate.validate_item(_item(kind="review_diff", prompt=diff, rubric=[])) is None


# ---------------------------------------------------------------- session lengths


def _plan():
    reviews = [{"type": "review", "topic_id": f"r{i}", "level": 1} for i in range(15)]
    block = [{"type": "pretest", "topic_id": "a", "level": 1}, {"type": "lesson", "topic_id": "a", "level": 1}] + [
        {"type": "practice", "topic_id": "a", "level": 1}
    ] * 3
    coding = [{"type": "coding", "topic_id": "c", "level": 2, "stage": s} for s in ("predict", "modify", "make")]
    retest = [{"type": "retest", "topic_id": "m", "level": 1, "of": 1}]
    return retest + reviews[:5] + coding + block + reviews[5:]


def test_minimum_day_is_reviews_and_one_question():
    steps = sess.fit_to_minutes(_plan(), 15)
    types = [s["type"] for s in steps]
    assert types[0] == "retest"  # taken off its list when planned: never dropped
    assert types.count("review") == 5 and [s.get("stage") for s in steps if s["type"] == "coding"] == ["predict"]
    assert "lesson" not in types


def test_half_hour_keeps_a_whole_new_topic_and_order():
    plan = _plan()
    steps = sess.fit_to_minutes(plan, 30)
    types = [s["type"] for s in steps]
    assert types.count("practice") == 3 and "pretest" in types  # the topic block whole
    assert types.count("review") == 4  # with the re-test, a third of the time
    assert steps == [s for s in plan if s in steps]  # same order as planned
    assert sum(sess._step_minutes(s) for s in steps) <= 30 * sess.FIT_SLACK


def test_longer_sessions_hold_more():
    assert len(sess.fit_to_minutes(_plan(), 45)) > len(sess.fit_to_minutes(_plan(), 30))
    assert sess.fit_to_minutes([], 15) == []


# ---------------------------------------------------------------- relearn


def test_relearn_starts_at_the_lowest_missed_level(db, graph, fake_llm):
    topic = "math-statistics"
    mastery.infer_known(db, topic, 3)
    db.add(ReviewUnit(topic_id=topic, level=3, card={}, due=sess.datetime.now(sess.UTC)))
    item = Item(topic_id=topic, level=2, kind="short", prompt="Q", data={}, difficulty=1)
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, response={}, score=0.2, context="review"))
    db.flush()
    s = sess.start_relearn(db, topic)
    assert [st["type"] for st in s.state["queue"]] == ["lesson", "practice", "practice", "practice"]
    assert {st["level"] for st in s.state["queue"]} == {2}
    # The diagnostic's guesses from L2 up are dropped; L1 stays.
    assert db.get(Mastery, (topic, 1)).inferred
    assert not db.get(Mastery, (topic, 2)).inferred and db.get(Mastery, (topic, 2)).alpha == 1.0
    assert db.get(ReviewUnit, (topic, 3)) is None


# ---------------------------------------------------------------- project path


def test_project_path_topics_exist(graph):
    specs = project_path.load(PROJECT_ROOT / "curriculum")
    assert len(specs) >= 3 and not specs[0]["unlock"]
    for spec in specs:
        ids = (
            spec["topics"]
            + [project_path._requirement(r)[0] for r in spec["unlock"]]
            + [t for m in spec["milestones"] for t in m.get("topics", [])]
        )
        assert set(ids) <= set(graph.topics), spec["key"]
        assert all(m["acceptance"] for m in spec["milestones"])


def test_first_project_is_open_and_starts(db, graph):
    root = PROJECT_ROOT / "curriculum"
    states = project_path.path_status(db, graph, root)
    assert states[0]["state"] == "available" and all(s["state"] == "locked" for s in states[1:])
    p = project_path.start(db, graph, root, states[0]["key"])
    assert p.status == "active" and len(p.milestones) >= 3
    assert project_path.path_status(db, graph, root)[0]["state"] == "active"
    with pytest.raises(ValueError):
        project_path.start(db, graph, root, states[1]["key"])  # locked


# ---------------------------------------------------------------- tutor


def test_tutor_sees_the_reference_but_is_told_to_hide_it(db, graph):
    from swe_tutor.llm import tutor

    item = _row(_item(kind="short", reference_answer="SECRET STEPS", rubric=["x"]))
    db.add(item)
    db.flush()
    context = tutor._context(db, f"item:{item.id}", "", 1)
    assert "SECRET STEPS" in context and "never quote it" in context


def test_sequence_diagram_messages_lose_their_quotes():
    md = (
        'Look:\n\n```mermaid\nsequenceDiagram\nClient->>Server: "GET /users/7"\nServer-->>Client: "200 OK"\n```\n'
        '```mermaid\nflowchart LR\n  A["Working tree"] -->|"git add"| B["Index"]\n```'
    )
    out = generate.tidy_diagrams(md)
    assert "Client->>Server: GET /users/7\nServer-->>Client: 200 OK" in out
    assert 'A["Working tree"] -->|"git add"| B["Index"]' in out  # flowcharts need their quotes


# ---------------------------------------------------------------- maths by doing


def _two_tier(**kw):
    spec = {
        "kind": "two_tier",
        "prompt": "A 95% interval is [11.2, 13.0]. Which is right?",
        "choices": [
            "95% of such intervals cover the true value",
            "The true value is inside with p = 0.95",
            "95% of the sample data lies inside it",
        ],
        "answer_index": 0,
        "reasons": [
            "The interval varies by sample; the value is fixed",
            "The true value varies from sample to sample",
            "Most of the data falls near the sample mean",
        ],
        "reason_index": 0,
    }
    return _item(**{**spec, **kw})


def test_which_and_why_validates_and_grades_both_tiers():
    g = generate.validate_item(_two_tier())
    assert g is not None and len(g.reasons) == 3
    item = _row(g)
    right, reason = g.answer_index, g.reason_index
    wrong_reason = (reason + 1) % 3
    both = grade.grade(item, {"choice": right, "reason": reason})
    assert both.score == 1.0 and both.feedback["correct_reason"] == reason
    half = grade.grade(item, {"choice": right, "reason": wrong_reason})
    assert half.score == grade.TWO_TIER_RIGHT_ANSWER_ONLY and mastery_partly(half.score)
    assert half.feedback["misconceptions"] == [g.reasons[wrong_reason]]  # the reason chosen is the belief
    assert grade.grade(item, {"choice": (right + 1) % 3, "reason": reason}).score == 0.0
    payload = sess.item_payload(item)
    assert payload["reasons"] == g.reasons and "reason_index" not in payload and "answer_index" not in payload
    assert generate.validate_item(_two_tier(reason_index=7)) is None


def mastery_partly(score):
    from swe_tutor.engine import mastery

    return mastery.is_partly_right(score)


def test_maths_is_never_asked_as_prose():
    for level in range(1, 5):
        assert "short" not in generate.kinds_for("maths", level)
    assert "short" not in generate.kinds_for("maths", 1, diagnostic=True)
    assert "two_tier" in generate.kinds_for_step("maths", "review", 2)  # quick enough for reviews


def test_optional_rubric_points_dont_count():
    from swe_tutor.llm.schemas import RubricGrade, RubricPoint

    result = RubricGrade(
        score=0.0,
        verdict="partially_correct",
        feedback="",
        rubric_hits=[],
        missing=[],
        points=[
            RubricPoint(point="Explains why the order reverses", met="yes", note=""),
            RubricPoint(point="Optionally gives the computed AB and BA", met="no", note=""),
        ],
        misconceptions=[],
    )
    assert grade.rubric_score(result) == 1.0


def test_the_building_ladder_says_where_you_are(db, graph):
    from swe_tutor.engine import progression

    root = PROJECT_ROOT / "curriculum"
    mastery.infer_known(db, "py-running-code", 3)
    ladder = progression.ladder(db, graph, root)
    assert ladder["coding"]["topics"] >= 1 and ladder["coding"]["make_due"]
    build = ladder["build"]
    assert not build["open"] and build["gate"]["id"] == "py-functions" and build["gate"]["level"] == 3
    assert ladder["path"][0]["key"] == "notes-cli" and ladder["path"][0]["state"] == "available"
    uses = progression.projects_using(root, "tool-shell")
    assert any(p["key"] == "notes-cli" and p["role"] == "uses" for p in uses)
    assert any(p["role"] == "needs" for p in progression.projects_using(root, "agt-coding-with-agents"))


def test_a_topic_at_its_target_can_go_deeper(db, graph):
    mastery.infer_known(db, "py-running-code", 3)
    s = sess.start_focus(db, "py-running-code")
    assert s.state["queue"][0]["level"] == 4  # past the target: L4 Analyse, optional


RUBRIC = [
    "Names git diff --staged",
    "Says it compares the index with the last commit",
    "Says plain git diff shows unstaged changes",
]


def _written(rubric=RUBRIC) -> Item:
    return Item(
        id=5,
        topic_id="tool-git-basics",
        level=2,
        kind="short",
        prompt="Which command, and why?",
        data={"rubric": rubric, "reference_answer": "git diff --staged ...", "explanation": "e"},
    )


def test_written_answers_are_graded_from_numbered_judgements(monkeypatch):
    from swe_tutor.llm.schemas import AskedPoint, StudyGrade

    asked = []

    def judge(purpose, system, prompt, output, **k):
        asked.append((purpose, prompt, output))
        return StudyGrade(
            points=[
                AskedPoint(asked_for="it", met="yes", note="named"),
                AskedPoint(asked_for="it", met="partly", note="vague"),
                AskedPoint(asked_for="it", met="no", note="missing"),
            ],
            misconceptions=[],
            feedback="Close.",
        )

    monkeypatch.setattr(grade.llm, "structured", judge)
    out = grade.grade(_written(), {"text": "git diff --staged, it shows staged stuff"})
    # Half the points is under the partly-right line (mastery.PARTLY_SCORE), so not partly right.
    assert out.score == 0.5 and out.feedback["verdict"] == "incorrect"
    # Stored exactly as before: each point with its text, and the hits and misses.
    assert [p["point"] for p in out.feedback["points"]] == RUBRIC
    assert out.feedback["rubric_hits"] == RUBRIC[:1] and out.feedback["missing"] == RUBRIC[1:]
    purpose, prompt, output = asked[0]
    assert (
        purpose == "grade" and output is StudyGrade and "1. Names git diff --staged" in prompt and "3. Says" in prompt
    )


def test_a_detail_missing_from_a_point_is_still_right(monkeypatch):
    from swe_tutor.llm.schemas import AskedPoint, StudyGrade

    monkeypatch.setattr(
        grade.llm,
        "structured",
        lambda *a, **k: StudyGrade(
            points=[
                AskedPoint(asked_for="it", met="yes", note=""),
                AskedPoint(asked_for="it", met="mostly", note="didn't name the index"),
                AskedPoint(asked_for="it", met="yes", note=""),
            ],
            misconceptions=[],
            feedback="Right.",
        ),
    )
    out = grade.grade(_written(), {"text": "git diff --staged compares staged changes with HEAD"})
    assert out.feedback["verdict"] == "correct"
    # A point mostly met counts as met, and its note still says what was missing.
    assert out.feedback["rubric_hits"] == RUBRIC and out.feedback["missing"] == []
    assert out.feedback["points"][1]["met"] == "mostly"


def test_the_grader_is_told_what_mostly_and_partly_mean():
    from swe_tutor.llm import prompts

    assert '"mostly"' in prompts.GRADER and '"partly"' in prompts.GRADER
    assert "such as" in prompts.GRADER  # examples in a point illustrate it, not all required


def test_judgements_that_dont_match_the_rubric_are_graded_again_in_full(monkeypatch):
    from swe_tutor.llm.schemas import AskedPoint, RubricGrade, RubricPoint, StudyGrade

    calls = []

    def judge(purpose, system, prompt, output, **k):
        calls.append(output)
        if output is StudyGrade:  # two judgements for three points
            return StudyGrade(points=[AskedPoint(asked_for="it", met="yes", note="")] * 2, misconceptions=[], feedback="")
        return RubricGrade(
            score=0,
            verdict="correct",
            feedback="ok",
            rubric_hits=[],
            missing=[],
            misconceptions=[],
            points=[RubricPoint(point=r, met="yes", note="") for r in RUBRIC],
        )

    monkeypatch.setattr(grade.llm, "structured", judge)
    out = grade.grade(_written(), {"text": "an answer"})
    assert calls == [StudyGrade, RubricGrade] and out.score == 1.0


def test_a_rubric_less_answer_uses_the_graders_score(monkeypatch):
    from swe_tutor.llm.schemas import StudyGrade

    monkeypatch.setattr(
        grade.llm, "structured", lambda *a, **k: StudyGrade(points=[], misconceptions=[], feedback="", score=0.9)
    )
    assert grade.grade(_written(rubric=[]), {"text": "an answer"}).score == 0.9


def test_claude_calls_record_how_long_they_took(db):
    import time

    from swe_tutor.db.models import LLMCall
    from swe_tutor.llm.client import llm

    llm._log("grade", "claude-opus-5-5", started=time.perf_counter() - 0.05)
    row = db.query(LLMCall).order_by(LLMCall.id.desc()).first()
    assert row.duration_ms >= 50
