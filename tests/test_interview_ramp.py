"""The interview ladder in drills (engine/ladder.py, engine/interview.py): technique taught first,
then one section at a time, building up to whole, timed questions; technique topics never leave
the drills."""

import shutil
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from test_interview_drills import Marker

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import InterviewCard, Item, JobApplication, ReviewUnit
from swe_tutor.engine import interview, ladder, mastery, method_import, scheduler
from swe_tutor.engine import session as study
from swe_tutor.engine.frontier import compute_frontier
from swe_tutor.llm import generate

SHIPPED = PROJECT_ROOT / "curriculum" / "interview"
CODING = """
questions:
  - import_key: t-easy
    round: coding
    topic_id: dsa-arrays-hashing
    kind: code
    difficulty: 1
    prompt: Return the number of distinct values in `xs`.
    reference_answer: "def distinct(xs):\\n    return len(set(xs))\\n"
    tests: "from solution import *\\ndef test_it():\\n    assert distinct([1, 1, 2]) == 2\\n"
    interview:
      points:
        - {point: "A set of the values", dimension: approach, tier: 1}
        - {point: "O(n) time and space", dimension: complexity, tier: 1}
        - {point: "Empty input", dimension: edge_cases, tier: 2}
  - import_key: t-medium
    round: coding
    topic_id: dsa-arrays-hashing
    kind: code
    difficulty: 2
    prompt: Return the most common value in `xs` (the smallest on a tie).
    reference_answer: "def common(xs):\\n    return min(set(xs), key=lambda x: (-xs.count(x), x))\\n"
    tests: "from solution import *\\ndef test_it():\\n    assert common([3, 1, 3, 1, 2]) == 1\\n"
    interview:
      points:
        - {point: "Count with a hash map", dimension: approach, tier: 1}
        - {point: "O(n) time", dimension: complexity, tier: 1}
"""


@pytest.fixture
def marker(monkeypatch):
    from swe_tutor.llm.client import llm

    m = Marker()
    monkeypatch.setattr(llm, "structured", m)
    return m


@pytest.fixture
def content(db, graph, tmp_path):
    folder = tmp_path / "interview"
    (folder / "lessons").mkdir(parents=True)
    (folder / "practice").mkdir()
    for path in (SHIPPED / "lessons").glob("*.yaml"):
        shutil.copy(path, folder / "lessons")
    for name in ("design-sections.yaml", "design-sets.yaml"):
        shutil.copy(SHIPPED / "practice" / name, folder / "practice")
    (folder / "practice" / "coding.yaml").write_text(CODING)
    report = method_import.import_method(db, graph, folder)
    assert report.errors == []
    return report


def make_app(db, graph, rounds: list[dict]) -> JobApplication:
    fit = interview.fit_profile(graph, {"rounds": rounds})
    app = JobApplication(
        slug=f"app-{len(rounds)}-{rounds[0]['type']}",
        source="manual",
        company="Beta Labs",
        role="Engineer",
        profile=fit.profile,
        debriefs=[],
        state={},
        reviewed_at=datetime.now(UTC),
    )
    db.add(app)
    db.flush()
    return app


@pytest.fixture
def design_app(db, graph, content):
    return make_app(db, graph, [{"type": "design", "minutes": 45}])


@pytest.fixture
def coding_app(db, graph, content):
    return make_app(db, graph, [{"type": "coding", "minutes": 30}])


def teach_everything(db, **rungs):
    state = interview.ladder_state(db)
    state["taught"] = [*ladder.SECTION_TOPICS, ladder.ML_TOPIC, *interview.CODING_TECHNIQUE.values()]
    for kind, rung in rungs.items():
        state = ladder.jump(state, kind, rung)
    interview.save_ladder(db, state)


def answer(db, s, response=None):
    """Answer the current question, follow-ups included, until it's marked; then move on."""
    r = study.submit(db, s, response or {"text": "my answer"}, 3, 60_000)
    while r.get("followup"):
        r = study.submit(db, s, {"text": "follow-up answer"}, 3, 20_000)
    study.advance(db, s)
    return r


