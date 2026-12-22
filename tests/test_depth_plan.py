"""The learner's depth plan (a T-shape), the pause on new topics while too many are open, keeping
going past the plan, and reviews of a new topic's prerequisites brought forward."""

from datetime import UTC, datetime, timedelta

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.curriculum import depth
from swe_tutor.curriculum.loader import load_curriculum
from swe_tutor.db.models import Attempt, Item, StudySession, Topic, Track
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import mastery, pace, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import FrontierItem
from swe_tutor.engine.graph import load_graph

PLAN = {"deep_tracks": ["ai-eng"], "deep_level": 4, "breadth_level": 3, "deep_weight": 1.5, "wip_limit": 2}


def _with_plan(db, plan=PLAN):
    set_setting(db, "depth_plan", plan)
    load_curriculum(db, PROJECT_ROOT / "curriculum")
    return load_graph(db)


# ---------------------------------------------------------------- the depth plan


def test_without_a_plan_the_curriculum_targets_stand(db):
    assert db.get(Topic, "ai-llm-basics").target_level < 4
    assert db.get(Topic, "py-oop-design").target_level == 4


def test_deep_tracks_go_deeper_and_the_rest_stop_at_breadth(db):
    weight = db.get(Track, "ai-eng").weight
    _with_plan(db)
    assert db.get(Topic, "ai-llm-basics").target_level == 4  # deep: lifted
    assert db.get(Topic, "py-oop-design").target_level == 3  # breadth: capped
    assert db.get(Track, "ai-eng").weight == weight * 1.5
    # Repo and interview-drill tracks keep their own targets.
    drill = db.query(Topic).filter(Topic.track_id == "interviewing").first()
    assert drill.target_level == load_graph(db).topics[drill.id].target_level
    # Taking the plan away restores the curriculum's.
    _with_plan(db, None)
    assert db.get(Topic, "ai-llm-basics").target_level < 4 and db.get(Track, "ai-eng").weight == weight


def test_a_breadth_topic_never_drops_below_what_a_topic_built_on_it_needs():
    assert depth.effective_target("python", 4, needed=4, plan=PLAN) == 4
    assert depth.effective_target("python", 4, needed=2, plan=PLAN) == 3
    assert depth.effective_target("ai-eng", 3, needed=0, plan=PLAN) == 4
    assert depth.effective_target("ai-eng", 5, needed=0, plan=PLAN) == 5  # never lowered
    assert depth.effective_target("python", 4, needed=0, plan=None) == 4


def test_a_plan_must_name_real_tracks_and_sensible_levels():
    known = {"ai-eng", "python", "t1", "t2", "t3", "t4", "t5"}
    assert depth.validate(PLAN, known) == PLAN
    assert depth.validate(None, known) is None
    for bad in (
        {**PLAN, "deep_tracks": ["nope"]},
        {**PLAN, "deep_level": 6},
        {**PLAN, "breadth_level": 0},
        {**PLAN, "wip_limit": 0},
        {**PLAN, "deep_tracks": ["t1", "t2", "t3", "t4", "t5"]},  # more than MAX_DEEP_TRACKS
    ):
        try:
            depth.validate(bad, known)
        except ValueError:
            continue
        raise AssertionError(f"accepted {bad}")


def test_a_saved_plan_with_more_deep_tracks_than_allowed_still_applies(db):
    from swe_tutor.curriculum.loader import is_repo_track

    many = [t.id for t in db.query(Track).filter(Track.subject_id == "swe") if t.id != "interviewing"
            and not is_repo_track(t.id)][: depth.MAX_DEEP_TRACKS + 2]
    _with_plan(db, {**PLAN, "deep_tracks": many})  # chosen before the cap: kept until you change it
    assert all(db.get(Topic, t.id).target_level >= 4 for t in db.query(Topic).filter(Topic.track_id == many[-1]))


# ---------------------------------------------------------------- pause new topics while many are open


def _entry(topic, started, goal=False):
    return FrontierItem(
        topic_id=topic, level=1, track_id="python", priority=1.0, in_progress=started, toward_goal=goal
    )


def test_new_topics_pause_while_too_many_are_open(graph):
    frontier = [_entry("py-loops", False), _entry("tool-shell", True), _entry("net-http", True)]
    picks = sess.pick_topics(graph, frontier, 3, None, wip=(2, 2))
    assert [p.topic_id for p in picks] == ["tool-shell", "net-http"]
    # Below the limit, new topics come in as before.
    assert "py-loops" in [p.topic_id for p in sess.pick_topics(graph, frontier, 3, None, wip=(1, 2))]
    # A goal's topics wait too: applications alone can set dozens of goals (tests/test_daily_order.py).
    frontier[0] = _entry("py-loops", False, goal=True)
    assert "py-loops" not in [p.topic_id for p in sess.pick_topics(graph, frontier, 3, None, wip=(2, 2))]


