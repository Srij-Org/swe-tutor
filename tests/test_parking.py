"""With more topics open than the depth plan allows, ones that have gone quiet are parked when a daily session
starts: not toward a goal, no answer for two weeks, and at least ten days of study since (time off doesn't count)."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi import BackgroundTasks

from swe_tutor.api import content, meta
from swe_tutor.db.models import Attempt, Item
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import compute_frontier
from swe_tutor.engine.graph import load_graph

STUDIED = range(12)  # a topic answered every day for the last twelve


@pytest.fixture
def topics(graph):
    """Topics nothing stands in the way of."""
    return [f.topic_id for f in compute_frontier(graph, {})]


def _limit(db, n):
    set_setting(
        db, "depth_plan", {"deep_tracks": [], "deep_level": 4, "breadth_level": 3, "deep_weight": 1.5, "wip_limit": n}
    )


def _answered(db, topic, days_ago, context="practice"):
    """Partly right answers on it that many days ago: it's open, and neither learned nor resting."""
    for d in days_ago:
        item = Item(topic_id=topic, level=1, kind="short", prompt=f"q{db.query(Item).count()}", model="t", data={})
        db.add(item)
        db.flush()
        db.add(
            Attempt(
                item_id=item.id,
                context=context,
                response={},
                score=0.7,
                feedback={},
                created_at=datetime.now(UTC) - timedelta(days=d),
            )
        )
    db.flush()


def _parked(db):
    return get_setting(db, "parked_topics")


def _today(db):
    return meta.today(BackgroundTasks(), db)


def test_open_topics_gone_quiet_are_parked_until_youre_at_the_limit(db, topics):
    busy, longest, quiet, recent = topics[:4]
    _limit(db, 2)
    _answered(db, busy, STUDIED)
    _answered(db, quiet, [16])
    _answered(db, longest, [30])
    _answered(db, recent, [13])
    sess.start_daily(db)
    assert _parked(db) == [longest, quiet]  # the longest quiet first, and no more than it takes
    _limit(db, 1)
    sess.start_daily(db)
    assert _parked(db) == [longest, quiet]  # still over it, but the others aren't quiet


def test_it_stops_at_the_limit(db, topics):
    _limit(db, 2)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [16])
    _answered(db, topics[2], [30])
    sess.start_daily(db)
    assert _parked(db) == [topics[2]]
    set_setting(db, "depth_plan", None)  # and with no limit, never
    sess.start_daily(db)
    assert _parked(db) == [topics[2]]


def test_any_answer_counts_a_review_too(db, topics):
    _limit(db, 1)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [30])
    _answered(db, topics[1], [5], context="review")
    sess.start_daily(db)
    assert _parked(db) == []


@pytest.mark.parametrize("back", [1, 9])
def test_time_off_doesnt_count(db, topics, back):
    """After a break, a topic from before it has had days with no answer, but few of them were days of study."""
    _limit(db, 1)
    _answered(db, topics[0], range(back))
    _answered(db, topics[1], [40])
    sess.start_daily(db)
    assert _parked(db) == []


def test_a_topic_toward_a_goal_is_never_parked_for_you(db, topics):
    _limit(db, 1)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [30])
    set_setting(db, "goals", [topics[1]])
    sess.start_daily(db)
    assert _parked(db) == []


def test_one_picked_up_again_has_another_two_weeks(db, topics):
    _limit(db, 1)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [30])
    sess.start_daily(db)
    assert _parked(db) == [topics[1]]
    content.set_parked(topics[1], content.ParkBody(on=False), db)
    sess.start_daily(db)
    assert _parked(db) == []
    log = get_setting(db, "park_log")
    set_setting(
        db, "park_log", {t: {**e, "at": (datetime.now(UTC) - timedelta(days=20)).isoformat()} for t, e in log.items()}
    )
    sess.start_daily(db)
    assert _parked(db) == [topics[1]]


def test_a_goal_brings_back_one_parked_for_you_but_not_one_you_parked(db, topics):
    _limit(db, 1)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [30])
    sess.start_daily(db)
    content.set_parked(topics[2], content.ParkBody(on=True), db)
    assert _parked(db) == [topics[1], topics[2]]
    set_setting(db, "goals", [topics[1], topics[2]])
    sess.start_daily(db)
    assert _parked(db) == [topics[2]]


def test_studying_one_parked_for_you_brings_it_back(db, topics):
    _limit(db, 1)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [30])
    sess.start_daily(db)
    content.set_parked(topics[2], content.ParkBody(on=True), db)
    _answered(db, topics[1], [0], context="review")  # its reviews go on, parked or not
    sess.start_daily(db)
    assert _parked(db) == [topics[1], topics[2]]
    _answered(db, topics[1], [0])  # a session you started on it, from the Map say
    _answered(db, topics[2], [0])
    sess.start_daily(db)
    assert _parked(db) == [topics[2]]  # one you parked waits for you


def test_a_preview_plans_the_same_and_parks_nothing(db, topics):
    _limit(db, 1)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [30])
    planned = sess.plan_daily(db, load_graph(db), consume_recall=False)
    assert _parked(db) == [] and topics[1] not in {st["topic_id"] for st in planned}


def test_today_counts_open_topics_and_lists_the_ones_parked_for_you(db, topics):
    _limit(db, 1)
    _answered(db, topics[0], STUDIED)
    _answered(db, topics[1], [30])
    assert _today(db)["wip"] == {"open": 2, "limit": 1, "paused": True} and _today(db)["parked"] == []
    assert {f["topic_id"] for f in _today(db)["frontier"] if f["in_progress"]} == {topics[0], topics[1]}
    sess.start_daily(db)
    content.set_parked(topics[2], content.ParkBody(on=True), db)  # yours isn't news
    name = load_graph(db).topics[topics[1]].name
    today = _today(db)
    assert today["wip"]["open"] == 1 and today["parked"] == [{"topic_id": topics[1], "name": name}]
    log = get_setting(db, "park_log")
    set_setting(
        db, "park_log", {t: {**e, "at": (datetime.now(UTC) - timedelta(days=8)).isoformat()} for t, e in log.items()}
    )
    assert _today(db)["parked"] == []  # a week later it's in Plan only
    content.set_parked(topics[1], content.ParkBody(on=False), db)
    assert _today(db)["wip"]["open"] == 2
