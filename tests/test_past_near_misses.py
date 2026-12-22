"""Past answers just short of right take the average of two marks, as new ones do (rescore version 12). Marks only go
up, and what moves is what these marks change: a level or a review that differs for another reason stays put."""

import json
from datetime import UTC, datetime, timedelta

import pytest
from fsrs import Rating
from sqlalchemy import select

from swe_tutor.db.models import Attempt, Item, Mastery, ReviewLog, ReviewUnit
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import mastery, rescore, scheduler

TOPIC = "py-loops"
A_DAY = timedelta(days=1)
START = datetime.now(UTC) - 6 * A_DAY


def _answer(db, score=0.75, *, when=START, level=1, context="practice", topic=TOPIC, **kw):
    item = Item(
        topic_id=topic,
        level=level,
        kind="short",
        prompt=f"q{db.query(Item).count()}",
        model="t",
        data={"rubric": ["a"]},
    )
    db.add(item)
    db.flush()
    feedback = {"verdict": "partially_correct", "feedback": "first", "misconceptions": ["a slip"], "points": []}
    a = Attempt(
        item_id=item.id,
        item=item,
        context=context,
        response={"text": "x"},
        score=score,
        confidence=3,
        graded_by="claude",
        created_at=when,
        **{"feedback": feedback, **kw},
    )
    db.add(a)
    db.flush()
    return a


def _marks(tmp_path, *entries):
    """The file `scripts/grading_audit.py --second-marks` writes, for (answer, second mark) pairs."""
    path = tmp_path / "second-marks.json"
    feedback = {"verdict": "correct", "feedback": "second", "misconceptions": [], "points": []}
    path.write_text(
        json.dumps(
            {
                "attempts": [
                    {"id": a.id, "first": a.score, "second": second, "feedback": feedback} for a, second in entries
                ]
            }
        )
    )
    return path


def _apply(db, path):
    set_setting(db, "rescore_version", 11)
    return rescore.run_once(db, None, second_marks=path)


def test_a_past_near_miss_takes_the_average_where_its_higher(db, tmp_path):
    right, closer, lower, same = _answer(db, 0.75), _answer(db, 0.62), _answer(db, 0.7), _answer(db, 0.7)
    path = _marks(tmp_path, (right, 1.0), (closer, 0.78), (lower, 0.5), (same, 0.7))
    assert rescore.apply_second_marks(db, path) == [right, closer]
    assert right.score == 0.875 and right.feedback["verdict"] == "correct" and right.feedback["marks"] == [0.75, 1.0]
    assert right.feedback["feedback"] == "second" and right.feedback["misconceptions"] == []  # why it's right
    assert closer.score == 0.7 and closer.feedback["verdict"] == "partially_correct"
    assert closer.feedback["feedback"] == "first" and closer.feedback["marks"] == [0.62, 0.78]  # what was missing
    assert (lower.score, same.score) == (0.7, 0.7) and "marks" not in lower.feedback


def test_an_answer_whose_mark_has_changed_since_is_left_alone(db, tmp_path):
    disputed, erased, moved = _answer(db), _answer(db), _answer(db)
    path = _marks(tmp_path, (disputed, 1.0), (erased, 1.0), (moved, 1.0))
    disputed.disputed, erased.discounted, moved.score = True, True, 0.9
    entries = json.loads(path.read_text())
    path.write_text(json.dumps({"attempts": [*entries["attempts"], {**entries["attempts"][0], "id": 999_999}]}))
    assert rescore.apply_second_marks(db, path) == []
    assert moved.score == 0.9


def test_near_misses_now_right_can_learn_their_level_once(db, tmp_path, no_concepts):
    answers = [_answer(db, when=START + timedelta(minutes=i)) for i in range(3)]
    for a in answers:
        mastery.record_direct(db, TOPIC, 1, mastery.attempt_evidence(a.score, kind="short"))
    assert not mastery.is_mastered(db.get(Mastery, (TOPIC, 1)))
    path = _marks(tmp_path, *((a, 1.0) for a in answers))
    assert _apply(db, path) == [(TOPIC, 1)]
    assert db.get(ReviewUnit, (TOPIC, 1)) is not None
    assert rescore.run_once(db, None, second_marks=path) == []  # once
    assert get_setting(db, "rescore_version") == rescore.RESCORE_VERSION


