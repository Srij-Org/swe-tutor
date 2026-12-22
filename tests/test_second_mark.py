"""An answer just short of right is marked twice, and its mark is the average: one reading's slip shouldn't decide
it. The second marker isn't told it's the second, or what the first one gave."""

import pytest

from swe_tutor.db.models import Attempt, Item, Mastery
from swe_tutor.engine import mastery
from swe_tutor.engine import session as sess
from swe_tutor.llm import grade
from swe_tutor.llm.client import LLMError
from swe_tutor.llm.schemas import AskedPoint, StudyGrade

TOPIC = "py-conditionals"
RUBRIC = ["a", "b"]


@pytest.fixture
def marker(monkeypatch):
    """Claude, giving these points' judgements in turn. Returns (what it says, what it was asked)."""
    says, asked = [], []

    def structured(purpose, system, prompt, output, **kw):
        asked.append((purpose, system, prompt))
        met = says.pop(0)
        if isinstance(met, Exception):
            raise met
        points = [AskedPoint(asked_for="it", met=m, note="n") for m in met.split()]
        return StudyGrade(points=points, misconceptions=[], feedback=met)

    monkeypatch.setattr(grade.llm, "structured", structured)
    return says, asked


def _marked(marker, *says, kind="short", level=2, answer="my answer"):
    marker[0].extend(says)
    item = Item(topic_id=TOPIC, level=level, kind=kind, prompt="Q", model="t", data={"rubric": RUBRIC, "reference_answer": "r"})
    return grade.second_mark(item, {"text": answer}, grade.grade(item, {"text": answer}))


def test_a_near_miss_is_marked_again_blind_and_averaged(marker):
    out = _marked(marker, "yes partly", "yes yes")
    assert out.score == 0.875 and out.graded_by == "claude"
    assert out.feedback["marks"] == [0.75, 1.0] and out.feedback["verdict"] == "correct"
    assert out.feedback["feedback"] == "yes yes" and out.feedback["missing"] == []  # right: why it's right
    first, second = marker[1]
    assert (first[0], second[0]) == ("grade", "grade_deep") and first[1:] == second[1:]


def test_an_average_still_short_of_right_shows_what_was_missing(marker):
    out = _marked(marker, "yes partly", "partly partly")  # it can go down too
    assert out.score == 0.625 and out.feedback["verdict"] == "partially_correct"
    assert out.feedback["marks"] == [0.75, 0.5] and out.feedback["feedback"] == "partly partly"
    out = _marked(marker, "yes partly", "mostly partly")
    assert out.score < mastery.CORRECT_SCORE and out.feedback["feedback"] == "mostly partly"


@pytest.mark.parametrize("met", ["yes mostly", "yes no", "partly partly"])
def test_a_clear_mark_is_given_once(marker, met):
    assert "marks" not in _marked(marker, met).feedback and len(marker[1]) == 1


def test_the_first_mark_stands_when_a_second_cant_be_had(marker):
    out = _marked(marker, "yes partly", LLMError("usage limit"))
    assert out.score == 0.75 and "marks" not in out.feedback and out.feedback["feedback"] == "yes partly"


def test_only_a_written_answer_marked_whole_by_claude_is_marked_twice(marker):
    item = Item(topic_id=TOPIC, level=2, kind="debug", prompt="Q", model="t", data={"rubric": RUBRIC})
    for first, kind in ((grade.Outcome(0.75, "auto"), "code"), (grade.Outcome(0.7, "claude"), "debug")):
        item.kind = kind
        assert grade.second_mark(item, {"text": "x"}, first) is first
    assert marker[1] == []


def _answer(db, step_type):
    s = sess.start_focus(db, TOPIC)
    s.state = {**s.state, "queue": [{"type": step_type, "topic_id": TOPIC, "level": 1}], "current": None}
    sess.current(db, s)
    item = db.get(Item, s.state["current"]["item_id"])
    item.kind, item.data = "short", {**item.data, "rubric": RUBRIC, "reference_answer": "r"}
    return sess.submit(db, s, {"text": "my answer"}, 3, 20_000)


def test_an_answer_in_a_session_counts_at_the_average(db, graph, fake_llm, marker):
    marker[0].extend(["yes partly", "yes yes"])
    result = _answer(db, "practice")
    assert result["score"] == 0.875 and result["feedback"]["marks"] == [0.75, 1.0]
    assert db.get(Attempt, result["attempt_id"]).score == 0.875
    assert db.get(Mastery, (TOPIC, 1)).streak == 1  # right, not partly right


def test_a_question_before_its_lesson_is_marked_once(db, graph, fake_llm, marker):
    marker[0].extend(["yes partly"])
    result = _answer(db, "pretest")  # its mark is held back and never counts
    assert db.get(Attempt, result["attempt_id"]).score == 0.75 and len(marker[1]) == 1
