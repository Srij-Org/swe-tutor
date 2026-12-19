"""Leaving a session while an answer's marks are on screen, then coming back: the question is shown as
you left it (your answer and its marks), never blank to answer again."""

from swe_tutor.engine import session as sess


def _answer(db, **kwargs):
    s = sess.start_focus(db, "py-running-code")
    practice = {"type": "practice", "topic_id": "py-running-code", "level": 1}
    s.state = {**s.state, "queue": [dict(practice), dict(practice)], "current": None}
    shown = sess.current(db, s)
    assert shown["type"] == "item" and shown["answer"] is None
    result = sess.submit(db, s, {"choice": 1}, 3, 20_000, **kwargs)
    sess.keep_reply(s, result)
    return s, result


def test_coming_back_to_a_marked_question_shows_your_answer_and_its_marks(db, graph, fake_llm):
    s, result = _answer(db)
    shown = sess.current(db, s)
    assert shown["item"]["id"] == result["item_id"]
    assert shown["answer"]["response"] == {"choice": 1}
    assert shown["answer"]["result"]["attempt_id"] == result["attempt_id"]
    assert shown["answer"]["result"]["feedback"]["correct_choice"] == 0

    moved_on = sess.advance(db, s)
    assert moved_on["type"] != "item" or moved_on["answer"] is None  # the next question is blank


def test_a_question_new_to_you_still_holds_its_answer_back(db, graph, fake_llm):
    s, _ = _answer(db, unfamiliar=True)
    answer = sess.current(db, s)["answer"]
    assert answer["response"] == {}
    assert answer["result"]["feedback"]["unfamiliar"]
    assert not set(sess.REVEAL_KEYS) & set(answer["result"]["feedback"])
