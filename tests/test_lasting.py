"""Do your levels last? How often each level's first written review is right, for levels learned before and since the
rules for learning one got stricter (stats.lasting), as the Progress page shows it."""

from datetime import timedelta

import pytest

from swe_tutor.curriculum.loader import is_drill_topic
from swe_tutor.db.models import Attempt, Item, ProgressEvent
from swe_tutor.engine import gates, stats

BEFORE = gates.SINCE - timedelta(days=30)
SINCE = gates.SINCE + timedelta(hours=1)


@pytest.fixture
def lasting(db, graph):
    return lambda: stats.progress(db, graph)["lasting"]


def _event(db, topic, at, kind="learned", level=1):
    db.add(ProgressEvent(topic_id=topic, level=level, kind=kind, at=at))
    db.flush()


def _answer(db, topic, at, score, kind="short", context="review", level=1, **more):
    item = Item(topic_id=topic, level=level, kind=kind, prompt=f"q{db.query(Item).count()}", model="t", data={})
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context=context, response={}, score=score, feedback={}, created_at=at, **more))
    db.flush()


def _day(start, n):
    return start + timedelta(days=n)


def test_nothing_to_show_until_a_level_has_had_a_written_review(db, lasting):
    _event(db, "py-loops", BEFORE)
    _answer(db, "py-loops", _day(BEFORE, 3), 1.0, kind="mcq")  # picked, not written
    _answer(db, "py-loops", _day(BEFORE, 4), 1.0, context="practice")
    _answer(db, "py-loops", _day(BEFORE, 5), 1.0, discounted=True)
    _answer(db, "py-loops", _day(BEFORE, -1), 1.0)  # before it was learned
    shown = lasting()
    assert shown["before"] == shown["after"] == {"right": None, "count": 0}
    assert (shown["aim"], shown["enough"], shown["since"]) == (0.7, 40, "2026-12-18")


def test_only_the_first_written_review_of_each_level_counts(db, lasting):
    _event(db, "py-loops", BEFORE)
    _answer(db, "py-loops", _day(BEFORE, 2), 1.0, kind="mcq")
    _answer(db, "py-loops", _day(BEFORE, 5), 0.6)  # partly right isn't right
    _answer(db, "py-loops", _day(BEFORE, 9), 1.0)
    _event(db, "tool-shell", BEFORE)
    _answer(db, "tool-shell", _day(BEFORE, 5), 0.8, kind="predict_output")
    assert lasting()["before"] == {"right": 0.5, "count": 2}


def test_levels_learned_since_the_stricter_rules_are_counted_apart(db, lasting):
    _event(db, "py-loops", BEFORE)
    _answer(db, "py-loops", _day(SINCE, 1), 0.0)  # goes by when it was learned, not when it was reviewed
    _event(db, "py-loops", SINCE, level=2)
    _answer(db, "py-loops", _day(SINCE, 5), 1.0, level=2)
    shown = lasting()
    assert shown["before"] == {"right": 0.0, "count": 1} and shown["after"] == {"right": 1.0, "count": 1}
    none = {"right": None, "count": 0}
    assert shown["levels"][0] == {"level": 1, "before": {"right": 0.0, "count": 1}, "after": none}
    assert shown["levels"][1] == {"level": 2, "before": none, "after": {"right": 1.0, "count": 1}}
    assert [row["level"] for row in shown["levels"]] == [1, 2, 3, 4, 5]


def test_a_level_counts_once_from_when_you_first_learned_it_until_you_lost_it(db, lasting):
    _event(db, "py-loops", BEFORE)
    _answer(db, "py-loops", _day(BEFORE, 4), 0.0)  # the miss that loses it is its first review
    _event(db, "py-loops", _day(BEFORE, 4), kind="lost")
    _event(db, "py-loops", _day(BEFORE, 6))
    _answer(db, "py-loops", _day(BEFORE, 9), 1.0)
    _event(db, "tool-shell", BEFORE)
    _event(db, "tool-shell", _day(BEFORE, 2), kind="lost")  # lost before any written review of it
    _answer(db, "tool-shell", _day(BEFORE, 9), 1.0)
    assert lasting()["before"] == {"right": 0.0, "count": 1}


def test_topics_with_rules_of_their_own_are_left_out(db, graph, lasting):
    drill = next(t for t in graph.topics if is_drill_topic(t))
    for topic in (drill, "rp-somewhere-else"):
        _event(db, topic, BEFORE)
        if topic in graph.topics:
            _answer(db, topic, _day(BEFORE, 4), 1.0)
    assert lasting()["before"]["count"] == 0
