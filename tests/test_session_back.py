"""Going back mid-session: an earlier step, as it was, without answering or grading anything again."""

import copy

from swe_tutor.engine import mastery
from swe_tutor.engine import session as sess


def _to_practice(db, s):
    """Through the pretest (answered wrong) and the lesson, to the first question after it."""
    step = sess.current(db, s)
    assert step["context"] == "pretest"
    sess.submit(db, s, {"choice": 1}, 2, 10_000)
    sess.advance(db, s)
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    return step


def test_you_can_go_back_to_answered_questions_and_lessons_but_not_the_one_on_screen(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["progress"]["past"] == 0
    pretest = _to_practice(db, s)
    on_screen = sess.current(db, s)
    assert on_screen["progress"]["past"] == 2  # the pretest and the lesson
    sess.submit(db, s, {"choice": 1}, 3, 20_000)  # wrong
    assert sess._progress(s)["past"] == 2  # the answered question is still on screen

    first = sess.past_step(db, s, 0)
    assert first["type"] == "item" and first["item"]["id"] == pretest["item"]["id"]
    assert first["result"]["feedback"] == {"verdict": "pretest"}  # still held back: it's asked again
    assert sess.past_step(db, s, 1)["type"] == "lesson" and sess.past_step(db, s, 1)["lesson"]
    assert sess.past_step(db, s, 2) is None and sess.past_step(db, s, -1) is None

    sess.advance(db, s)
    sess.current(db, s)
    missed = sess.past_step(db, s, 2)
    assert missed["item"]["id"] == on_screen["item"]["id"] and missed["response"] == {"choice": 1}
    assert missed["result"]["score"] < mastery.CORRECT_SCORE and missed["result"]["note_prompts"]
    assert missed["count"] == 3 and missed["context"] == on_screen["context"]


def test_looking_back_changes_nothing(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    _to_practice(db, s)
    sess.current(db, s)
    sess.submit(db, s, {"choice": 0}, 3, 20_000)
    sess.advance(db, s)
    sess.current(db, s)
    state = copy.deepcopy(s.state)
    row = db.get(mastery.Mastery, ("py-running-code", 1))
    belief = (row.alpha, row.beta)
    for i in range(sess._progress(s)["past"]):
        sess.past_step(db, s, i)
    assert s.state == state and (row.alpha, row.beta) == belief


def test_a_new_to_me_answer_stays_held_back(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    _to_practice(db, s)
    sess.current(db, s)
    sess.submit(db, s, {}, None, 5_000, unfamiliar=True)
    sess.advance(db, s)
    sess.current(db, s)
    back = sess.past_step(db, s, 2)
    assert not set(sess.REVEAL_KEYS) & set(back["result"]["feedback"])
    assert back["result"]["note_prompts"] == [] and back["response"] == {}


def test_the_phone_may_look_back_too():
    from swe_tutor.capabilities import cloud_allows

    assert cloud_allows("GET", "/api/sessions/12/past/3")
    assert not cloud_allows("POST", "/api/sessions/12/past/3")
