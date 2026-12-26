"""Custom sessions ("Study something specific"): pick topics or a track and a number of minutes;
the session checks and teaches what they build on, then takes them as deep as it can. The minutes
set what the session sets out to do, and it runs until that's done or you end it."""

from datetime import UTC, datetime, timedelta

import pytest

from swe_tutor.db.models import Item, ReviewUnit
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import custom, mastery, scheduler
from swe_tutor.engine import session as sess


def _right(db, s):
    step = sess.current(db, s)
    assert step["type"] == "item", step
    return step, sess.submit(db, s, {"choice": db.get(Item, step["item"]["id"]).data["answer_index"]}, 3, 20_000)


def _wrong(db, s):
    step = sess.current(db, s)
    assert step["type"] == "item", step
    return step, sess.submit(db, s, {"choice": 1}, 2, 20_000)


def test_a_track_stands_for_its_topics_and_interview_technique_is_left_out(db, graph):
    picks = custom.picks(graph, ["iv-design-requirements", "py-running-code"], ["databases"])
    assert "py-running-code" in picks and "db-sql-basics" in picks and "db-scale-capstone" in picks
    assert "iv-design-requirements" not in picks  # taught inside interview drills
    assert picks.index("db-sql-basics") < picks.index("db-sql-joins")  # curriculum order


def test_another_subjects_topics_cant_be_picked(db, graph):
    assert custom.picks(graph, ["psy-science"], []) == []  # psychology is off by default
    with pytest.raises(ValueError):
        custom.start(db, ["psy-science"], [], 30)


def test_prerequisites_come_first_and_only_as_deep_as_needed(db, graph):
    plan = custom.plan(db, graph, ["db-sql-basics"], [], 600)
    levels = [(e["topic_id"], e["level"]) for e in plan.path]
    # db-sql-basics needs py-values-types at L2, which needs py-running-code at L3.
    assert [lv for lv in levels if lv[0] == "py-running-code"] == [("py-running-code", n) for n in (1, 2, 3)]
    assert [lv for lv in levels if lv[0] == "py-values-types"] == [("py-values-types", 1), ("py-values-types", 2)]
    first_pick = levels.index(("db-sql-basics", 1))
    assert first_pick == 5 and all(t != "db-sql-basics" for t, _ in levels[:first_pick])
    # The pick goes to its target, then on to the deepest level.
    assert [lv for t, lv in levels if t == "db-sql-basics"] == [1, 2, 3, 4, 5]
    # Each prerequisite is checked once, before it's taught; the picks themselves aren't.
    assert [(e["topic_id"], e["level"]) for e in plan.path if e["check"]] == [
        ("py-running-code", 1),
        ("py-values-types", 1),
    ]


def test_the_minutes_decide_how_much_the_session_sets_out_to_do(db, graph):
    short = custom.plan(db, graph, ["db-sql-basics"], [], 15)
    long = custom.plan(db, graph, ["db-sql-basics"], [], 120)
    assert 1 <= len(short.goal) < len(long.goal) <= len(long.path)
    assert short.total_minutes == long.total_minutes > long.session_minutes > short.session_minutes
    assert len(custom.plan(db, graph, ["db-sql-basics"], [], 1).goal) == 1  # never nothing to do


def test_picks_are_interleaved(db, graph):
    plan = custom.plan(db, graph, ["py-running-code", "math-vectors"], [], 600)
    topics = [e["topic_id"] for e in plan.path][:4]
    assert topics[0] != topics[1] and topics[:2] == topics[2:]


def test_a_known_topic_is_not_planned(db, graph):
    for lvl in range(1, 6):
        mastery.infer_known(db, "py-running-code", lvl)
    with pytest.raises(ValueError):
        custom.start(db, ["py-running-code"], [], 30)


