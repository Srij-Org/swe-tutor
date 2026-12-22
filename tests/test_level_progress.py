"""The countdown shown while studying: about how many more right answers a level needs, and the
rest of the session summed up ("what's next")."""

from datetime import UTC, datetime, timedelta

import pytest

from swe_tutor.db.models import Mastery, StudySession
from swe_tutor.engine import mastery
from swe_tutor.engine import session as sess
from swe_tutor.engine.mastery import Evidence, right_to_learn


def _row(alpha=1.0, beta=1.0, streak=0, produced=False, provisional_since=None):
    return Mastery(
        topic_id="t",
        level=2,
        alpha=alpha,
        beta=beta,
        direct_attempts=0,
        streak=streak,
        inferred=False,
        lapsed=False,
        produced=produced,
        provisional_since=provisional_since,
    )


def test_a_fresh_level_needs_two_right_answers_not_three():
    assert right_to_learn(None, 1) == {"level": 1, "needed": 2, "streak": 0, "concepts_left": 0, "gate": None}
    assert right_to_learn(_row(), 2)["needed"] == 2


def test_one_right_answer_leaves_one():
    assert right_to_learn(_row(alpha=3.0, streak=1), 2)["needed"] == 1


def test_a_miss_raises_the_count():
    after_miss = _row(alpha=1.0, beta=3.0, streak=0)
    assert right_to_learn(after_miss, 2)["needed"] == 3  # the streak route: three in a row


def test_two_in_a_row_need_one_more_even_with_a_weak_belief():
    weak = _row(alpha=5.0, beta=7.0, streak=2)
    assert right_to_learn(weak, 2) == {"level": 2, "needed": 1, "streak": 2, "concepts_left": 0, "gate": None}


def test_a_learned_level_says_so():
    assert right_to_learn(_row(alpha=9.0, beta=1.0), 2) == {"level": 2, "learned": True}


def test_gates_say_what_else_is_needed():
    assert right_to_learn(_row(), 2, needs=mastery.Gate(written=True))["gate"] == "written"
    assert right_to_learn(_row(produced=True), 2, needs=mastery.Gate(written=True))["gate"] is None
    assert right_to_learn(_row(), 2, waits=True)["gate"] == "later_day"


def test_a_hard_level_learned_today_waits_for_a_later_day():
    today = right_to_learn(_row(alpha=9.0, beta=1.0, provisional_since=datetime.now(UTC)), 2)
    assert today["needed"] == 0 and today["gate"] == "later_day"
    later = right_to_learn(_row(alpha=9.0, beta=1.0, provisional_since=datetime.now(UTC) - timedelta(days=2)), 2)
    assert later["needed"] == 1 and later["gate"] is None


@pytest.mark.parametrize(
    "history", [[], [1.0], [0.0], [0.0, 0.0], [1.0, 0.0], [0.7, 1.0], [0.0, 1.0, 1.0], [1.0] * 6 + [0.0, 0.0]]
)
def test_the_countdown_matches_the_rule_it_counts_down_to(db, history):
    """Driving record_direct with clean right answers learns the level after exactly the number
    right_to_learn gave: the two can't drift apart."""
    for score in history:
        mastery.record_direct(db, "py-running-code", 1, Evidence(score, mastery.DIRECT_WEIGHT))
    row = db.get(Mastery, ("py-running-code", 1))
    told = right_to_learn(row, 1)
    if told.get("learned"):
        assert mastery.is_mastered(row)
        return
    for k in range(1, told["needed"] + 1):
        assert not mastery.is_mastered(row), f"learned after {k - 1}, countdown said {told['needed']}"
        row = mastery.record_direct(db, "py-running-code", 1, Evidence(1.0, mastery.DIRECT_WEIGHT))
    assert mastery.is_mastered(row)


def _to_practice(db, s):
    """Past a new topic's question-before-the-lesson and its lesson."""
    step = sess.current(db, s)
    assert step["context"] == "pretest"
    sess.submit(db, s, {"choice": 1}, 2, 10_000)
    sess.advance(db, s)
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    return sess.current(db, s)


def test_the_step_and_the_answer_carry_the_countdown_and_what_s_next(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    first = sess.current(db, s)
    assert first["progress"]["level"] is None  # the question before the lesson moves nothing
    step = _to_practice(db, s)
    assert step["progress"]["level"]["needed"] == 2
    result = sess.submit(db, s, {"choice": 0}, 3, 20_000)
    assert result["progress"]["level"]["needed"] == 1  # recounted after the answer


def test_a_miss_shows_a_retry_coming(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    _to_practice(db, s)
    result = sess.submit(db, s, {"choice": 1}, 3, 20_000)
    assert result["progress"]["level"]["needed"] >= 2
    assert any(b["kind"] == "retry" and b["topic_id"] == "py-running-code" for b in result["progress"]["outlook"])


def test_learning_the_level_drops_its_practice_from_what_s_next(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    _to_practice(db, s)
    sess.submit(db, s, {"choice": 0}, 3, 20_000)
    sess.advance(db, s)
    result = sess.submit(db, s, {"choice": 0}, 3, 20_000)
    assert result["newly_mastered"] and result["progress"]["level"] == {"level": 1, "learned": True}
    assert not any(
        b["topic_id"] == "py-running-code" and b["level"] == 1 and b["kind"] in ("new", "practice")
        for b in result["progress"]["outlook"]
    )


def test_reviews_in_a_row_are_one_block(db, graph):
    s = StudySession(
        kind="daily",
        state={
            "queue": [
                {"type": "review", "topic_id": "py-running-code", "level": 1},
                {"type": "recall", "topic_id": "py-strings", "level": 1},
                {"type": "pretest", "topic_id": "py-strings", "level": 2},
                {"type": "lesson", "topic_id": "py-strings", "level": 2},
                {"type": "practice", "topic_id": "py-strings", "level": 2},
                {"type": "practice", "topic_id": "py-strings", "level": 2},
                {"type": "retest", "topic_id": "py-running-code", "level": 1},
            ],
            "current": None,
            "history": [],
        },
    )
    blocks = sess.outlook(db, graph, s)
    assert [b["kind"] for b in blocks] == ["review", "new", "retry"]
    assert blocks[0]["questions"] == 2 and blocks[0]["topic_id"] is None
    assert blocks[1]["questions"] == 3 and blocks[1]["lesson"] and blocks[1]["name"]


def test_a_slow_right_answer_counts_as_much_as_a_fast_one(db, graph, fake_llm):
    """Taking your time isn't a weaker right answer: the level moves as far as for a quick one."""
    s = sess.start_focus(db, "py-running-code")
    step = _to_practice(db, s)
    before = db.get(Mastery, ("py-running-code", 1))
    alpha = before.alpha if before else 1.0
    sess.submit(db, s, {"choice": 0}, 3, 60 * 60_000)  # an hour on a one-minute question
    full = mastery.attempt_evidence(1.0, confidence=3, context=step["context"]).weight
    assert db.get(Mastery, ("py-running-code", 1)).alpha == pytest.approx(alpha + full)