def test_a_review_now_right_is_rated_again(db, tmp_path):
    unit = scheduler.ensure_unit(db, TOPIC, 1, START)
    review = _answer(db, when=START + 2 * A_DAY, context="review")
    scheduler.review(db, unit, Rating.Hard, START + 2 * A_DAY)
    stability = unit.card["stability"]
    _apply(db, _marks(tmp_path, (review, 1.0)))
    log = db.scalars(select(ReviewLog).order_by(ReviewLog.id.desc())).first()
    assert log.rating == int(Rating.Good) and unit.card["stability"] > stability


def test_only_what_the_second_marks_change_moves(db, tmp_path):
    """An L2 answer shows its L1 the same way at either mark, so whatever sets L1's level apart from the replay's
    is something else, and it's left as it is."""
    a = _answer(db, 0.62, level=2)
    for level in (1, 2):
        row = mastery.get_or_create(db, TOPIC, level)
        row.alpha, row.beta = 1.0, 3.0
    _apply(db, _marks(tmp_path, (a, 0.78)))
    assert a.score == 0.7
    one, two = (db.get(Mastery, (TOPIC, level)) for level in (1, 2))
    assert (one.alpha, one.beta) == (1.0, 3.0) and mastery.mean(two) > 0.25


def test_a_level_waiting_for_a_later_day_still_waits(db, tmp_path, no_concepts):
    """Its replay has it learned (say, by a rule that has changed since): these marks aren't what ends the wait."""
    for i in range(3):
        _answer(db, 1.0, when=START + timedelta(minutes=i))
    a = _answer(db, when=START + timedelta(minutes=5))
    row = mastery.get_or_create(db, TOPIC, 1)
    row.alpha, row.beta, row.provisional_since = 5.0, 1.2, START
    _apply(db, _marks(tmp_path, (a, 1.0)))
    assert a.score == 0.875 and mastery.mean(row) > 5.0 / 6.2  # the mark counts
    assert row.provisional_since == START and not mastery.is_mastered(row)


# ---------------------------------------------------------------- a level lost and learned again


@pytest.fixture
def second_life(db):
    """A level learned, missed at reviews and lost, then learned again and reviewed: (unit, its first life's review)."""
    unit = scheduler.ensure_unit(db, TOPIC, 1, START - 30 * A_DAY)
    scheduler.review(db, unit, Rating.Hard, START - 28 * A_DAY)
    first = db.scalars(select(ReviewLog).order_by(ReviewLog.id.desc())).first()
    for days in (26, 25):
        scheduler.review(db, unit, Rating.Again, START - days * A_DAY)
    scheduler.drop_unit(db, TOPIC, 1)
    unit = scheduler.ensure_unit(db, TOPIC, 1, START - 5 * A_DAY)
    scheduler.review(db, unit, Rating.Good, START, implicit=True)
    scheduler.review(db, unit, Rating.Again, START + A_DAY)
    scheduler.review(db, unit, Rating.Good, START + 2 * A_DAY)
    return unit, first


def test_a_level_learned_again_is_rescheduled_from_its_own_reviews(db, second_life):
    unit, _ = second_life
    card = dict(unit.card)
    scheduler.replay(db, unit)
    assert unit.card["stability"] == pytest.approx(card["stability"])
    assert unit.card["difficulty"] == pytest.approx(card["difficulty"])


def test_a_review_from_before_a_level_was_lost_changes_only_its_log(db, second_life):
    unit, first = second_life
    first.rating = int(Rating.Again)
    before = (dict(unit.card), unit.due, unit.lapses)
    review = _answer(db, 0.9, when=scheduler._as_utc(first.reviewed_at), context="review")
    rescore.undo_miss_effects(db, [review])
    assert first.rating == int(Rating.Good)
    assert (unit.card, unit.due, unit.lapses) == before