def test_the_session_starts_with_a_check_and_no_reviews(db, graph, fake_llm):
    mastery.infer_known(db, "math-vectors", 1)
    scheduler.ensure_unit(db, "math-vectors", 1)
    db.get(ReviewUnit, ("math-vectors", 1)).due = datetime.now(UTC) - timedelta(days=1)
    s = custom.start(db, ["db-sql-basics"], [], 30)
    assert s.kind == "custom"
    step = sess.current(db, s)
    assert step["type"] == "item" and step["context"] == "testout" and step["topic"]["id"] == "py-running-code"
    assert step["step"]["level"] == 3  # checked at the depth that's needed
    assert not any(st["type"] == "review" for st in s.state["queue"])


def test_a_passed_check_skips_the_teaching(db, graph, fake_llm):
    s = custom.start(db, ["db-sql-basics"], [], 120)
    _right(db, s)
    sess.advance(db, s)
    _right(db, s)
    assert mastery.topic_edges(db).get("py-running-code", 0) == 3
    nxt = sess.advance(db, s)
    assert nxt["topic"]["id"] == "py-values-types" and nxt["context"] == "testout"


def test_time_a_passed_check_saves_goes_back_into_the_goal(db, graph, fake_llm):
    """Sized as if the check were missed (its levels taught), 60 minutes covers only
    py-running-code; passed in two questions, the goal takes in what comes next instead of ending."""
    s = custom.start(db, ["db-sql-basics"], [], 60)
    assert {g["topic_id"] for g in s.state["custom"]["goal"]} == {"py-running-code"}
    _right(db, s)
    sess.advance(db, s)
    _right(db, s)
    nxt = sess.advance(db, s)
    assert nxt["topic"]["id"] == "py-values-types" and nxt["context"] == "testout"
    assert {g["topic_id"] for g in s.state["custom"]["goal"]} == {"py-running-code", "py-values-types"}


def test_slow_going_adds_nothing_to_the_goal(db, graph, fake_llm):
    s = custom.start(db, ["py-running-code"], [], 30)  # L1 only (20 of ~33 minutes)
    goal = list(s.state["custom"]["goal"])
    state = s.state
    state["custom"]["blocks"] = {"py-running-code:1": 2}  # taught twice already
    s.state = {**state, "queue": [], "current": None}
    from swe_tutor.engine.graph import load_graph

    custom.refill(db, load_graph(db), s)
    assert s.state["custom"]["goal"] == goal


def test_a_missed_check_teaches_the_topic(db, graph, fake_llm):
    s = custom.start(db, ["db-sql-basics"], [], 60)
    _wrong(db, s)
    nxt = sess.advance(db, s)
    assert nxt["topic"]["id"] == "py-running-code" and nxt["step"]["level"] == 1
    assert nxt["type"] == "lesson" or nxt.get("context") == "pretest"


def test_it_runs_past_its_minutes_and_ends_when_its_goal_is_met(db, graph, fake_llm):
    s = custom.start(db, ["py-running-code"], [], 15)
    assert s.state["custom"]["goal"] == [{"topic_id": "py-running-code", "level": 1, "check": False}]
    s.started_at = datetime.now(UTC) - timedelta(hours=2)  # long past its 15 minutes
    assert sess.current(db, s)["type"] == "item"
    mastery.infer_known(db, "py-running-code", 1)
    sess.skip(db, s, retire=False)
    done = sess.current(db, s)
    assert done["type"] == "complete"
    recap = done["summary"]["custom"]
    assert recap["goal_done"] == recap["goal_total"] == 1
    assert recap["picks"] == {"topics": ["py-running-code"], "tracks": []}
    assert recap["path_left"] == 4  # L2-L5 still to go


