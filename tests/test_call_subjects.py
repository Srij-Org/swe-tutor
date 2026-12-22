"""Every Claude call about a topic names it (`topic=`, llm/client.py), so its cost counts for that topic's
subject and its prompt has that subject's wording. Outside a request nothing else says whose a call is: the
checks on what's written ahead counted for no subject, and were worded as software engineering's."""

import ast
from types import SimpleNamespace

import pytest
from sqlalchemy import select
from test_own_questions import question
from test_practice_kinds import _item

from swe_tutor import scope
from swe_tutor.api import learn
from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import Attempt, Item, JobApplication, Lesson, LLMCall
from swe_tutor.engine import interview, misconceptions, own_questions, prepare
from swe_tutor.llm import generate, grade, quality, resources
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import (
    CodeNotes,
    InterviewBatch,
    ItemBatch,
    KeyCheck,
    MisconceptionMatches,
    NumericSolution,
    OwnQuestion,
    ResourceList,
    RubricCheck,
    RubricRepair,
)

# Where Claude is asked something with no topic named. Anywhere else says which topic it's about.
NO_TOPIC = {
    # About no one topic.
    "llm/subject_builder.py build",  # (a subject that isn't there yet)
    "llm/curriculum_research.py research",
    "llm/interview_research.py research",
    "llm/projects.py propose",
    "llm/projects.py review_milestone",
    "llm/lesson_suggestions.py check",
    "llm/lesson_suggestions.py ask",
    "llm/lesson_suggestions.py extend",
    # Software engineering's own, asked only from its pages: the request says the subject.
    "llm/codebase_topup.py write",
    "llm/interview.py write_breakdown",
    "llm/interview.py pick_followup",
    "llm/interview.py grade_interview",
    "llm/interview.py grade_ai_round",
    "engine/leetcode.py submit_solution",
}
ASKS = {f"llm.{way}" for way in ("structured", "text", "stream", "batch_params")}
CHECKS = {"validate_item", "generate.validate_item"}  # asks too, unless offline


def test_only_these_calls_name_no_topic():
    """Forgetting it breaks nothing you'd see: a subject's spending just comes out too low."""
    src, silent = PROJECT_ROOT / "src" / "swe_tutor", set()
    for path in src.rglob("*.py"):
        for outer in ast.parse(path.read_text(encoding="utf-8")).body:
            for call in (n for n in ast.walk(outer) if isinstance(n, ast.Call)):
                called, given = ast.unparse(call.func), {k.arg: ast.unparse(k.value) for k in call.keywords}
                asks = called in ASKS or (called in CHECKS and given.get("offline") != "True")
                if asks and "topic" not in given:
                    silent.add(f"{path.relative_to(src).as_posix()} {getattr(outer, 'name', '')}")
    assert silent == NO_TOPIC


@pytest.fixture
def claude(monkeypatch):
    """Claude's API, giving `replies` in turn (a string is plain text). Returns the system prompts it was sent."""

    def answering(replies: list) -> list[str]:
        left, told = list(replies), []

        def reply(model, system, **_):
            told.append(system[0]["text"])
            got = left.pop(0)
            return SimpleNamespace(model=model, stop_reason="end_turn", usage=None, parsed_output=got,
                                   content=[SimpleNamespace(type="text", text=got)])

        messages = SimpleNamespace(parse=reply, create=reply)
        monkeypatch.setattr(llm, "_client", SimpleNamespace(beta=SimpleNamespace(messages=messages)))
        return told

    return answering


def new_questions(db, graph):
    generate.store_items(db, "psy-science", 1, ["mcq", "two_tier", "short"], ItemBatch(items=[
        _item(kind="mcq", choices=["one", "two"], answer_index=0),
        _item(kind="two_tier", choices=["one", "two"], answer_index=0, reasons=["this", "that"], reason_index=0),
        _item(rubric=["an explanation"], key_concept="empiricism")]), "m")


def wrong_ideas(db, graph):
    for idea in ("a theory is a guess", "a theory is only an opinion"):  # nothing is kept yet to compare the first with
        item = Item(topic_id="psy-science", level=1, kind="short", prompt="What is a theory?", data={})
        db.add(item)
        db.flush()
        answer = Attempt(item_id=item.id, context="practice", response={}, score=0.3, feedback={"misconceptions": [idea]})
        db.add(answer)
        db.flush()
        misconceptions.record(db, graph, [answer])


