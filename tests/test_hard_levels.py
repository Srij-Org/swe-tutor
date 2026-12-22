"""Hard levels (engine/hard.py): a level not learned after many answers, or one that keeps lapsing,
ramps more slowly: it's re-taught after one bad day, in smaller steps, counts as learned only once
it's right again on a later day, gets an early first review, and takes at most one block a session."""

from datetime import UTC, datetime, timedelta

from swe_tutor.db.models import Attempt, Item, Mastery, ReviewLog, StudySession
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import hard, mastery, pace, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import FrontierItem
from swe_tutor.llm import generate

NOW = datetime(2026, 12, 1, 12, tzinfo=UTC)
W = mastery.DIRECT_WEIGHT


def _belief(db, topic, level, alpha, beta, answers):
    row = mastery.get_or_create(db, topic, level)
    row.alpha, row.beta, row.direct_attempts = alpha, beta, answers
    db.flush()
    return row


def _lapse(db, topic, level, n):
    for i in range(n):
        db.add(ReviewLog(topic_id=topic, level=level, rating=1, implicit=False, reviewed_at=NOW - timedelta(days=i)))
    db.flush()


# ---------------------------------------------------------------- what's hard


def test_many_answers_without_learning_a_level_make_it_hard(db):
    _belief(db, "tool-shell", 3, 7.0, 4.0, hard.HARD_ANSWERS - 1)
    assert hard.levels(db) == {}
    _belief(db, "tool-shell", 3, 7.0, 4.0, hard.HARD_ANSWERS)
    found = hard.levels(db)[("tool-shell", 3)]
    assert found.answers == hard.HARD_ANSWERS and "answers" in found.reason


def test_repeated_lapses_make_a_level_hard_even_with_few_answers(db):
    _belief(db, "fe-javascript", 1, 3.0, 2.0, 5)
    _lapse(db, "fe-javascript", 1, hard.HARD_LAPSES - 1)
    assert hard.levels(db) == {}
    _lapse(db, "fe-javascript", 1, 1)
    assert hard.levels(db)[("fe-javascript", 1)].reason == f"forgotten at {hard.HARD_LAPSES} reviews"


def test_a_learned_level_isnt_hard_and_a_dismissed_one_neither(db):
    _belief(db, "tool-shell", 3, 12.0, 1.0, 30)
    _belief(db, "tool-git-basics", 3, 7.0, 4.0, 15)
    assert set(hard.levels(db)) == {("tool-git-basics", 3)}
    hard.dismiss(db, "tool-git-basics", 3)
    assert hard.levels(db) == {}


def test_drill_and_codebase_topics_are_never_hard(db):
    _belief(db, "iv-design-requirements", 2, 3.0, 4.0, 20)
    assert hard.levels(db) == {}


# ---------------------------------------------------------------- learned only when right again another day


def test_a_hard_level_learned_today_is_provisional_until_right_on_a_later_day(db):
    """(Which day it is, and so which of the two applies, is award.rules' to say: tests/test_award.py.)"""
    for _ in range(3):
        mastery.record_direct(db, "tool-shell", 3, mastery.Evidence(1.0, W), waits={3})
    row = db.get(Mastery, ("tool-shell", 3))
    since = row.provisional_since
    assert since is not None and not mastery.is_mastered(row)
    mastery.record_direct(db, "tool-shell", 3, mastery.Evidence(1.0, W), waits={3})
    assert not mastery.is_mastered(row) and row.provisional_since == since  # still the same day
    mastery.record_direct(db, "tool-shell", 3, mastery.Evidence(1.0, W), confirms={3})
    assert mastery.is_mastered(row) and row.provisional_since is None


def test_a_provisional_level_that_slips_below_the_line_starts_again(db):
    for _ in range(3):
        mastery.record_direct(db, "tool-shell", 3, mastery.Evidence(1.0, W), waits={3})
    row = db.get(Mastery, ("tool-shell", 3))
    for _ in range(3):
        mastery.record_direct(db, "tool-shell", 3, mastery.Evidence(0.0, W), waits={3})
    assert row.provisional_since is None and not mastery.is_mastered(row)


def test_other_levels_learn_at_once(db):
    for _ in range(3):
        mastery.record_direct(db, "py-loops", 1, mastery.Evidence(1.0, W))
    assert mastery.is_mastered(db.get(Mastery, ("py-loops", 1)))


def _practise(db, graph, topic, level, score, s):
    item = Item(topic_id=topic, level=level, kind="short", prompt=f"q {id(object())}", model="fake", data={})
    db.add(item)
    db.flush()
    attempt = Attempt(item_id=item.id, context="practice", response={}, score=score, feedback={})
    db.add(attempt)
    db.flush()
    return sess.apply_learning(db, s, graph, {"type": "practice", "topic_id": topic, "level": level}, item, attempt)