def queued(s) -> list[dict]:
    return list(s.state.get("queue", []))


def test_a_new_learner_is_taught_the_first_section_then_asked_it_alone(db, design_app, marker):
    s = interview.start_drill(db, design_app)
    q = queued(s)
    assert q[0] == {
        "type": "lesson",
        "topic_id": "iv-design-requirements",
        "level": interview.LESSON_LEVEL,
        "style": "worked",
        "interview": design_app.id,
    }
    first = next(st for st in q if st["type"] == "interview")
    assert (first["rung"], first["section"], first["unit_start"], first["unit_end"]) == (1, 0, True, True)
    item = db.get(Item, first["item_id"])
    assert item.application_id == interview.practice_app(db).id and first["for_app"] == design_app.id
    assert not (item.data["interview"].get("set"))
    # Two units are queued ahead, but the lesson comes once.
    assert [st["topic_id"] for st in q if st["type"] == "lesson"] == ["iv-design-requirements"]

    step = study.current(db, s)
    assert step["type"] == "lesson" and step["lesson"]["title"] == "Scoping a design question"
    assert step["progress"]["questions"] == 0  # a drill counts questions, not lesson parts
    assert "iv-design-requirements" in interview.ladder_state(db)["taught"]
    assert "lesson" not in marker.calls  # written ahead: no model call


def test_rung_one_is_guided_and_climbs_section_by_section(db, design_app, marker):
    teach_everything(db)
    s = interview.start_drill(db, design_app)
    for section in range(ladder.SECTIONS):
        step = study.current(db, s)
        info = step["interview"]["ladder"]
        assert (info["rung"], info["section"], info["help"]) == (1, section, "guide")
        assert info["guide"]["skeleton"] and info["guide"]["checklist"] and info["givens"] == "" or section > 0
        assert step["interview"]["primer"] is None
        r = answer(db, s)
        assert r["score"] >= mastery.CORRECT_SCORE
    assert r["ladder"] == {
        "result": r["score"],
        "moved": "up",
        "rung": 2,
        "name": ladder.RUNG_NAMES["design"][2],
        "kind": "design",
    }
    # Units queued at rung 1 are dropped: the next question is a few sections of a whole one.
    step = study.current(db, s)
    assert step["interview"]["ladder"]["rung"] == 2 and step["interview"]["stage"] == 0


def test_a_poor_section_is_asked_again_and_its_material_counts_half(db, design_app, marker):
    teach_everything(db)
    marker.met = lambda point: "no"
    s = interview.start_drill(db, design_app)
    study.current(db, s)
    r = answer(db, s)
    assert r["score"] < ladder.POOR_BELOW and r["ladder"]["moved"] is None
    evidence = r["feedback"]["evidence"]
    technique = [e for e in evidence if e.get("technique")]
    assert technique == [
        {"topic_id": "iv-design-requirements", "level": 2, "score": r["score"], "primary": False, "technique": True}
    ]
    nxt = study.current(db, s)
    # After a miss: a lesson on the weakest material, then another requirements question.
    assert nxt["type"] == "lesson"
    queue = [st for st in queued(s) if st["type"] == "interview"]
    assert queue[0]["section"] == 0


