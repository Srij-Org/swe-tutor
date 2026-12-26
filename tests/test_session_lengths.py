"""What each session length means: honest times, 15 minutes for what's due only, and a lesson in every longer one."""

from datetime import UTC, datetime, timedelta

import pytest
from fsrs import Card

from swe_tutor.db.models import ReviewUnit
from swe_tutor.engine import custom, prepare
from swe_tutor.engine import session as sess

TEACHES = {"pretest", "lesson", "try_first", "practice"}


def _due(db, *topics):
    now = datetime.now(UTC)
    for t in topics:
        due = now - timedelta(hours=1)
        db.add(ReviewUnit(topic_id=t, level=1, due=due, last_review=now - timedelta(days=2), reps=1, card=Card(due=due).to_dict()))
    db.flush()


def _types(steps):
    return {st["type"] for st in steps}


def test_a_level_costs_the_same_wherever_its_time_is_worked_out(db):
    for level in (1, 2, 5):
        assert sess.plan_minutes(sess.topic_block(db, "tool-shell", level)) == custom.level_minutes(level)
    assert custom.level_minutes(2) >= 25  # the lesson's checks and the practice a level really takes


def test_a_lesson_already_laid_out_counts_what_is_left_of_it(db, graph, fake_llm):
    s = sess.start_daily(db, minutes=30)
    whole = sess.minutes_left(s)
    assert whole == round(custom.level_minutes(1))
    block = {"topic_id": "tool-shell", "level": 1}
    s.state = {**s.state, "current": {"type": "lesson", **block, "part": 0}, "queue": [
        {"type": "check", **block, "part": 0}, {"type": "practice", **block}]}
    assert sess.minutes_left(s) < whole / 2


def test_fifteen_minutes_is_what_is_due_and_never_a_lesson(db, graph):
    _due(db, "tool-shell")
    steps = sess.plan_daily(db, graph, minutes=15)
    assert steps and not _types(steps) & TEACHES


def test_fifteen_minutes_with_nothing_due_is_a_half_hour(db, graph):
    assert sess.plan_daily(db, graph, minutes=15) == sess.plan_daily(db, graph, minutes=30)
    assert "lesson" in _types(sess.plan_daily(db, graph, minutes=15))


def test_keep_going_teaches_even_with_reviews_due(db, graph):
    _due(db, "tool-shell")
    assert "lesson" in _types(sess.plan_daily(db, graph, minutes=15, coding=False, teach=True))


@pytest.mark.parametrize("minutes", [30, 45])
def test_a_longer_session_teaches_and_keeps_the_reviews_most_at_risk(minutes):
    retests = [{"type": "retest", "topic_id": f"m{i}", "level": 1, "of": i} for i in range(5)]
    reviews = [{"type": "review", "topic_id": f"r{i}", "level": 1} for i in range(12)]
    coding = [{"type": "coding", "topic_id": "c", "level": 2, "stage": s} for s in ("predict", "modify", "make")]
    block = [{"type": t, "topic_id": "a", "level": 2} for t in ("lesson", "practice", "practice", "practice")]
    kept = sess.fit_to_minutes([*reviews[:4], *block, *coding, *retests, *reviews[4:]], minutes)
    assert [st for st in kept if st in block] == block
    assert all(st in kept for st in [*reviews[: sess.LEAD_REVIEWS], *retests, coding[0]])


def test_the_estimate_is_of_the_length_you_chose(db):
    def of(**kw):
        return prepare.status(**kw)["minutes"]

    db.commit()
    assert of(minutes=30) == round(custom.level_minutes(1)) < of()


def test_it_says_when_a_quarter_hour_has_something_to_ask(db):
    db.commit()
    assert prepare.status(minutes=15)["quick"] is False
    _due(db, "tool-shell")
    db.commit()
    assert prepare.status(minutes=45)["quick"] is True


def test_a_review_pulled_forward_is_not_due():
    pulled = {"type": "review", "topic_id": "r", "level": 1, "pulled_forward": True}
    assert not sess.any_due([pulled]) and sess.any_due([pulled, {"type": "review", "topic_id": "s", "level": 1}])