def test_a_resting_level_is_dropped_and_the_session_carries_on(db, graph, fake_llm, monkeypatch):
    s = custom.start(db, ["py-running-code", "math-vectors"], [], 75)  # long enough for both
    from swe_tutor.engine import pace

    real = pace.levels

    def resting(db, edges, **kw):
        rest, reteach = real(db, edges, **kw)
        return {**rest, ("py-running-code", 1): datetime.now(UTC) + timedelta(days=1)}, reteach

    monkeypatch.setattr(pace, "levels", resting)
    s.state = {**s.state, "queue": [], "current": None}
    step = sess.current(db, s)
    assert step["topic"]["id"] == "math-vectors"
    assert [(d["topic_id"], d["level"]) for d in s.state["custom"]["dropped"]] == [("py-running-code", 1)]


def test_a_shelved_track_can_be_picked_and_stays_out_of_daily_sessions(db, graph, fake_llm):
    set_setting(db, "shelved_tracks", ["maths"])
    s = custom.start(db, ["math-vectors"], [], 30)
    assert sess.current(db, s)["topic"]["id"] == "math-vectors"
    from swe_tutor.engine.graph import load_graph

    daily = sess.plan_daily(db, load_graph(db), consume_recall=False)
    assert not any(st.get("topic_id") == "math-vectors" for st in daily)


@pytest.mark.parametrize(("style", "allowed"), [("quick", {"mcq", "short"}), ("hands_on", {"predict_output"})])
def test_the_question_style_sets_practice_kinds(db, graph, fake_llm, style, allowed):
    s = custom.start(db, ["py-running-code"], [], 30, style=style)
    practice = [st for st in s.state["queue"] if st["type"] == "practice"]
    assert practice and all(set(st["kinds"]) == allowed for st in practice)


def test_a_style_with_nothing_to_offer_leaves_the_usual_mix(db, graph):
    assert custom.style_kinds(graph, "net-internet-basics", 1, "hands_on") is None  # mcq and short only
    assert custom.style_kinds(graph, "py-running-code", 1, "mixed") is None


def test_making_picks_goals_adds_the_furthest_ones(db, graph, fake_llm):
    custom.start(db, ["db-sql-basics", "db-sql-joins"], [], 30, make_goals=True)
    assert get_setting(db, "goals") == ["db-sql-joins"]  # sql-basics is on the way to it


def test_recent_and_saved_picks(db, graph, fake_llm):
    custom.start(db, ["db-sql-basics"], [], 30)
    custom.start(db, [], ["databases"], 45, style="quick", save_as="Databases")
    custom.start(db, ["db-sql-basics"], [], 20)  # the same pick again moves to the top
    listed = custom.saved_picks(db, graph)
    assert [r["name"] for r in listed["saved"]] == ["Databases"]
    assert listed["saved"][0]["style"] == "quick" and listed["saved"][0]["minutes"] == 45
    recent = listed["recent"]
    assert [r["topics"] for r in recent] == [["db-sql-basics"], []]
    assert recent[0]["minutes"] == 20 and recent[0]["levels_left"] > 0
    assert recent[0]["title"] == graph.topics["db-sql-basics"].name
    custom.forget_pick(db, "Databases")
    assert custom.saved_picks(db, graph)["saved"] == []


def test_starting_one_ends_the_open_session(db, graph, fake_llm):
    old = sess.start_daily(db)
    new = custom.start(db, ["py-running-code"], [], 30)
    assert old.ended_at is not None and new.ended_at is None


# ---------------------------------------------------------------- what's left, as it's shown


def _shown(db, graph, s):
    return sess.study_progress(db, graph, s, s.state.get("current"))


def test_progress_covers_the_whole_goal_not_just_what_is_queued(db, graph, fake_llm):
    s = custom.start(db, ["db-sql-basics"], [], 180)
    planned = custom.plan(db, graph, ["db-sql-basics"], [], 180)
    sess.current(db, s)
    shown = _shown(db, graph, s)
    assert shown["goal"] == {"total": len(planned.goal), "left": len(planned.goal)}
    assert shown["minutes_left"] == pytest.approx(planned.session_minutes, abs=3)
    taught = [(b["topic_id"], b["level"]) for b in shown["outlook"] if b["kind"] == "new"]
    assert taught == [(g["topic_id"], g["level"]) for g in planned.goal]  # in order, each once


