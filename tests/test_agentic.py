"""AI-native engineering: the track, prompt problems, delegating to an agent (hand-first, then a
change made yourself), and the labs project."""

import pytest

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import Item, StudySession, Topic
from swe_tutor.engine import mastery, project_path
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import compute_frontier
from swe_tutor.llm import generate, grade, prompt_runner
from swe_tutor.llm.schemas import GeneratedItem, PromptCase

TICKETS = [("I was charged twice", "billing", True), ("App crashes on upload", "bug", True),
           ("Refund my last invoice", "billing", False), ("Please add dark mode", "feature", False),
           ("Login button does nothing", "bug", False), ("Card declined but money taken", "billing", False),
           ("Export to CSV would help", "feature", False), ("Search returns nothing ever", "bug", False)]


def _fake_model(monkeypatch, reply):
    """The model's reply to (prompt, input), standing in for Claude."""
    monkeypatch.setattr(prompt_runner, "run_one", lambda prompt, text, topic: reply(prompt, text))


def _labeller(prompt, text):
    if "label only" not in prompt:
        return "This looks like a billing question."  # a careless prompt gets chatty replies
    return next(label for inp, label, _ in TICKETS if inp == text)


def _prompt_item(**kw) -> GeneratedItem:
    spec = {"kind": "prompt", "difficulty": 2, "prompt": "Classify support tickets as billing, bug or feature.",
            "choices": [], "answer_index": -1, "expected_output": "", "parsons_lines": [], "starter_code": "",
            "tests": "", "rubric": [], "explanation": "", "concepts": [], "check": "label",
            "reference_answer": "Classify the ticket as billing, bug or feature. Reply with the label only.",
            "cases": [PromptCase(input=i, expected=e, visible=v) for i, e, v in TICKETS]}
    return GeneratedItem(**{**spec, **kw})


def test_checks_are_mechanical():
    assert prompt_runner.check("label", ' "Billing." ', "billing")
    assert not prompt_runner.check("label", "It's billing", "billing")
    assert prompt_runner.check("json", '```json\n{"name": "Ada", "age": 36, "x": 1}\n```', '{"name": "ada", "age": 36}')
    assert not prompt_runner.check("json", "not json", '{"a": 1}')
    assert prompt_runner.check("contains", "Total: 42 EUR on 3 May", "42 | eur")
    assert prompt_runner.check("regex", " 2026-10-21 ", r"\d{4}-\d{2}-\d{2}")


def test_prompt_problem_is_kept_only_if_its_reference_works(monkeypatch):
    _fake_model(monkeypatch, _labeller)
    assert generate.validate_item(_prompt_item()) is not None
    assert generate.validate_item(_prompt_item(reference_answer="Classify it.")) is None  # chatty: fails
    one_label = [PromptCase(input=f"t{i}", expected="bug", visible=i < 2) for i in range(8)]
    assert generate.validate_item(_prompt_item(cases=one_label)) is None  # "say bug" would pass


def test_prompt_problem_grades_on_hidden_cases_and_shows_examples_only(monkeypatch):
    _fake_model(monkeypatch, _labeller)
    item = generate._to_row("agt-prompting", 3, _prompt_item(), "test")
    good = grade.grade(item, {"text": "Classify as billing, bug or feature. Reply with the label only."})
    assert good.score == 1.0 and good.feedback["total"] == 6  # the hidden ones
    weak = grade.grade(item, {"text": "Classify this ticket."})
    assert weak.score < 0.5 and not all(r["passed"] for r in weak.feedback["prompt_results"])
    payload = sess.item_payload(item)
    assert len(payload["examples"]) == 2 and "cases" not in payload and payload["check"] == "label"


SPEC_TESTS = "from solution import *\n\ndef test_dedupe():\n    assert dedupe([3, 1, 3, 2, 1]) == [3, 1, 2]\n\n" \
             "def test_empty():\n    assert dedupe([]) == []\n"
GOOD = "def dedupe(items):\n    seen, out = set(), []\n    for x in items:\n        if x not in seen:\n" \
       "            seen.add(x)\n            out.append(x)\n    return out\n"