def test_rung_two_asks_a_chunk_and_picks_a_question_up_where_it_was_left(db, design_app, marker):
    teach_everything(db, design=2)
    s = interview.start_drill(db, design_app)
    chunk = [st for st in queued(s) if st["type"] == "interview"][:3]
    assert [st["stage"] for st in chunk] == [0, 1, 2]
    assert [(st["unit_start"], st["unit_end"]) for st in chunk] == [(True, False), (False, False), (False, True)]
    step = study.current(db, s)
    assert step["interview"]["ladder"]["context"] == []
    answer(db, s)
    second = study.current(db, s)
    # Earlier sections' model answers are given at the guided rungs.
    assert second["interview"]["stage"] == 1
    assert second["interview"]["ladder"]["context"][0]["name"] == "Requirements"
    assert not second["interview"]["ladder"]["context"][0]["yours"]
    # A section skipped as broken (retired) is still given as context for the ones after it.
    db.get(Item, chunk[0]["item_id"]).retired = True
    db.flush()
    assert interview._earlier(db, db.get(Item, chunk[1]["item_id"]), own=False)[0]["name"] == "Requirements"
    db.get(Item, chunk[0]["item_id"]).retired = False
    study.end(db, s)

    s2 = interview.start_drill(db, design_app)
    resumed = [st for st in queued(s2) if st["type"] == "interview"]
    assert [st["stage"] for st in resumed[:2]] == [1, 2] and resumed[0]["set"] == chunk[0]["set"]


def test_the_top_rung_is_whole_unaided_and_on_one_clock(db, design_app, marker):
    teach_everything(db, design=4)
    s = interview.start_drill(db, design_app)
    whole = [st for st in queued(s) if st["type"] == "interview"]
    assert [st["stage"] for st in whole[:5]] == [0, 1, 2, 3, 4]
    assert not any(st["type"] == "lesson" for st in queued(s))
    first = study.current(db, s)["interview"]["ladder"]
    assert (first["help"], first["guide"], first["checklist"], first["timed"], first["tutor"]) == (
        None,
        None,
        [],
        True,
        False,
    )
    answer(db, s)
    second = study.current(db, s)["interview"]["ladder"]
    assert second["sitting"] == first["sitting"] and second["sitting"]["minutes"] == 45
    # Your own earlier answer is shown, not a model one.
    assert second["context"][0]["yours"] and "my answer" in second["context"][0]["text"]


def test_rung_three_shows_a_checklist_only(db, design_app, marker):
    teach_everything(db, design=3)
    s = interview.start_drill(db, design_app)
    info = study.current(db, s)["interview"]["ladder"]
    assert info["help"] == "checklist" and info["guide"] is None and info["checklist"]


def test_coding_starts_with_the_plan_only(db, coding_app, marker):
    s = interview.start_drill(db, coding_app)
    assert [st["topic_id"] for st in queued(s) if st["type"] == "lesson"] == ["iv-code-plan", "iv-code-complexity"]
    teach_everything(db)
    state = s.state
    state["queue"] = [st for st in state["queue"] if st["type"] != "lesson"]
    s.state = dict(state)
    step = study.current(db, s)
    info = step["interview"]["ladder"]
    assert (info["mode"], info["help"]) == ("plan", "guide") and db.get(Item, step["step"]["item_id"]).difficulty == 1
    r = study.submit(db, s, {"approach": "Brute force pairs, then a set", "complexity": "O(n)"}, 3, 60_000)
    assert "followup" not in r or not r["followup"]  # no follow-ups on a plan
    fb = r["feedback"]
    assert fb["plan_only"] and "tests" not in fb  # nothing run
    assert {p["dimension"] for p in fb["points"]} <= {"approach", "complexity"}
    assert "asked for the plan only" in marker.graded[-1]
    technique = {e["topic_id"] for e in fb["evidence"] if e.get("technique")}
    assert technique == {"iv-code-plan", "iv-code-complexity"}


def test_two_poor_results_in_a_row_drop_a_rung(db, coding_app, marker):
    teach_everything(db, coding=3)
    marker.met = lambda point: "no"
    s = interview.start_drill(db, coding_app)
    study.current(db, s)
    r = answer(db, s, {"code": "def common(xs):\n    return 0\n", "approach": "?"})
    assert r["teaching"] and r["ladder"]["moved"] is None
    # (Skip the teaching a miss queues - a lesson, then a similar problem - to answer the next one.)
    state = study._state(s)
    state["current"] = None
    state["queue"] = [st for st in state["queue"] if st["type"] == "interview" and st.get("item_id")]
    study._save(s, state)
    db.flush()
    study.current(db, s)
    r = answer(db, s, {"code": "def distinct(xs):\n    return 0\n", "approach": "?"})
    assert r["ladder"]["moved"] == "down" and interview.ladder_state(db)["coding"]["rung"] == 2


