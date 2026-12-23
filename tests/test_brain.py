"""The ember brain: a topic's heat is its depth times how well you still remember it, so it cools as
its reviews fall due and lights again after one. Started without a level mastered is kindling;
unstarted is ash."""

from datetime import UTC, datetime, timedelta

import pytest
from fsrs import Rating

from swe_tutor.engine import brain, mastery, scheduler
from swe_tutor.engine.frontier import compute_frontier
from swe_tutor.engine.graph import load_graph

NOW = datetime(2026, 10, 30, 12, tzinfo=UTC)


def _learn(db, topic: str, level: int, when: datetime) -> None:
    for _ in range(20):
        if mastery.is_mastered(mastery.record_direct(db, topic, level, mastery.Evidence(1.0, mastery.DIRECT_WEIGHT))):
            break
    scheduler.ensure_unit(db, topic, level, when=when)


def _topic(data: dict, topic_id: str) -> dict:
    return next(t for t in data["topics"] if t["id"] == topic_id)


def test_heat_is_depth_times_recall():
    assert brain.heat(0, 1.0, started=False) == 0
    assert brain.heat(0, 1.0, started=True) == brain.KINDLING
    assert brain.heat(5, 1.0, started=False) == 1.0
    assert brain.heat(1, 1.0, started=False) == pytest.approx(0.44)
    assert brain.heat(3, 0.5, started=False) < brain.heat(3, 0.9, started=False) < brain.heat(4, 0.9, started=False)


def test_a_started_topic_smoulders_even_where_the_map_calls_it_frontier(db):
    first = compute_frontier(load_graph(db), {})[0].topic_id  # its prerequisites are met
    mastery.record_direct(db, first, 1, mastery.Evidence(0.4, mastery.DIRECT_WEIGHT))  # started, nothing mastered
    db.flush()
    t = _topic(brain.brain(db, NOW), first)
    assert t["edge"] == 0 and t["state"] == "frontier"
    assert t["heat"] == brain.KINDLING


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


def test_a_topic_says_when_its_next_review_is(db):
    _learn(db, "py-loops", 1, NOW)
    _learn(db, "py-loops", 2, NOW - timedelta(days=30))  # learned long ago: its review is the sooner
    due = {u.level: scheduler._as_utc(u.due) for u in db.query(scheduler.ReviewUnit)}
    assert due[2] < due[1]
    data = brain.brain(db, NOW)
    assert _topic(data, "py-loops")["next_review"] == due[2].isoformat()
    assert _topic(data, "py-functions")["next_review"] is None  # nothing learned: nothing to review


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


def test_a_guessed_level_given_up_is_recorded_so_the_replay_keeps_it_until_then(db):
    mastery.infer_known(db, "py-loops", 2)  # the diagnostic's guess
    assert mastery.topic_edges(db)["py-loops"] == 2
    mastery.forget_inferred(db, "py-loops", 2)  # your answers say L2 was wrong
    db.flush()
    assert mastery.topic_edges(db)["py-loops"] == 1
    mine = [(e["level"], e["kind"]) for e in brain.history(db)["events"] if e["topic"] == "py-loops"]
    assert mine == [(1, "inferred"), (2, "inferred"), (2, "forgotten")]