def test_delegating_is_judged_by_the_tests(monkeypatch):
    monkeypatch.setattr(prompt_runner, "implement", lambda spec, topic: GOOD if "first-seen order" in spec else
                        "def dedupe(items):\n    return sorted(set(items))\n")
    g = GeneratedItem(kind="delegate", difficulty=2, prompt="Get an agent to write dedupe(items).", choices=[],
                      answer_index=-1, expected_output="", parsons_lines=[], starter_code="def dedupe(items): ...",
                      tests=SPEC_TESTS, reference_answer="Remove duplicates, keeping first-seen order.", rubric=[],
                      explanation="", concepts=[])
    assert generate.validate_item(g) is not None
    item = generate._to_row("py-lists", 3, g, "test")
    assert grade.grade(item, {"text": "Remove duplicates, keeping first-seen order."}).score == 1.0
    vague = grade.grade(item, {"text": "Remove duplicates."})
    assert vague.score < 1.0 and "sorted" in vague.feedback["agent_code"]


def test_delegate_only_once_the_level_below_was_learned_by_hand():
    for level in (1, 2):
        assert "delegate" not in generate.kinds_for("python", level)
    assert "delegate" in generate.kinds_for("python", 3)
    assert "delegate" not in generate.kinds_for_step("python", "review", 3)  # not a quick review either


def test_after_delegating_you_change_it_yourself(db, graph):
    s = StudySession(kind="focus", state={"queue": [{"type": "practice", "topic_id": "py-lists", "level": 3}],
                                          "current": None, "history": []})
    db.add(s)
    db.flush()
    sess._change_it_yourself(s, "py-lists", 3)
    first = s.state["queue"][0]
    assert first["type"] == "coding" and first["kinds"] == ["modify"] and first["after_delegate"]


def test_the_agentic_track_is_on_the_frontier_from_the_start(db, graph):
    assert graph.topics["agt-how-llms-behave"].track_id == "agentic"
    frontier = {f.topic_id for f in compute_frontier(graph, {})}
    assert "agt-how-llms-behave" in frontier
    assert "agt-coding-with-agents" not in frontier  # needs prompting first
    assert "tool-ai-assistants" not in graph.topics  # moved into the track


def test_removed_topics_leave_the_database_unless_studied(db):
    from swe_tutor.curriculum.loader import load_curriculum

    db.add_all([Topic(id="gone-unused", track_id="tooling", name="Gone", summary="", levels={}, key_concepts=[],
                      target_level=3, order_index=99),
                Topic(id="gone-studied", track_id="tooling", name="Gone 2", summary="", levels={}, key_concepts=[],
                      target_level=3, order_index=99)])
    db.flush()
    mastery.record_direct(db, "gone-studied", 1, mastery.Evidence(1.0, 2.0))
    from swe_tutor.db.models import Prerequisite

    db.add(Prerequisite(topic_id="gone-unused", prereq_id="py-loops", required_level=2, weight=0.5))  # still linked
    db.flush()
    load_curriculum(db, PROJECT_ROOT / "curriculum")
    assert db.get(Topic, "gone-unused") is None and db.get(Topic, "gone-studied") is not None


def test_the_labs_project_follows_the_first_project(db, graph):
    root = PROJECT_ROOT / "curriculum"
    states = {p["key"]: p for p in project_path.path_status(db, graph, root)}
    lab = states["ai-workflow"]
    assert lab["state"] == "locked" and lab["after"] == states["notes-cli"]["title"]
    assert any(m["id"] == "agt-coding-with-agents" for m in lab["missing"])


@pytest.mark.parametrize("kind", ["prompt", "delegate"])
def test_new_kinds_are_listed_everywhere_they_need_to_be(kind):
    from swe_tutor.llm.schemas import ItemKind

    assert kind in ItemKind.__args__ and kind in grade.AUTO_KINDS and kind in sess.EXPECTED_SECONDS
    assert kind in sess.TESTOUT_SKIP_KINDS  # too long for a quick test out


def test_writing_check_items_never_leak(db):
    item = Item(topic_id="agt-prompting", level=3, kind="prompt", prompt="Q",
                data={"cases": [{"input": "a", "expected": "x", "visible": False}], "reference_answer": "secret"})
    payload = sess.item_payload(item)
    assert "secret" not in str(payload) and payload["examples"] == []


def test_a_delegate_task_the_question_alone_solves_is_dropped(monkeypatch):
    monkeypatch.setattr(prompt_runner, "implement", lambda spec, topic: GOOD)  # any spec, even none, works
    g = GeneratedItem(kind="delegate", difficulty=2, prompt="Write dedupe(items).", choices=[], answer_index=-1,
                      expected_output="", parsons_lines=[], starter_code="", tests=SPEC_TESTS,
                      reference_answer="Remove duplicates, keeping first-seen order.", rubric=[], explanation="",
                      concepts=[])
    assert generate.validate_item(g) is None