def test_a_session_answer_on_a_hard_level_waits_a_day_then_reviews_early(db, graph, no_concepts):
    s = StudySession(kind="daily", state={"queue": [], "history": []}, summary={})
    db.add(s)
    _belief(db, "py-running-code", 1, 6.0, 5.0, 14)
    for _ in range(3):
        _practise(db, graph, "py-running-code", 1, 1.0, s)
    row = db.get(Mastery, ("py-running-code", 1))
    assert row.provisional_since is not None
    assert db.get(scheduler.ReviewUnit, ("py-running-code", 1)) is None
    row.provisional_since = row.provisional_since - timedelta(days=1)
    effects = _practise(db, graph, "py-running-code", 1, 1.0, s)
    assert effects["newly_mastered"]
    unit = db.get(scheduler.ReviewUnit, ("py-running-code", 1))
    assert scheduler._as_utc(unit.due) <= datetime.now(UTC) + hard.FIRST_REVIEW + timedelta(minutes=1)


# ---------------------------------------------------------------- the ramp


def _miss(db, topic, level, when, context="practice"):
    item = Item(topic_id=topic, level=level, kind="short", prompt=f"q {id(object())}", model="fake", data={})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context=context, response={}, score=0.2, feedback={}, created_at=when))
    db.flush()


def test_a_hard_level_is_retaught_after_one_bad_day(db):
    _miss(db, "tool-shell", 3, NOW - timedelta(days=1))
    assert pace.levels(db, {"tool-shell": 2}, NOW) == ({}, {})  # an ordinary level waits for a second day
    resting, reteach = pace.levels(db, {"tool-shell": 2}, NOW, hard={("tool-shell", 3)})
    assert not resting and reteach[("tool-shell", 3)] == (NOW - timedelta(days=1)).isoformat()


def test_a_hard_level_missed_today_waits_until_tomorrow(db):
    _miss(db, "tool-shell", 3, NOW - timedelta(minutes=10))
    resting, reteach = pace.levels(db, {"tool-shell": 2}, NOW, hard={("tool-shell", 3)})
    assert resting[("tool-shell", 3)].reason == "struggle" and not reteach
    assert resting[("tool-shell", 3)].until > NOW


def test_a_hard_levels_lesson_comes_in_smaller_steps(db, graph):
    assert generate.SMALL_STEPS not in generate.lesson_request(db, graph, {}, "tool-shell", 3)
    _belief(db, "tool-shell", 3, 7.0, 4.0, 20)
    assert generate.SMALL_STEPS in generate.lesson_request(db, graph, {}, "tool-shell", 3)


def test_a_session_teaches_at_most_one_hard_level(graph):
    frontier = [
        FrontierItem("tool-shell", 3, "tooling", 9.0, True),
        FrontierItem("tool-git-basics", 3, "tooling", 8.0, True),
        FrontierItem("net-dns", 2, "networking", 7.0, True),
        FrontierItem("py-loops", 2, "python", 6.0, True),
    ]
    kept = sess.one_hard_level(frontier, {("tool-shell", 3), ("tool-git-basics", 3)})
    assert [f.topic_id for f in kept] == ["tool-shell", "net-dns", "py-loops"]


def test_un_flagging_is_kept_in_a_setting(db):
    set_setting(db, "hard_dismissed", [])
    hard.dismiss(db, "tool-shell", 3)
    hard.dismiss(db, "tool-shell", 3)
    from swe_tutor.db.settings_store import get_setting

    assert get_setting(db, "hard_dismissed") == ["tool-shell:3"]


# ---------------------------------------------------------------- right for today: on to something else


def _confirming(db, topic, level):
    """A hard level crossed the line today: it waits for a right answer on a later day."""
    row = _belief(db, topic, level, 11.0, 1.0, 20)
    row.provisional_since = datetime.now(UTC)
    db.flush()
    return row


def test_practice_stops_once_a_hard_level_is_right_for_today(db, graph, no_concepts):
    step = {"type": "practice", "topic_id": "py-running-code", "level": 1}
    s = StudySession(kind="daily", state={"queue": [dict(step), dict(step)], "history": []}, summary={})
    db.add(s)
    _belief(db, "py-running-code", 1, 6.0, 5.0, 14)
    for _ in range(3):
        _practise(db, graph, "py-running-code", 1, 1.0, s)
    assert mastery.confirming_today(db.get(Mastery, ("py-running-code", 1)))
    # Nothing more today can learn it: no more of its practice, and no prerequisite shored up.
    assert not [st for st in s.state["queue"] if st["topic_id"] == "py-running-code"]
    assert not [st for st in s.state["queue"] if st["type"] == "remediation"]
    assert sess._settled(db, step)


def test_the_daily_plan_leaves_out_a_hard_level_right_for_today(db, graph):
    def offered():
        return any(st["topic_id"] == "py-running-code" and st["level"] == 1 and st["type"] in sess.BLOCK_TYPES
                   for st in sess.plan_daily(db, graph, consume_recall=False))

    _belief(db, "py-running-code", 1, 6.0, 5.0, 14)
    assert offered()
    _confirming(db, "py-running-code", 1)
    assert not offered()