def test_the_pause_never_leaves_a_session_with_nothing_new_to_learn(graph):
    # Every open topic is resting (filtered out before picking): one new topic opens anyway.
    picks = sess.pick_topics(graph, [_entry("py-loops", False), _entry("dsa-sorting", False)], 3, None, wip=(5, 2))
    assert len(picks) == 1


# ---------------------------------------------------------------- keep going


def test_keep_going_deepens_a_deep_topic_when_the_plan_has_run_out(db, monkeypatch):
    _with_plan(db)
    for level in range(1, 5):
        mastery.infer_known(db, "ai-llm-basics", level)
    monkeypatch.setattr(sess, "plan_daily", lambda *a, **k: [])
    s = sess.start_daily(db, minutes=15, more=True)
    assert {(st["topic_id"], st["level"]) for st in s.state["queue"] if st["type"] != "review"} == {
        ("ai-llm-basics", 5)
    }


def test_keep_going_reviews_early_when_nothing_is_left_to_learn(db, monkeypatch):
    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 1, now - timedelta(days=2))
    unit.due = now + timedelta(days=1)
    monkeypatch.setattr(sess, "plan_daily", lambda *a, **k: [])
    monkeypatch.setattr(sess, "_deepen_candidates", lambda *a, **k: [])
    s = sess.start_daily(db, minutes=15, more=True)
    [step] = s.state["queue"]
    assert (step["type"], step["topic_id"], step["level"]) == ("review", "py-loops", 1)


def test_keep_going_skips_the_coding_block_already_done_today(db, graph, monkeypatch):
    monkeypatch.setattr(
        sess,
        "coding_block",
        lambda db, graph, edges: [{"type": "coding", "topic_id": "py-loops", "level": 2, "stage": "predict"}],
    )
    assert any(st["type"] == "coding" for st in sess.plan_daily(db, graph))
    assert not any(st["type"] == "coding" for st in sess.plan_daily(db, graph, coding=False))



def test_two_sessions_on_one_day_dont_rest_a_level(db):
    now = datetime.now(UTC).replace(hour=20)
    item = Item(topic_id="tool-shell", level=3, kind="short", prompt="q", model="fake", data={})
    db.add(item)
    db.flush()
    for minutes_ago in (90, 10):
        s = StudySession(kind="daily", started_at=now - timedelta(minutes=minutes_ago), state={}, summary={})
        db.add(s)
        db.flush()
        db.add(
            Attempt(
                item_id=item.id,
                session_id=s.id,
                context="practice",
                response={},
                score=0.4,
                feedback={},
                created_at=now - timedelta(minutes=minutes_ago),
            )
        )
    db.flush()
    resting, _ = pace.levels(db, {"tool-shell": 2}, now)
    assert ("tool-shell", 3) not in resting


# ---------------------------------------------------------------- prerequisites brought forward


def test_a_new_topic_first_reviews_its_unconfirmed_prerequisites(db, graph):
    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 1, now - timedelta(days=2))
    unit.due = now + timedelta(days=3)  # not due yet, never reviewed since it was learned
    steps = sess.prerequisite_reviews(db, graph, "py-functions", now, queued=set())
    assert steps == [{"type": "review", "topic_id": "py-loops", "level": 1, "pulled_forward": True}]
    # Not twice, not once confirmed, and not for a review just done.
    assert sess.prerequisite_reviews(db, graph, "py-functions", now, queued={("py-loops", 1)}) == []
    unit.last_review = now - timedelta(hours=2)
    assert sess.prerequisite_reviews(db, graph, "py-functions", now, queued=set()) == []


def test_at_most_two_prerequisites_are_brought_forward(db, graph):
    now = scheduler.now_utc()
    edges = graph.prereqs["py-functions"]
    for e in edges:
        for level in range(1, e.required_level + 1):
            u = scheduler.ensure_unit(db, e.prereq_id, level, now - timedelta(days=2))
            u.due = now + timedelta(days=3)
    assert len(sess.prerequisite_reviews(db, graph, "py-functions", now, queued=set())) <= sess.PULL_FORWARD_MAX
