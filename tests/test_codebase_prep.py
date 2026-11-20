"""Codebases: Interview prep. Pick the task types an interview may ask of you, see how ready you
are for each and how much of the codebase you've covered, then practise the weakest first, at
your rung, with a skeptical interviewer (engine/codebase_prep.py)."""

from pathlib import Path

import pytest
import yaml
from repo_fixture import advanced_bank, make_repo, track, write_files
from sqlalchemy import select

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.db.models import Attempt, Item
from swe_tutor.engine import codebase, codebase_prep, mastery, repo_import
from swe_tutor.engine.graph import load_graph

CURRICULUM = PROJECT_ROOT / "curriculum"


@pytest.fixture
def code(tmp_path) -> tuple[Path, str, str]:
    path = tmp_path / "tinyshop"
    first, second = make_repo(path)
    return path, first, second


def covered_track() -> dict:
    t = track()
    t["topics"][1]["covers"] = ["place", "dataclass", "nope"]
    return t


def do_import(db, code) -> repo_import.ImportReport:
    path, first, second = code
    folder = write_files(get_settings().data_dir, path, first, track=covered_track())
    (folder / "bank" / "advanced.yaml").write_text(yaml.safe_dump(advanced_bank(first, second)))
    return repo_import.import_repo(db, folder, CURRICULUM, get_settings().added_topics_path)


@pytest.fixture
def repo(db, code):
    report = do_import(db, code)
    assert not report.errors, report.as_dict()
    return codebase.by_slug(db, "tinyshop")


def items(db, repo) -> dict[str, Item]:
    return {
        i.data["import_key"]: i
        for i in db.scalars(select(Item).where(Item.repo_id == repo.id))
        if i.data.get("import_key")
    }


def answer(db, item: Item, score: float) -> None:
    db.add(Attempt(item_id=item.id, context="practice", response={}, score=score))
    db.flush()


def test_a_topic_says_which_parts_of_the_breakdown_it_covers(db, code):
    report = do_import(db, code)
    assert any("covers nope" in str(w) for w in report.warnings), report.as_dict()["warnings"]
    topics = {t["id"]: t for t in codebase.by_slug(db, "tinyshop").profile["topics"]}
    assert topics["rp-tinyshop-orders"]["covers"] == ["place", "dataclass"]


def test_picking_task_types_switches_on_their_modes_and_survives_a_reimport(db, code, repo):
    assert codebase_prep.prep_state(repo) == {"tasks": [], "skeptical": True, "set": False}
    codebase_prep.set_prep(db, repo, ["bugfix", "defend", "history"])
    assert {"navigate", "defend", "history", "mastery"} <= set(repo.modes)  # mastery stays on
    with pytest.raises(ValueError, match="Unknown task types"):
        codebase_prep.set_prep(db, repo, ["juggling"])
    codebase_prep.set_prep(db, repo, skeptical=False)
    do_import(db, code)
    assert codebase_prep.prep_state(codebase.by_slug(db, "tinyshop")) == {
        "tasks": ["bugfix", "defend", "history"],
        "skeptical": False,
        "set": True,
    }


def test_readiness_counts_unanswered_questions_as_not_ready(db, repo):
    q = items(db, repo)
    assert codebase_prep.task_of(q["r1"]) == "review" and codebase_prep.task_of(q["d1"]) == "defend"
    assert codebase_prep.task_of(q["t1"]) is None  # mastery: the groundwork, not a task type
    answer(db, q["r1"], 0.3)
    answer(db, q["r1"], 0.9)  # the latest mark counts
    bank, latest = codebase_prep._bank(db, repo)
    ready = codebase_prep.readiness(bank, latest)
    assert ready["review"] == {"questions": 3, "answered": 1, "right": 1, "score": 0.3}
    assert ready["navigate"]["questions"] == 1 and ready["navigate"]["score"] == 0.0
    assert ready["feature"] == {"questions": 0, "answered": 0, "right": 0, "score": None}