def an_old_lessons_code(db, graph):
    parts = [{"skill": "s", "explanation_md": "```python\nprint(1)\n```", "item_ids": []}]
    lesson = Lesson(topic_id="psy-science", level=1, style="worked", content={"title": "t", "parts": parts})
    db.add(lesson)
    db.commit()
    prepare.explain_later(lesson.id)
    prepare.preparer.drain()


def resources_for_a_topic(db, graph):
    resources.find_resources(db, graph, "psy-science", 1)


def an_answer_key_that_contradicts_itself(db, graph):
    data = {"expected_output": "5", "reference_answer": "2 + 2 = 4"}
    grade.grade(Item(topic_id="psy-science", level=1, kind="numeric", prompt="What is 2 + 2?", data=data), {"text": "4"})


def a_prompt_tried_then_marked(db, graph):
    cases = [{"input": "It crashes", "expected": "bug", "visible": True}, {"input": "Charged twice", "expected": "billing"}]
    item = Item(topic_id="agt-prompting", level=3, kind="prompt", prompt="Sort tickets.", data={"check": "label", "cases": cases})
    db.add(item)
    db.flush()
    with scope.use("swe"):  # even in a request: the cases run in threads of their own, which don't know its subject
        learn.run_prompt(learn.PromptBody(item_id=item.id, prompt="Reply with the label only."), db)
        grade.grade(item, {"text": "Reply with the label only."})


def a_task_given_to_an_agent(db, graph):
    tests = "from solution import *\n\ndef test_it():\n    assert one() == 1\n"
    item = Item(topic_id="agt-coding-with-agents", level=3, kind="delegate", prompt="Specify it.", data={"tests": tests})
    assert grade.grade(item, {"text": "one() returns 1"}).score == 1.0


def interview_questions(db, graph):
    app = JobApplication(company="Acme", role="Engineer", profile={}, state={}, debriefs=[])
    db.add(app)
    db.flush()
    slot = {"application_id": app.id, "round": "knowledge", "topic_id": "be-api-design", "level": 2}
    interview.write_for_slot(db, graph, slot)


def a_question_you_pasted_in(db, graph):
    [entry] = own_questions.add(db, [{"original": "Tell me about a conflict.", "round": "knowledge"}], "now")
    db.commit()
    own_questions.prepare_one(entry["id"])


QUIZ = question("Which of these can be repeated safely?", "mcq", choices=["PUT", "POST"], answer_index=0)
DECLINED = OwnQuestion(behavioural=True, tidied="", topic_id="", ml=False, items=[])


@pytest.mark.parametrize(("job", "replies", "subject", "purposes"), [
    (new_questions, [*[KeyCheck(answer="none")] * 4, RubricCheck(unasked=[1]), RubricRepair(unasked=[])], "psychology",
     [*["check_key", "check_key_confirm"] * 2, "check_rubric", "check_rubric_confirm"]),
    (wrong_ideas, [MisconceptionMatches(matches=[])], "psychology", ["misconception_match"]),
    (an_old_lessons_code, [CodeNotes(notes=["Prints 1."])], "psychology", ["code_notes"]),
    (resources_for_a_topic, ["A list.", ResourceList(resources=[])], "psychology", ["resources", "resources_extract"]),
    (an_answer_key_that_contradicts_itself, [NumericSolution(answer="4")], "psychology", ["grade_deep"]),
    (a_prompt_tried_then_marked, ["bug", "billing"], "swe", ["run_learner_prompt", "run_learner_prompt"]),
    (a_task_given_to_an_agent, ["```python\ndef one():\n    return 1\n```"], "swe", ["delegate_impl"]),
    (interview_questions, [InterviewBatch(items=[QUIZ]), KeyCheck(answer="none"), KeyCheck(answer="none")], "swe",
     ["interview_write", "check_key", "check_key_confirm"]),
    (a_question_you_pasted_in, [DECLINED], "swe", ["interview_own"]),
])
def test_a_call_about_a_topic_is_its_subjects(db, graph, claude, monkeypatch, job, replies, subject, purposes):
    monkeypatch.setattr(generate, "CHECK_KEYS", True)
    monkeypatch.setattr(quality, "CHECK", True)
    told = claude(replies)
    job(db, graph)
    calls = db.execute(select(LLMCall.purpose, LLMCall.subject_id).order_by(LLMCall.id))
    assert [tuple(c) for c in calls] == [(p, subject) for p in purposes]
    assert subject == "swe" or not any("software" in t for t in told)
