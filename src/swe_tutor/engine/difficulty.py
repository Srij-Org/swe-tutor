"""How hard practice should be, from how often you've been right lately.

Learning is fastest when most but not all answers are right, about 85% (Wilson et al., 2019).
The streak sets a question's difficulty within a level (session.target_difficulty); this nudges it
by your recent first-go practice in the same track: a step harder when you've been right more than
UP of the time, a step easier below DOWN, as a staircase does. Too few answers: no nudge.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, Topic

TARGET = 0.85
UP = 0.9
DOWN = 0.75
WINDOW = 12  # the latest practice answers in the track
MIN_ANSWERS = 6


def recent_accuracy(db: Session, track_id: str) -> float | None:
    """The share right of your latest WINDOW practice answers in the track; None with too few."""
    scores = list(
        db.scalars(
            select(Attempt.score)
            .join(Item, Item.id == Attempt.item_id)
            .join(Topic, Topic.id == Item.topic_id)
            .where(Topic.track_id == track_id, Attempt.context == "practice", Attempt.discounted.is_(False))
            .order_by(Attempt.created_at.desc(), Attempt.id.desc())
            .limit(WINDOW)
        )
    )
    if len(scores) < MIN_ANSWERS:
        return None
    from swe_tutor.engine.mastery import CORRECT_SCORE

    return sum(s >= CORRECT_SCORE for s in scores) / len(scores)


def shift(accuracy: float | None) -> int:
    if accuracy is None:
        return 0
    return 1 if accuracy > UP else -1 if accuracy < DOWN else 0
