"""Break it down (engine/interview.py break_down): a design question you're stuck on, asked as a few
small questions on the section you're on, then the question again with your draft; the small
questions stay in that application's drill."""

import pytest
from test_interview_ramp import answer, content, marker, queued, teach_everything  # noqa: F401
from test_key_terms import current_item, gamma, until_design  # noqa: F401

from swe_tutor.engine import interview
from swe_tutor.engine import session as study


@pytest.fixture
def stuck(db, gamma, marker):  # noqa: F811
    """A Gamma drill on its design question's requirements section (rung 1)."""
    teach_everything(db)
    s = interview.start_drill(db, gamma)
    until_design(db, s)
    return s, current_item(db, s)


def test_breaking_down_asks_small_questions_on_the_section_then_the_question_again(db, stuck, marker):  # noqa: F811
    s, design = stuck
    step = interview.break_down(db, s, {"text": "half an answer"})

    assert marker.calls[-1] == "interview_breakdown"
    request = marker.requests[-1]
    assert "requirements" in request.lower() and "Model answer 0" in request and design.prompt in request
    small = current_item(db, s)
    assert small.application_id == design.application_id and small.data["interview"]["round"] == "knowledge"
    assert small.data["interview"]["breakdown_of"] == design.id
    assert step["interview"]["breakdown"] == "Requirements"
    # The other small question, then the design question with your draft.
    after = [st for st in queued(s) if st["type"] == "interview"][:2]
    assert after[0]["breakdown"] == design.id
    assert after[1]["item_id"] == design.id and after[1]["held_answer"] == {"text": "half an answer"}

    marker.met = lambda point: "no"
    answer(db, s)
    assert not any(st["type"] == "lesson" for st in queued(s))  # a missed small question queues no lesson
    marker.met = lambda point: "yes"
    answer(db, s)
    back = study.current(db, s)
    assert current_item(db, s).id == design.id
    assert back["step"]["held_answer"] == {"text": "half an answer"} and back["step"]["broken_down"]


def test_breaking_down_again_asks_the_ones_not_got_before_writing_more(db, stuck, marker):  # noqa: F811
    s, design = stuck
    interview.break_down(db, s, {})
    first = current_item(db, s).id
    marker.met = lambda point: "no"
    answer(db, s)  # the first is missed
    marker.met = lambda point: "yes"
    answer(db, s)  # the second is got

    calls = len(marker.calls)
    interview.break_down(db, s, {})
    assert current_item(db, s).id == first and "interview_breakdown" not in marker.calls[calls:]
    answer(db, s)  # now got too

    interview.break_down(db, s, {})
    assert marker.calls[-1] == "interview_breakdown"  # all got: new ones, avoiding the old
    assert "Written question" in marker.requests[-1].split("already asked", 1)[1]


def test_only_a_design_question_you_havent_answered_can_be_broken_down(db, gamma, marker):  # noqa: F811
    teach_everything(db)
    s = interview.start_drill(db, gamma)
    study.current(db, s)  # a key-term check (knowledge)
    with pytest.raises(interview.CantBreakDown):
        interview.break_down(db, s, {})