def test_a_prerequisites_check_comes_before_its_lessons_in_the_plan(db, graph, fake_llm):
    s = custom.start(db, ["db-sql-basics"], [], 180)
    sess.current(db, s)
    blocks = [(b["kind"], b["topic_id"]) for b in _shown(db, graph, s)["outlook"]]
    # Its second question is still queued: one check, not two.
    assert blocks[0] == ("check", "py-running-code") and blocks.count(("check", "py-running-code")) == 1
    assert blocks.index(("check", "py-values-types")) < blocks.index(("new", "py-values-types"))
    assert ("check", "db-sql-basics") not in blocks  # the pick itself is taught, not checked


def test_a_queued_level_is_not_planned_twice(db, graph, fake_llm):
    s = custom.start(db, ["py-running-code"], [], 120)
    sess.current(db, s)
    levels = [b["level"] for b in _shown(db, graph, s)["outlook"]]
    assert levels == [g["level"] for g in s.state["custom"]["goal"]]


def test_a_level_counts_as_learned_at_once(db, graph, fake_llm):
    s = custom.start(db, ["py-running-code"], [], 120)
    sess.current(db, s)
    before = _shown(db, graph, s)
    mastery.infer_known(db, "py-running-code", 1)  # its block is still queued: nothing refilled yet
    after = _shown(db, graph, s)
    assert after["goal"]["left"] == before["goal"]["left"] - 1
    assert not any(b["level"] == 1 for b in after["outlook"])


def test_a_dropped_level_leaves_the_plan(db, graph, fake_llm):
    s = custom.start(db, ["py-running-code", "math-vectors"], [], 180)
    sess.current(db, s)
    c = dict(s.state["custom"])
    gone = c["goal"][-1]
    s.state = {**s.state, "custom": {**c, "dropped": [{"topic_id": gone["topic_id"], "level": gone["level"], "why": "stuck"}]}}
    shown = _shown(db, graph, s)
    assert shown["goal"]["left"] == len(c["goal"]) - 1
    assert (gone["topic_id"], gone["level"]) not in [(b["topic_id"], b["level"]) for b in shown["outlook"]]


def test_topics_you_can_start_come_first_and_each_other_pick_follows_what_it_builds_on(db, graph):
    plan = custom.plan(db, graph, ["db-sql-basics", "math-vectors"], [], 6000)
    levels = [(e["topic_id"], e["level"]) for e in plan.path]
    target = graph.topics["math-vectors"].target_level
    # math-vectors needs nothing first; db-sql-basics needs py-running-code L3 and py-values-types L2.
    assert levels[:target] == [("math-vectors", n) for n in range(1, target + 1)]
    chain = levels.index(("py-running-code", 1))
    assert chain == target and levels.index(("db-sql-basics", 1)) == chain + 5


def test_a_hard_level_right_for_today_counts_as_done_and_opens_what_builds_on_it(db, graph, fake_llm):
    s = custom.start(db, ["db-sql-basics"], [], 180)
    goal = s.state["custom"]["goal"]
    assert goal[0] == {"topic_id": "py-running-code", "level": 1, "check": True}
    row = mastery.get_or_create(db, "py-running-code", 1)
    row.alpha, row.beta, row.direct_attempts, row.provisional_since = 11.0, 1.0, 20, datetime.now(UTC)
    db.flush()
    s.state = {**s.state, "queue": [], "current": None}
    nxt = sess.current(db, s)
    assert (nxt["topic"]["id"], nxt["step"]["level"]) == ("py-running-code", 2)
    assert not s.state["custom"]["dropped"]
    shown = _shown(db, graph, s)["goal"]
    assert shown["left"] == shown["total"] - 1  # (the time it saved went back into the goal)
