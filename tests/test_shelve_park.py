"""Shelving a track freezes it (no lessons, no reviews) until it's taken off the shelf; parking an
open topic takes it off the frontier and out of the open-topic limit until it's un-parked; and a
level resting after a struggle doesn't use up a place under that limit."""

from datetime import UTC, datetime, timedelta

from swe_tutor.db.models import Attempt, Item
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import compute_frontier
from swe_tutor.engine.graph import load_graph


def _shelve(db, *tracks):
    set_setting(db, "shelved_tracks", list(tracks))
    return load_graph(db)


def test_the_graph_knows_what_is_shelved_and_parked(db):
    set_setting(db, "shelved_tracks", ["frontend"])
    set_setting(db, "parked_topics", ["tool-shell"])
    g = load_graph(db)
    assert g.shelved == {"frontend"} and g.parked == {"tool-shell"}
    assert not g.active("fe-javascript") and g.active("tool-shell") and g.active("py-loops")


def test_a_shelved_track_and_a_parked_topic_leave_the_frontier(db):
    g = load_graph(db)
    before = {f.topic_id for f in compute_frontier(g, {})}
    assert "tool-shell" in before and any(t.startswith("fe-") for t in before)
    set_setting(db, "parked_topics", ["tool-shell"])
    g = _shelve(db, "frontend")
    after = {f.topic_id for f in compute_frontier(g, {})}
    assert "tool-shell" not in after and not any(t.startswith("fe-") for t in after)


def test_a_shelved_track_gets_no_reviews_anywhere(db, graph):
    for topic in ("fe-html-css", "py-loops"):
        mastery.infer_known(db, topic, 1)
        scheduler.ensure_unit(db, topic, 1).due = scheduler.now_utc() - timedelta(hours=1)
    g = _shelve(db, "frontend")
    plan = sess.plan_daily(db, g, new_topics=0, consume_recall=False)
    assert {st["topic_id"] for st in plan if st["type"] == "review"} == {"py-loops"}
    assert [u.topic_id for u in sess.pocket_units(db, g)[0]] == ["py-loops"]
    assert all(st["topic_id"] != "fe-html-css" for st in sess.keep_going_steps(db, g))


def test_a_parked_topic_keeps_its_reviews(db):
    mastery.infer_known(db, "py-loops", 1)
    scheduler.ensure_unit(db, "py-loops", 1).due = scheduler.now_utc() - timedelta(hours=1)
    set_setting(db, "parked_topics", ["py-loops"])
    plan = sess.plan_daily(db, load_graph(db), new_topics=0, consume_recall=False)
    assert any(st["type"] == "review" and st["topic_id"] == "py-loops" for st in plan)


def test_follow_ups_on_a_shelved_track_wait(db):
    set_setting(
        db,
        "follow_ups",
        [
            {
                "attempt_id": 1,
                "topic_id": "fe-html-css",
                "level": 1,
                "reason": "mistake",
                "due": (datetime.now(UTC) - timedelta(hours=1)).isoformat(),
            }
        ],
    )
    plan = sess.plan_daily(db, _shelve(db, "frontend"), new_topics=0, consume_recall=False)
    assert not any(st["topic_id"] == "fe-html-css" for st in plan)


def _started(db, topic, days_missed=()):
    item = Item(topic_id=topic, level=1, kind="short", prompt=f"q {id(object())}", model="fake", data={})
    db.add(item)
    db.flush()
    for d in days_missed or (0,):
        db.add(
            Attempt(
                item_id=item.id,
                context="practice",
                response={},
                score=0.2 if days_missed else 1.0,
                feedback={},
                created_at=datetime.now(UTC) - timedelta(days=d),
            )
        )
    db.flush()


def _fresh_blocks(plan):
    return {st["topic_id"] for st in plan if st.get("fresh") and st["type"] in ("lesson", "pretest")}


def test_a_resting_level_doesnt_use_a_place_under_the_open_topic_limit(db):
    set_setting(
        db, "depth_plan", {"deep_tracks": [], "deep_level": 4, "breadth_level": 3, "deep_weight": 1.5, "wip_limit": 1}
    )
    _started(db, "py-running-code", days_missed=(2, 1))  # started, and resting after misses on two days
    plan = sess.plan_daily(db, load_graph(db), new_topics=3, consume_recall=False)
    assert len(_fresh_blocks(plan)) > 1  # not held back to one: the resting topic takes no place


def test_parking_frees_a_place_under_the_open_topic_limit(db):
    set_setting(
        db, "depth_plan", {"deep_tracks": [], "deep_level": 4, "breadth_level": 3, "deep_weight": 1.5, "wip_limit": 1}
    )
    _started(db, "py-running-code")
    held = sess.plan_daily(db, load_graph(db), new_topics=3, consume_recall=False)
    assert len(_fresh_blocks(held)) <= 1  # at the limit: started ones go deeper
    set_setting(db, "parked_topics", ["py-running-code"])
    freed = sess.plan_daily(db, load_graph(db), new_topics=3, consume_recall=False)
    assert len(_fresh_blocks(freed)) > 1 and "py-running-code" not in {st["topic_id"] for st in freed}