def test_coverage_maps_every_module_flow_and_decision(db, repo):
    q = items(db, repo)
    answer(db, q["t5"], 1.0)
    mastery.infer_known(db, "rp-tinyshop-orders", 1)
    view = codebase_prep.overview(db, load_graph(db), repo)
    cov = {(c["kind"], c["id"]): c for c in view["coverage"]}
    assert set(cov) >= {
        ("module", "api"),
        ("module", "orders"),
        ("module", "db"),
        ("flow", "place"),
        ("decision", "sqlite"),
        ("decision", "dataclass"),
    }
    orders = cov[("module", "orders")]
    assert [t["id"] for t in orders["topics"]] == ["rp-tinyshop-orders"] and orders["edge"] == 1
    assert cov[("flow", "place")]["topics"] == orders["topics"]  # through covers
    dataclass = cov[("decision", "dataclass")]
    assert dataclass["right"] == 1 and dataclass["questions"] >= 2  # its topic's and its own (t5, d1)
    assert cov[("module", "db")]["topics"] == [] and cov[("module", "db")]["questions"] == 0
    assert [t["id"] for t in view["task_types"]] == list(codebase_prep.TASK_TYPES)


def test_a_prep_session_with_nothing_ready_teaches_the_groundwork(db, repo):
    codebase_prep.set_prep(db, repo, ["review", "defend"])
    steps = codebase_prep.plan_prep(db, load_graph(db), repo)
    assert steps and all(st["prep"] == "groundwork" for st in steps)
    assert not any(st.get("item_id") for st in steps)


def test_a_prep_session_asks_the_weakest_task_type_first_at_your_rung(db, repo):
    q = items(db, repo)
    codebase_prep.set_prep(db, repo, ["review", "defend", "navigate"])
    for t in ("be-api-design", "be-persistence", "rp-tinyshop-architecture"):
        for lvl in (1, 2):
            mastery.infer_known(db, t, lvl)
    for lvl in (1, 2, 3):
        mastery.infer_known(db, "rp-tinyshop-orders", lvl)
    answer(db, q["r1"], 0.9)  # review is a third done, so it comes after defend and navigate
    steps = codebase_prep.plan_prep(db, load_graph(db), repo)
    asked = [st for st in steps if st.get("item_id")]
    assert [st["prep"] for st in asked] == ["defend", "navigate", "review", "review"]
    assert q["r1"].id not in {st["item_id"] for st in asked}  # already right
    defend = next(st for st in asked if st["prep"] == "defend")
    assert defend["type"] == "interview" and defend["item_id"] == q["d1"].id and defend["repo"] == "tinyshop"
    lessons = [st for st in steps if st["type"] == "lesson"]
    assert len({(st["topic_id"], st["level"]) for st in lessons}) == len(lessons)  # each taught once
    # Short on time: whole steps dropped from the end, never ending on a lesson.
    short = codebase_prep.plan_prep(db, load_graph(db), repo, minutes=15)
    assert 0 < len(short) < len(steps) and short[-1]["type"] != "lesson"


def test_a_question_above_your_rung_waits(db, repo):
    q = items(db, repo)
    codebase_prep.set_prep(db, repo, ["defend"])
    for t in ("be-api-design", "be-persistence", "rp-tinyshop-architecture"):
        mastery.infer_known(db, t, 1)
    mastery.infer_known(db, "rp-tinyshop-orders", 1)  # d1 is at L4
    steps = codebase_prep.plan_prep(db, load_graph(db), repo)
    assert q["d1"].id not in {st.get("item_id") for st in steps}


def test_the_skeptical_interviewer_pushes_on_unsupported_claims(db, repo, monkeypatch):
    from swe_tutor.llm import interview as iv
    from swe_tutor.llm import prompts
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import FollowUpChoice

    d1 = items(db, repo)["d1"]
    assert not codebase_prep.skeptical_for(db, d1)  # until its prep is set up
    codebase_prep.set_prep(db, repo, ["defend"])
    assert codebase_prep.skeptical_for(db, d1)
    seen = []
    monkeypatch.setattr(
        llm, "structured", lambda purpose, system, *a, **k: seen.append(system) or FollowUpChoice(choice=0)
    )
    exchange = [{"by": "learner", "response": {"text": "It's best practice."}}]
    d1.data["interview"]["follow_ups"].append({"question": "Why not Pydantic?", "answer": "", "points": []})
    iv.pick_followup(d1, exchange, skeptical=True)
    assert seen[-1] == prompts.FOLLOWUP_PICKER_SKEPTICAL and prompts.FOLLOWUP_PICKER in seen[-1]
    assert prompts.INTERVIEW_GRADER in prompts.INTERVIEW_GRADER_SKEPTICAL  # added to, never edited


