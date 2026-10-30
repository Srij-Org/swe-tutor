"""The ember brain: a topic's heat is its depth times how well you still remember it, so it cools as
its reviews fall due and lights again after one. Started without a level mastered is kindling;
unstarted is ash."""

from datetime import UTC, datetime, timedelta

import pytest
from fsrs import Rating

from swe_tutor.engine import brain, mastery, scheduler

NOW = datetime(2026, 10, 30, 12, tzinfo=UTC)


def _learn(db, topic: str, level: int, when: datetime) -> None:
    for _ in range(20):
        if mastery.is_mastered(mastery.record_direct(db, topic, level, mastery.Evidence(1.0, mastery.DIRECT_WEIGHT))):
            break
    scheduler.ensure_unit(db, topic, level, when=when)


def _topic(data: dict, topic_id: str) -> dict:
    return next(t for t in data["topics"] if t["id"] == topic_id)


def test_heat_is_depth_times_recall():
    assert brain.heat(0, 1.0, learning=False) == 0
    assert brain.heat(0, 1.0, learning=True) == brain.KINDLING
    assert brain.heat(5, 1.0, learning=False) == 1.0
    assert brain.heat(1, 1.0, learning=False) == pytest.approx(0.44)
    assert brain.heat(3, 0.5, learning=False) < brain.heat(3, 0.9, learning=False) < brain.heat(4, 0.9, learning=False)


def test_a_topic_cools_as_its_review_falls_due_and_lights_again_after_it(db):
    _learn(db, "py-loops", 1, NOW)
    fresh = _topic(brain.brain(db, NOW + timedelta(hours=1)), "py-loops")
    assert fresh["edge"] == 1 and not fresh["cooling"]
    assert fresh["recall"] > 0.95

    later = NOW + timedelta(days=90)
    stale = _topic(brain.brain(db, later), "py-loops")
    assert stale["cooling"]
    assert stale["heat"] < fresh["heat"]

    scheduler.review(db, db.get(scheduler.ReviewUnit, ("py-loops", 1)), Rating.Good, when=later)
    again = _topic(brain.brain(db, later + timedelta(hours=1)), "py-loops")
    assert not again["cooling"]
    assert again["heat"] > stale["heat"]


def test_unstarted_is_ash_and_the_tracks_count_what_is_lit(db):
    _learn(db, "py-loops", 1, NOW)
    data = brain.brain(db, NOW)
    assert _topic(data, "net-internet-basics")["heat"] == 0
    python = next(t for t in data["tracks"] if t["id"] == "python")
    assert python["lit"] == 1 and python["total"] > 1
    assert data["summary"]["lit"] == 1
    assert data["summary"]["total"] == len(data["topics"])
    assert data["edges"] and {"from", "to", "level"} <= set(data["edges"][0])


def test_history_lists_levels_by_day_oldest_first(db):
    for level, kind in [(1, "learned"), (2, "learned"), (1, "confirmed"), (2, "lost")]:
        mastery.record_event(db, "py-loops", level, kind)
    db.flush()
    data = brain.history(db)
    mine = [(e["level"], e["kind"]) for e in data["events"] if e["topic"] == "py-loops"]
    assert mine[0] == (1, "learned") and mine[-1] == (2, "lost")
    assert all(e["day"] <= data["today"] for e in data["events"])
