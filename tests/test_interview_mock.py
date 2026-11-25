"""General timed mock interviews (engine/interview_mock.py): knowledge questions, a coding question
with hidden tests and a whole design question, fitted to the length you choose, from an
application's questions or the built-in practice bank; one timer, marks held back, a debrief by
round. The timer, the hold-back and the debrief are shared with codebase mocks (engine/mock.py)."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from test_interview_import import PROFILE

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import Item, JobApplication
from swe_tutor.engine import interview, interview_import, interview_mock, method_import, mock
from swe_tutor.engine import session as study

SHIPPED = PROJECT_ROOT / "curriculum" / "interview"


@pytest.fixture
def app(db, graph, tmp_path) -> JobApplication:
    method_import.import_method(db, graph, SHIPPED, run_code=False)  # the built-in practice bank
    profiles = tmp_path / "interviews" / "profiles"
    profiles.mkdir(parents=True)
    (profiles / "acme.yaml").write_text(PROFILE)
    interview_import.import_profiles(db, graph, profiles)
    return db.scalars(select(JobApplication).where(JobApplication.slug != interview.PRACTICE_SLUG)).one()


def _items(db, steps):
    return [db.get(Item, st["item_id"]) for st in steps]


def test_a_mock_asks_knowledge_then_coding_then_a_whole_design_question(db, app):
    s = interview_mock.start_mock(db, app, 90, ["knowledge", "coding", "design"])
    steps = s.state["queue"]
    assert s.kind == "interview" and mock.is_mock(s) and s.state["mock"]["minutes"] == 90
    rounds = [st["round"] for st in steps]
    assert rounds == sorted(rounds, key=["knowledge", "coding", "design"].index)  # in that order
    assert all(st["mock"] and st["budget"] > 0 and st["item_id"] for st in steps)
    items = _items(db, steps)
    coding = [i for st, i in zip(steps, items, strict=True) if st["round"] == "coding"]
    assert len(coding) == 1 and coding[0].kind == "code" and coding[0].data["tests"]  # hidden tests decide it
    knowledge = [i for st, i in zip(steps, items, strict=True) if st["round"] == "knowledge"]
    assert 1 <= len(knowledge) <= interview_mock.KNOWLEDGE_QUESTIONS and all(i.kind != "linkout" for i in knowledge)
    design = [st for st in steps if st["round"] == "design"]
    stages = interview.set_items(db, db.get(Item, design[0]["item_id"]))
    assert len(design) == len(stages) > 1  # every section of one question
    assert design[0]["unit_start"] and design[-1]["unit_end"] and not design[0]["unit_end"]
    assert sum(st["budget"] for st in steps) <= 90


def test_what_does_not_fit_the_length_is_left_out_and_said(db, app):
    s = interview_mock.start_mock(db, app, 45, ["knowledge", "coding", "design"])
    assert "design" not in {st["round"] for st in s.state["queue"]}
    assert any(d.startswith("design") for d in s.state["mock"]["dropped"])
    with pytest.raises(ValueError):
        interview_mock.start_mock(db, app, 20, ["coding"])
    with pytest.raises(ValueError):
        interview_mock.start_mock(db, app, 60, ["behavioural"])


def test_knowledge_rounds_ask_real_questions_not_key_term_checks(db, app):
    """A key-term check is a one-minute card-and-question from drills, taught first: not a mock question."""
    s = interview_mock.start_mock(db, app, 60, ["knowledge", "coding"])
    knowledge = [db.get(Item, st["item_id"]) for st in s.state["queue"] if st["round"] == "knowledge"]
    assert knowledge and not any((i.data.get("interview") or {}).get("term") for i in knowledge)
    practice_only = interview_mock.start_mock(db, None, 60, ["knowledge", "coding"])
    assert all(not (db.get(Item, st["item_id"]).data.get("interview") or {}).get("term")
               for st in practice_only.state["queue"])


def test_without_an_application_it_draws_on_the_practice_bank(db, app):
    s = interview_mock.start_mock(db, None, 60, ["coding"])
    practice = interview.practice_app(db)
    assert s.state["queue"] and all(st["application_id"] == practice.id for st in s.state["queue"])


def test_a_mock_is_not_topped_up_and_its_marks_wait_for_the_debrief(db, graph, app):
    s = interview_mock.start_mock(db, app, 60, ["knowledge", "coding"])
    planned = len(s.state["queue"])
    interview.refill(db, graph, s)
    assert len(s.state["queue"]) == planned  # a drill keeps two queued; a mock asks only what it planned
    held = mock.hold(s, {"attempt_id": 1, "item_id": 2, "score": 0.9, "feedback": {"verdict": "correct"}})
    assert held["held"] and held["score"] is None and held["feedback"] == {}


def test_time_up_ends_it_and_the_debrief_counts_what_was_not_reached(db, app):
    s = interview_mock.start_mock(db, app, 60, ["knowledge", "coding"])
    state = study._state(s)
    state["mock"]["deadline"] = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    study._save(s, state)
    db.flush()
    assert study.current(db, s)["type"] == "complete"
    d = s.summary["mock"]
    assert d["out_of_time"] and d["questions"] and all(not q["reached"] and q["score"] == 0 for q in d["questions"])
    assert {q["task"] for q in d["questions"]} <= {"knowledge", "coding"}  # the debrief goes by round
    assert d["score"] == 0


def test_the_api_starts_one_and_says_what_was_left_out(db, app):
    from swe_tutor.api.interviews import MockBody, start_mock

    r = start_mock(MockBody(application_id=app.id, minutes=45, rounds=["knowledge", "coding", "design"]), db)
    assert r["session_id"] and r["steps"] and any(d.startswith("design") for d in r["dropped"])
    assert interview_mock.MOCK_LENGTHS == (45, 60, 90)
