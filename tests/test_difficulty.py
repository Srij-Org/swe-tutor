"""Practice difficulty follows how often you've been right lately, not just the current streak."""

from datetime import UTC, datetime, timedelta

from swe_tutor.db.models import Attempt, Item
from swe_tutor.engine import difficulty, mastery
from swe_tutor.engine import session as sess


def _answers(db, topic, scores, context="practice"):
    item = Item(topic_id=topic, level=1, kind="mcq", prompt="q", model="t", data={})
    db.add(item)
    db.flush()
    start = datetime.now(UTC) - timedelta(hours=1)
    for i, s in enumerate(scores):
        db.add(
            Attempt(
                item_id=item.id,
                context=context,
                response={},
                score=s,
                feedback={},
                created_at=start + timedelta(minutes=i),
            )
        )
    db.flush()


def test_too_few_answers_leave_the_streak_in_charge(db):
    _answers(db, "py-loops", [1.0, 1.0])
    assert difficulty.recent_accuracy(db, "python") is None
    assert difficulty.shift(None) == 0


def test_mostly_right_goes_harder_mostly_wrong_goes_easier(db):
    _answers(db, "py-loops", [1.0] * 12)
    assert difficulty.recent_accuracy(db, "python") == 1.0
    assert difficulty.shift(1.0) == 1
    assert difficulty.shift(0.5) == -1
    assert difficulty.shift(0.85) == 0


def test_only_the_latest_answers_in_the_track_count(db):
    _answers(db, "py-loops", [0.0] * 20 + [1.0] * difficulty.WINDOW)  # struggled, then got it
    _answers(db, "tool-shell", [0.0] * 12)  # another track
    _answers(db, "py-loops", [0.0] * 5, context="review")  # reviews aren't practice
    assert difficulty.recent_accuracy(db, "python") == 1.0


def test_practice_starts_easier_when_you_have_been_struggling(db):
    _answers(db, "py-loops", [0.0, 1.0, 0.0, 0.0] * 3)
    step = {"type": "practice", "topic_id": "py-functions", "level": 1}
    assert sess.target_difficulty(db, step) == 1  # 1 + streak 0, eased: never below 1
    mastery.get_or_create(db, "py-functions", 1).streak = 1
    assert sess.target_difficulty(db, step) == 1  # 2, eased to 1


def test_going_well_raises_it_but_the_last_question_before_learned_stays_hard(db):
    _answers(db, "py-loops", [1.0] * 12)
    step = {"type": "practice", "topic_id": "py-functions", "level": 1}
    assert sess.target_difficulty(db, step) == 2  # 1 + streak 0, raised
    mastery.get_or_create(db, "py-functions", 1).streak = mastery.STREAK_TO_MASTER - 1
    assert sess.target_difficulty(db, step) == 3
    assert sess.target_difficulty(db, {"type": "review", "topic_id": "py-functions", "level": 1}) == 2
