"""Codebases: a timed mock interview. Orient, your chosen tasks, a defend exchange, then the
debrief, with one timer and the marks held back until the end (engine/codebase_mock.py)."""

from datetime import UTC, datetime, timedelta

import pytest
from test_codebase_prep import client, code, covered_track, items, repo  # noqa: F401 (fixtures)

from swe_tutor.engine import codebase_mock, mastery
from swe_tutor.engine import session as sess
from swe_tutor.engine.graph import load_graph


@pytest.fixture
def ready(db, repo):  # noqa: F811
    for t in ("be-api-design", "be-persistence", "rp-tinyshop-architecture"):
        for lvl in (1, 2):
            mastery.infer_known(db, t, lvl)
    for lvl in (1, 2, 3):
        mastery.infer_known(db, "rp-tinyshop-orders", lvl)
    return repo


@pytest.fixture
def marker(monkeypatch):
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import AnswerGrade, FollowUpChoice, PointJudgement, RubricGrade

    def fake(purpose, system, prompt, output, **_kw):
        if output is FollowUpChoice:
            return FollowUpChoice(choice=-1)
        marker_ = "Points (numbered):\n" if "Points (numbered):\n" in prompt else "Rubric (key points):\n"
        n = sum(1 for line in prompt.split(marker_, 1)[1].split("\n\n", 1)[0].splitlines() if line[:1].isdigit())
        if output is RubricGrade:
            return RubricGrade(
                score=1, verdict="correct", feedback="Fine.", rubric_hits=[], missing=[], misconceptions=[], points=[]
            )
        return AnswerGrade(
            points=[PointJudgement(met="yes", note="n") for _ in range(n)],
            misconceptions=[],
            feedback="Clear and tied to the code.",
        )

    monkeypatch.setattr(llm, "structured", fake)


def test_a_mock_orients_then_asks_one_question_per_task_then_defends(db, ready):
    q = items(db, ready)
    steps, dropped = codebase_mock.plan_mock(db, load_graph(db), ready, 45, ["review", "navigate", "history"])
    assert [st["prep"] for st in steps] == ["orient", "orient", "review", "navigate", "defend"]
    assert [db.get(type(q["t2"]), st["item_id"]).kind for st in steps[:2]] == ["locate", "trace"]
    assert steps[-1]["type"] == "interview" and steps[-1]["item_id"] == q["d1"].id
    assert steps[2]["level"] == 4 and steps[2]["item_id"] in {q["r1"].id, q["pr1"].id}  # the highest you're ready for
    assert all(st["mock"] and st["budget"] for st in steps)
    assert dropped == ["history (no questions)"]


def test_what_does_not_fit_the_length_is_left_out(db, ready, monkeypatch):
    monkeypatch.setitem(codebase_mock.BUDGET, "other", 20)
    steps, dropped = codebase_mock.plan_mock(db, load_graph(db), ready, 45, ["review", "navigate"])
    assert [st["prep"] for st in steps] == ["orient", "orient", "review", "defend"]
    assert dropped == ["navigate"]


def test_a_mock_holds_its_marks_back_until_the_debrief(db, ready, marker):
    s = codebase_mock.start_mock(db, ready, 45, ["review", "navigate"])
    seen = []
    for _ in range(10):
        cur = sess.current(db, s)
        if cur["type"] == "complete":
            break
        assert cur["progress"]["mock"]["minutes"] == 45 and cur["progress"]["past"] == 0
        kind = cur["item"]["kind"]
        from swe_tutor.db.models import Item

        item = db.get(Item, cur["item"]["id"])
        response = (
            {"text": item.data["answers"][0]}
            if kind == "locate"
            else {"lines": item.data["lines"]}
            if kind == "trace"
            else {"text": "Because of the code."}
        )
        result = codebase_mock.hold(s, sess.submit(db, s, response, confidence=3, duration_ms=90_000))
        if result.get("followup"):
            result = codebase_mock.hold(s, sess.submit(db, s, {"text": "More."}, confidence=3, duration_ms=30_000))
        assert result["held"] and result["score"] is None and result["feedback"] == {}
        seen.append(kind)
        sess.advance(db, s)
    assert len(seen) == 5
    debrief = s.summary["mock"]
    assert debrief["minutes"] == 45 and not debrief["out_of_time"] and len(debrief["questions"]) == 5
    assert all(r["reached"] and r["score"] is not None for r in debrief["questions"])
    assert [r["task"] for r in debrief["questions"]][:2] == ["orient", "orient"]
    assert debrief["questions"][-1]["feedback"] == "Clear and tied to the code."
    assert debrief["questions"][0]["minutes"] == 1.5 and debrief["questions"][0]["budget"] == 3
    # Once it's over, nothing is held.
    assert codebase_mock.hold(s, {"attempt_id": 1, "score": 0.5})["score"] == 0.5


def test_when_time_runs_out_the_rest_is_not_reached(db, ready, marker):
    s = codebase_mock.start_mock(db, ready, 30, ["review", "navigate"])
    cur = sess.current(db, s)
    from swe_tutor.db.models import Item

    item = db.get(Item, cur["item"]["id"])
    state = dict(s.state)
    state["mock"] = {**state["mock"], "deadline": (datetime.now(UTC) - timedelta(seconds=1)).isoformat()}
    s.state = state
    db.flush()
    # The answer you were on still counts...
    sess.submit(db, s, {"text": item.data.get("answers", ["x"])[0]}, confidence=3, duration_ms=60_000)
    sess.advance(db, s)
    # ...then the mock ends.
    assert sess.current(db, s)["type"] == "complete"
    debrief = s.summary["mock"]
    assert debrief["out_of_time"]
    reached = [r for r in debrief["questions"] if r["reached"]]
    assert len(reached) == 1 and len(debrief["questions"]) == 5
    assert debrief["score"] == round(reached[0]["score"] / 5, 3)  # not reached counts 0


def test_the_mock_api(client):  # noqa: F811
    assert client.post("/api/codebases/tinyshop/mock", json={"minutes": 20, "tasks": ["review"]}).status_code == 422
    assert client.post("/api/codebases/tinyshop/mock", json={"minutes": 30, "tasks": ["juggling"]}).status_code == 422
    r = client.post("/api/codebases/tinyshop/mock", json={"minutes": 30, "tasks": ["review", "history"]})
    assert r.status_code == 200 and r.json()["dropped"] == ["review (no questions)", "history (no questions)"]
    sid = r.json()["session_id"]
    step = client.get(f"/api/sessions/{sid}/current").json()
    assert step["progress"]["mock"]["minutes"] == 30
    assert client.get("/api/codebases/tinyshop").json()["prep"]["mock_lengths"] == [30, 45, 60]