@pytest.fixture
def client(tmp_path, monkeypatch, code):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    path, first, _ = code
    write_files(get_settings().data_dir, path, first, track=covered_track())
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        yield c
    get_settings.cache_clear()


def test_the_prep_api(client):
    d = client.get("/api/codebases/tinyshop").json()
    assert d["prep"]["set"] is False and len(d["prep"]["task_types"]) == 8 and d["prep"]["coverage"]
    d = client.patch("/api/codebases/tinyshop", json={"prep_tasks": ["review"], "skeptical": True}).json()
    assert d["prep"]["tasks"] == ["review"] and "review" in d["modes"]
    assert client.patch("/api/codebases/tinyshop", json={"prep_tasks": ["nope"]}).status_code == 422
    r = client.post("/api/codebases/tinyshop/prep/session", json={"minutes": 30})
    assert r.status_code == 200 and r.json()["steps"] > 0


def test_a_prep_session_serves_its_chosen_questions_and_grills_skeptically(db, repo, monkeypatch):
    from swe_tutor.engine import session as sess
    from swe_tutor.llm import prompts
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import AnswerGrade, FollowUpChoice, PointJudgement

    q = items(db, repo)
    codebase_prep.set_prep(db, repo, ["defend"])
    for t in ("be-api-design", "be-persistence", "rp-tinyshop-architecture"):
        for lvl in (1, 2):
            mastery.infer_known(db, t, lvl)
    for lvl in (1, 2, 3):
        mastery.infer_known(db, "rp-tinyshop-orders", lvl)
    systems = []

    def fake(purpose, system, prompt, output, **_kw):
        systems.append(system)
        if output is FollowUpChoice:
            return FollowUpChoice(choice=-1 if len(systems) > 1 else 0)
        n = prompt.split("Points (numbered):\n", 1)[1].split("\n\n", 1)[0].count("\n") + 1
        return AnswerGrade(points=[PointJudgement(met="yes", note="n") for _ in range(n)], misconceptions=[],
                           feedback="Good.")

    monkeypatch.setattr(llm, "structured", fake)
    s = codebase_prep.start_prep(db, repo)
    assert s.state["prep"] is True
    cur = sess.current(db, s)
    while cur["type"] == "lesson":
        sess.advance(db, s)
        cur = sess.current(db, s)
    assert cur["type"] == "item" and cur["item"]["id"] == q["d1"].id and cur["context"] == "interview"
    first = sess.submit(db, s, {"text": "Plain data is easy to test."}, confidence=3, duration_ms=60_000)
    assert first["followup"]["question"] == "What if save fails halfway?"
    done = sess.submit(db, s, {"text": "The order has id 0."}, confidence=3, duration_ms=30_000)
    assert done["score"] is not None and done["feedback"]["skeptical"] is True
    # Its one follow-up needs no picking; the marking is the skeptical interviewer's.
    assert systems == [prompts.INTERVIEW_GRADER_SKEPTICAL]


def test_a_prep_question_at_a_level_you_have_mastered_is_still_asked(db, repo):
    # Prep asks a task type's questions at levels you've reached: being sure of the level isn't
    # being ready for the task (a daily session would drop practice at a mastered level).
    from swe_tutor.engine import session as sess

    q = items(db, repo)
    codebase_prep.set_prep(db, repo, ["review"])
    for t in ("be-api-design", "be-persistence", "rp-tinyshop-architecture"):
        for lvl in (1, 2):
            mastery.infer_known(db, t, lvl)
    for lvl in (1, 2, 3, 4):
        mastery.infer_known(db, "rp-tinyshop-orders", lvl)
    s = codebase_prep.start_prep(db, repo)
    assert any(st.get("item_id") == q["b1"].id for st in s.state["queue"])
    cur = sess.current(db, s)
    while cur["type"] == "lesson":
        sess.advance(db, s)
        cur = sess.current(db, s)
    assert cur["type"] == "item" and cur["item"]["id"] in {q["b1"].id, q["pr1"].id, q["r1"].id}
