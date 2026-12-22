"""What a daily session puts first (it's often stopped early), which topics it takes while too many
are open, and that re-tests a session didn't reach come back."""

from datetime import timedelta

from swe_tutor.db.models import Attempt, Item, StudySession
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import FrontierItem

NOW = scheduler.now_utc


def _entry(topic, started, level=1, goal=False, priority=1.0):
    return FrontierItem(topic_id=topic, level=level, track_id="python", priority=priority, in_progress=started,
                        toward_goal=goal)


def _answered(db, topic, level=1, context="practice", score=1.0, days_ago=0.0, session_id=None):
    item = Item(topic_id=topic, level=level, kind="short", prompt=f"q {id(object())}", model="fake", data={})
    db.add(item)
    db.flush()
    a = Attempt(item_id=item.id, session_id=session_id, context=context, response={}, score=score, feedback={},
                created_at=NOW() - timedelta(days=days_ago))
    db.add(a)
    db.flush()
    return a


def _due(db, topic, days_since, overdue=1.0):
    """A learned L1 last reviewed days_since ago and due `overdue` days ago."""
    mastery.infer_known(db, topic, 1)
    unit = scheduler.ensure_unit(db, topic, 1, NOW() - timedelta(days=days_since))
    unit.due = NOW() - timedelta(days=overdue)
    db.flush()
    return unit


# ---------------------------------------------------------------- the first review of a learned level


def test_an_ordinary_level_gets_the_schedules_own_first_review(db, graph, no_concepts):
    s = StudySession(kind="daily", state={"queue": [], "history": []}, summary={})
    db.add(s)
    for _ in range(3):
        a = _answered(db, "py-loops")
        sess.apply_learning(db, s, graph, {"type": "practice", "topic_id": "py-loops", "level": 1}, a.item, a)
    unit = db.get(scheduler.ReviewUnit, ("py-loops", 1))
    assert unit is not None
    assert unit.due.isoformat()[:19] == unit.card["due"][:19]  # not pulled forward: that's for hard levels


# ---------------------------------------------------------------- the order


def test_the_reviews_most_at_risk_come_first_then_the_topic_nearest_its_target(db, graph, monkeypatch):
    for i, topic in enumerate(["py-running-code", "tool-editor", "net-internet-basics", "math-vectors", "sys-binary-data",
                               "db-relational-model"]):
        if topic in graph.topics:
            _due(db, topic, days_since=3 + 5 * i, overdue=1)
    lead_topic = min((u for u in scheduler.due_units(db)), key=scheduler.retrievability).topic_id
    near = _entry("py-values-types", True, level=3)
    far = _entry("dsa-complexity", True, level=1)
    monkeypatch.setattr(sess, "compute_frontier", lambda *a, **k: [far, near])
    monkeypatch.setattr(sess, "coding_block", lambda db, graph, edges: [
        {"type": "coding", "topic_id": "py-running-code", "level": 1, "stage": "predict"}])
    miss = _answered(db, "tool-shell", score=0.0, days_ago=1)
    set_setting(db, "follow_ups", [{"attempt_id": miss.id, "topic_id": "tool-shell", "level": 1, "reason": "mistake",
                                    "due": (NOW() - timedelta(hours=1)).isoformat()}])
    steps = sess.plan_daily(db, graph, consume_recall=False)
    order = [(st["type"], st["topic_id"]) for st in steps]
    assert order[0] == ("review", lead_topic)
    first = {t: next(i for i, (k, _) in enumerate(order) if k == t) for t in ("lesson", "coding", "retest")}
    assert [k for k, _ in order[: sess.LEAD_REVIEWS]] == ["review"] * sess.LEAD_REVIEWS
    assert first["lesson"] < first["coding"] < first["retest"]
    assert order[first["lesson"]][1] == "py-values-types"  # L3 of 3: one level from done
    assert first["retest"] < next(i for i, o in enumerate(order) if o == ("lesson", "dsa-complexity"))


# ---------------------------------------------------------------- too many open


def test_over_the_limit_goals_wait_too_and_started_ones_nearest_done_come_first(graph):
    frontier = [
        _entry("py-loops", False, goal=True, priority=9),
        _entry("tool-shell", True, level=1, priority=5),
        _entry("net-http", True, level=graph.topics["net-http"].target_level, priority=1),
        _entry("db-sql-basics", True, level=1, goal=True, priority=0.5),
    ]
    picks = [p.topic_id for p in sess.pick_topics(graph, frontier, 3, None, wip=(3, 2))]
    assert picks == ["db-sql-basics", "net-http", "tool-shell"]  # toward a goal, then nearest its target


def test_over_the_limit_one_new_topic_a_week_still_opens(graph):
    frontier = [_entry("py-loops", False), _entry("dsa-sorting", False, goal=True), _entry("tool-shell", True),
                _entry("net-http", True)]
    picks = sess.pick_topics(graph, frontier, 3, None, wip=(2, 2), open_one=True)
    new = [p.topic_id for p in picks if not p.in_progress]
    assert new == ["dsa-sorting"] and len(picks) == 3  # one only, a goal's first


def test_a_topic_started_this_week_counts_and_an_older_one_doesnt(db, graph):
    assert sess.new_topic_due(db, graph, sess._topic_starts(db))
    _answered(db, "py-loops", days_ago=20)
    _answered(db, "py-loops", days_ago=1)  # carried on, not started, this week
    assert sess.new_topic_due(db, graph, sess._topic_starts(db))
    _answered(db, "tool-shell", days_ago=2)
    assert not sess.new_topic_due(db, graph, sess._topic_starts(db))


# ---------------------------------------------------------------- stopped early


def test_retests_a_session_didnt_reach_come_back(db, graph):
    miss = _answered(db, "tool-shell", score=0.0, days_ago=1)
    entry = {"attempt_id": miss.id, "topic_id": "tool-shell", "level": 1, "reason": "mistake",
             "due": (NOW() - timedelta(hours=1)).isoformat()}
    set_setting(db, "follow_ups", [entry])
    s = sess.start_daily(db)
    assert any(st["type"] == "retest" for st in s.state["queue"]) and get_setting(db, "follow_ups") == []
    sess.end(db, s)
    [back] = get_setting(db, "follow_ups")
    assert (back["attempt_id"], back["topic_id"], back["level"], back["reason"]) == (miss.id, "tool-shell", 1, "mistake")
    assert any(st["type"] == "retest" and st["of"] == miss.id for st in sess.follow_up_steps(db, consume=False))
    sess.end(db, s)  # a double click
    assert len(get_setting(db, "follow_ups")) == 1


def test_a_miss_in_the_session_replaces_the_unreached_retest(db, graph):
    miss = _answered(db, "tool-shell", score=0.0, days_ago=1)
    s = StudySession(kind="daily", state={"current": None, "history": [], "queue": [
        {"type": "retest", "topic_id": "tool-shell", "level": 1, "of": miss.id, "reason": "mistake"}]}, summary={})
    db.add(s)
    db.flush()
    again = _answered(db, "tool-shell", score=0.0, session_id=s.id)
    sess.end(db, s)
    assert [e["attempt_id"] for e in get_setting(db, "follow_ups")] == [again.id]