def test_a_whole_design_question_is_re_solved_only_once_youre_answering_whole_ones(db, design_app, marker):
    teach_everything(db)
    practice = interview.practice_app(db)
    opener = next(
        i
        for i in db.scalars(select(Item).where(Item.application_id == practice.id))
        if (i.data["interview"].get("set") and i.data["interview"].get("stage") == 0)
    )
    db.add(
        InterviewCard(
            item_id=opener.id, application_id=design_app.id, card={}, due=datetime.now(UTC) - timedelta(days=1)
        )
    )
    db.flush()
    s = interview.start_drill(db, design_app)
    assert not any(st.get("resolve") for st in queued(s))
    study.end(db, s)
    teach_everything(db, design=3)
    s = interview.start_drill(db, design_app)
    resolved = [st for st in queued(s) if st.get("resolve")]
    assert [st["stage"] for st in resolved] == [0, 1, 2, 3, 4]


def test_when_practice_runs_out_one_section_is_written(db, graph, marker):
    app = make_app(db, graph, [{"type": "design", "minutes": 45}])  # no practice questions at all
    teach_everything(db)
    s = interview.start_drill(db, app)
    slot = next(st for st in queued(s) if st["type"] == "interview")
    assert slot["section"] == 0 and "item_id" not in slot and slot["topic_id"] == "ds-design-process"
    study.current(db, s)
    assert "a single section" in marker.requests[-1] and "requirements section only" in marker.requests[-1]
    written = db.get(Item, s.state["current"]["item_id"])
    assert written.data["interview"]["section"] == 0 and not written.data["interview"].get("set")


def test_ladder_routes(db, design_app):
    from fastapi import HTTPException

    from swe_tutor.api.interviews import LadderJump, jump_ladder, read_ladder

    shown = read_ladder(db)["ladder"]
    assert shown["design"]["rung"] == 1 and len(shown["design"]["sections"]) == 5
    assert jump_ladder("coding", LadderJump(rung=4), db)["ladder"]["coding"]["rung"] == 4
    with pytest.raises(HTTPException):
        jump_ladder("knowledge", LadderJump(rung=2), db)


def test_placement_comes_from_earlier_marks(db, design_app, marker):
    from swe_tutor.db.models import Attempt

    practice = interview.practice_app(db)
    for item in db.scalars(select(Item).where(Item.application_id == practice.id)):
        meta = item.data["interview"]
        if meta["round"] == "design" and meta.get("section") is not None:
            db.add(Attempt(item_id=item.id, context="interview", response={}, score=0.9, feedback={}))
    db.flush()
    assert interview.ladder_state(db)["design"]["rung"] == 2


def test_technique_topics_stay_in_drills(db, graph, client_factory=None):
    from fastapi import HTTPException

    from swe_tutor.api.learn import StartFocus, start_focus

    edges = {t: 0 for t in graph.topics}
    assert not any(f.topic_id.startswith("iv-") for f in compute_frontier(graph, edges))
    assert scheduler.ensure_unit(db, "iv-design-estimates", 2) is None
    row = mastery.record_direct(db, "iv-design-estimates", 2, mastery.Evidence(1.0, 5.0))
    row.streak = 3
    scheduler.ensure_units_for_learned(db)
    assert db.scalars(select(ReviewUnit).where(ReviewUnit.topic_id.like("iv-%"))).all() == []
    assert not generate.phone_eligible("interviewing", 2)
    with pytest.raises(HTTPException) as e:
        start_focus(StartFocus(topic_id="iv-design-estimates"), None, db)
    assert e.value.status_code == 409
