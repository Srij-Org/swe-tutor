"""The beginner stage: until 3 of a subject's topics are at level 2, its starting tracks come first and no lesson
opens with a question. And for anyone without a depth plan, short sessions take started topics to level 2 before
opening another."""

from datetime import UTC, datetime

import pytest

from swe_tutor.config import get_settings
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import StudySession
from swe_tutor.db.settings_store import DEFAULTS, set_setting
from swe_tutor.engine import custom, frontier, mastery
from swe_tutor.engine import session as sess
from swe_tutor.engine.frontier import FrontierItem, compute_frontier
from swe_tutor.engine.graph import load_graph


@pytest.fixture
def client(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


STARTS = {"maths", "python", "tooling"}
AT_TWO = {"py-running-code": 2, "tool-shell": 2, "math-vectors": 2}


@pytest.fixture(autouse=True)
def stage_on(monkeypatch):
    monkeypatch.setattr(frontier, "BEGINNER_TOPICS", 3)  # conftest has it off for the other tests


def test_the_stage_ends_at_three_topics_at_level_two(graph):
    assert frontier.beginner(graph, {}, "py-running-code")
    assert frontier.beginner(graph, {**AT_TWO, "tool-shell": 1}, "py-running-code")
    assert not frontier.beginner(graph, AT_TWO, "py-running-code")


def test_starting_tracks_come_first_until_then(graph):
    ready = compute_frontier(graph, {})
    first = [graph.topics[f.topic_id].track_id in STARTS for f in ready]
    assert first == sorted(first, reverse=True) and False in first  # they lead, and the rest are still there
    after = [graph.topics[f.topic_id].track_id in STARTS for f in compute_frontier(graph, AT_TWO)]
    assert after != sorted(after, reverse=True)


def test_a_goal_still_comes_before_the_starting_tracks(graph):
    goal = next(f.topic_id for f in compute_frontier(graph, {}) if f.track_id not in STARTS)
    assert compute_frontier(graph, {}, goals=[goal])[0].topic_id == goal


def test_what_opens_a_locked_starting_track_counts_as_one(db, monkeypatch):
    monkeypatch.setitem(DEFAULTS, "active_subjects", ["psychology"])
    graph = load_graph(db)
    assert {"psy-methods", "psy-learning", "psy-social"} <= graph.starts
    graph.starts = {"psy-social"}  # locked until a topic of another track is learned
    assert graph.topics[compute_frontier(graph, {})[0].topic_id].name == "Psychology as a science"


def test_no_question_before_the_lesson_in_the_stage(db, graph):
    assert "pretest" not in {st["type"] for st in sess.plan_daily(db, graph)}
    for t in AT_TWO:
        mastery.infer_known(db, t, 2)
    db.flush()
    steps = sess.plan_daily(db, graph)
    assert "pretest" in {st["type"] for st in steps}


def test_nor_in_a_session_on_something_specific(db, graph, fake_llm):
    s = custom.start(db, ["py-running-code"], [], 30)
    assert s.state["queue"][0]["type"] == "lesson"
    assert sess.start_focus(db, "tool-shell").state["queue"][0]["type"] == "lesson"


# ---------------------------------------------------------------- short sessions go deeper first


def _f(graph, tid, level, started=True):
    return FrontierItem(tid, level, graph.topics[tid].track_id, 1.0, started)


@pytest.mark.parametrize("minutes", [15, 30, 45])
def test_two_shallow_topics_are_finished_before_another_opens(graph, minutes):
    ready = [_f(graph, "math-vectors", 1, started=False), _f(graph, "tool-shell", 2), _f(graph, "py-running-code", 1)]
    assert [f.topic_id for f in sess.pick_topics(graph, ready, 2, minutes)] == ["py-running-code", "tool-shell"]


def test_one_shallow_topic_leaves_room_for_a_new_one(graph):
    ready = [_f(graph, "math-vectors", 1, started=False), _f(graph, "tool-shell", 3), _f(graph, "py-running-code", 1)]
    assert any(not f.in_progress for f in sess.pick_topics(graph, ready, 2, 30))


def test_a_full_session_or_a_depth_plan_goes_by_its_own_rule(graph):
    ready = [_f(graph, "math-vectors", 1, started=False), _f(graph, "tool-shell", 2), _f(graph, "py-running-code", 1)]
    assert any(not f.in_progress for f in sess.pick_topics(graph, ready, 2, None))
    assert any(not f.in_progress for f in sess.pick_topics(graph, ready, 2, 30, wip=(2, 8)))


def test_the_plan_keeps_the_least_learned_one_first(db, graph, monkeypatch):
    ready = [_f(graph, "tool-shell", 2), _f(graph, "py-running-code", 1), _f(graph, "math-vectors", 1, started=False)]
    monkeypatch.setattr(sess, "compute_frontier", lambda *a, **k: ready)
    steps = sess.plan_daily(db, graph, minutes=30, coding=False)
    assert {st["topic_id"] for st in steps if st["type"] == "lesson"} == {"py-running-code"}


# ---------------------------------------------------------------- the diagnostic, and Welcome


def _diagnosed(client):
    return client.get("/api/today", headers={"X-Tutor-Subject": "swe"}).json()["diagnosed_tracks"]


def test_starting_from_scratch_leaves_the_diagnostic_on_offer(client):
    now = datetime.now(UTC)
    with session_scope() as db:
        for track, questions in (("python", 0), ("maths", 6)):
            db.add(StudySession(kind="diagnostic", track_id=track, started_at=now, ended_at=now, state={}, summary={"questions": questions}))
    assert _diagnosed(client) == ["maths"]


def test_welcome_is_told_what_opens_a_locked_start(client):
    with session_scope() as db:
        set_setting(db, "active_subjects", ["psychology"])
    starts = {s["id"]: s["opens_after"] for x in client.get("/api/subjects").json()["subjects"] if x["id"] == "psychology"
              for s in x["starts"]}
    assert starts == {"psy-methods": [], "psy-learning": ["Experiments and causation"], "psy-social": ["Psychology as a science"]}
