"""Transfer reviews: every third review of an applied level (L3+) asks you to use the idea in a
small new situation, not only to recall it (Pan & Rickard, 2018)."""

from datetime import timedelta

from fsrs import Rating

from swe_tutor.db.models import StudySession
from swe_tutor.engine import scheduler
from swe_tutor.engine import session as sess


def _unit(db, topic, level, reviews):
    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, topic, level, now - timedelta(days=30))
    for i in range(reviews):
        scheduler.review(db, unit, Rating.Good, now - timedelta(days=20 - 5 * i))
    unit.due = now - timedelta(hours=1)
    return unit


def test_every_third_review_of_an_applied_level_is_an_application_question(db, graph):
    unit = _unit(db, "py-functions", 3, reviews=2)  # the creation counts: this is its third
    step = sess.review_step(graph, unit)
    assert step["transfer"] is True and step["kinds"]
    assert set(step["kinds"]) <= set(sess.TRANSFER_KINDS)
    assert sess.review_step(graph, _unit(db, "py-loops", 3, reviews=1)) == {
        "type": "review",
        "topic_id": "py-loops",
        "level": 3,
    }


def test_recall_levels_stay_quick(db, graph):
    unit = _unit(db, "py-functions", 2, reviews=2)
    assert "kinds" not in sess.review_step(graph, unit)


def test_the_daily_plan_and_the_overnight_stock_up_ask_the_same(db, graph):
    from swe_tutor.llm import batch

    _unit(db, "py-functions", 3, reviews=2)
    planned = [st for st in sess.plan_daily(db, graph, consume_recall=False) if st["type"] == "review"]
    assert any(st.get("transfer") for st in planned)
    stock = [st for st in batch.stockup_steps(db, graph) if st["type"] == "review"]
    assert any(st.get("transfer") for st in stock)


def test_a_transfer_review_takes_longer_in_the_plan():
    quick = {"type": "review", "topic_id": "py-loops", "level": 3}
    assert sess._step_minutes({**quick, "transfer": True, "kinds": ["fix"]}) > sess._step_minutes(quick)


def test_a_missed_transfer_review_comes_back_as_a_quick_one(db):
    s = StudySession(kind="daily", state={"queue": [], "requeued": []})
    db.add(s)
    db.flush()
    sess._requeue_review(
        s, {"type": "review", "topic_id": "py-functions", "level": 3, "transfer": True, "kinds": ["fix"]}
    )
    assert s.state["queue"] == [{"type": "review", "topic_id": "py-functions", "level": 3}]
