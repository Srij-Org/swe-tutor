"""Interview drills (engine/interview.py, llm/interview.py): open-ended, follow-ups marked as one
exchange, stricter marking as you improve, evidence on every topic touched, teaching after a miss."""

import re
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from test_interview_import import PROFILE

from swe_tutor.db.models import Attempt, ChatMessage, InterviewCard, Item, JobApplication, StudySession
from swe_tutor.engine import interview, interview_import, ladder, mastery
from swe_tutor.engine import session as study
from swe_tutor.llm.schemas import (
    AnswerGrade,
    FollowUpChoice,
    InterviewBatch,
    InterviewFollowUp,
    InterviewPoint,
    InterviewQuestion,
    LessonContent,
    LessonPart,
    PointJudgement,
    WorkedExample,
)


class Marker:
    """A fake Claude: follow-up choices, judgements per point (by default all met) and written
    questions, recording what it was asked."""

    def __init__(self):
        self.calls: list[str] = []
        self.requests: list[str] = []
        self.graded: list[str] = []
        self.follow_up = 0  # the follow-up to choose first; -1 after that
        self.met = lambda point: "yes"

    def __call__(self, purpose, system, prompt, output, **kw):
        self.calls.append(purpose)
        if output is FollowUpChoice:
            choice, self.follow_up = self.follow_up, -1
            return FollowUpChoice(choice=choice)
        if output is AnswerGrade:
            self.graded.append(prompt)
            section = prompt.split("Points (numbered):\n", 1)[1].split("\n\nModel answer", 1)[0]
            points = [re.sub(r"^\d+\. (\[tests: \w+\] )?", "", line).split("  (under")[0]
                      for line in section.splitlines() if re.match(r"^\d+\. ", line)]
            return AnswerGrade(points=[PointJudgement(met=self.met(p), note="n") for p in points], misconceptions=[],
                               feedback="As an interviewer: good.")
        if output is LessonContent:
            return LessonContent(title="t", hook="h", parts=[LessonPart(
                skill="s", explanation_md="e", worked_example=WorkedExample(problem="p", steps=[], final_answer="a"),
                questions=[])], key_takeaways=[], common_mistakes=[])
        if output is InterviewBatch:
            n = len(self.calls)
            self.requests.append(prompt)
            count = 5 if "as 5 stages" in prompt else 2
            return InterviewBatch(items=[InterviewQuestion(
                kind="short", difficulty=2, prompt=f"Written question {n}-{i}: explain caching case{n}{i}",
                choices=[], answer_index=-1, expected_output="", parsons_lines=[], starter_code="", tests="",
                reference_answer="model", rubric=[], explanation="e", concepts=[], minutes=4,
                points=[InterviewPoint(point="Core idea", dimension="accuracy", topic_id="", tier=1)],
                follow_ups=[InterviewFollowUp(question=f"What breaks first? {i}", answer="The cache.",
                                              points=[InterviewPoint(point="Names the bottleneck", dimension="scaling",
                                                                     topic_id="", tier=1)])] if count == 5 else [])
                for i in range(count)])
        raise AssertionError(f"unexpected call {purpose} {output}")


@pytest.fixture
def marker(monkeypatch):
    from swe_tutor.llm.client import llm

    m = Marker()
    monkeypatch.setattr(llm, "structured", m)
    return m


@pytest.fixture(autouse=True)
def whole_questions(request):
    """These tests are about whole interview questions, so the learner starts where they're asked:
    rung 3 of both ladders, every technique lesson already had (tests/test_interview_ramp.py climbs)."""
    if "db" not in request.fixturenames:
        return
    db = request.getfixturevalue("db")
    state = ladder.new_state()
    for kind in ladder.KINDS:
        state = ladder.jump(state, kind, 3)
    state["taught"] = [*ladder.SECTION_TOPICS, ladder.ML_TOPIC, *interview.CODING_TECHNIQUE.values()]
    state["placed"] = True
    interview.save_ladder(db, state)


@pytest.fixture
def app(db, graph, tmp_path) -> JobApplication:
    profiles = tmp_path / "interviews" / "profiles"
    profiles.mkdir(parents=True)
    (profiles / "acme.yaml").write_text(PROFILE)
    interview_import.import_profiles(db, graph, profiles)
    return db.scalars(select(JobApplication)).one()


def _item(db, key) -> Item:
    return next(i for i in db.scalars(select(Item).where(Item.application_id.is_not(None)))
                if i.data.get("import_key") == key)


def _serve(db, s, key):
    """Put a particular bank question in front of the drill (the rest of the queue stays)."""
    item = _item(db, key)
    state = study._state(s)
    state["current"] = None
    owner = db.get(JobApplication, item.application_id)
    steps = interview.unit_steps(db, None, owner, item, set(), interview.ladder_state(db))
    ids = {st["item_id"] for st in steps}
    state["queue"] = steps + [st for st in state["queue"] if st.get("item_id") not in ids]
    study._save(s, state)
    db.flush()
    return study.current(db, s)


def test_a_drill_serves_interview_steps_with_their_round_and_primer(db, app, marker):
    s = interview.start_drill(db, app)
    assert s.kind == "interview" and len(interview.pending(s)) >= interview.QUEUE_AHEAD
    step = study.current(db, s)
    assert step["type"] == "item" and step["context"] == "interview"
    info = step["interview"]
    assert info["company"] == "Acme AI" and info["round"] in ("coding", "design", "knowledge")
    assert "reference_answer" not in str(step["item"]) and "tests" not in step["item"]
    # Knowledge questions get the round's primer once; design and coding are on the ladder, which
    # teaches the technique in lessons and guides instead.
    step = _serve(db, s, "acme-k1")
    assert step["interview"]["primer"] and step["interview"]["ladder"] is None
    again = study.current(db, s)
    assert again["interview"]["primer"] is None  # once per round type, ever
    coding = _serve(db, s, "acme-c1")["interview"]
    assert coding["primer"] is None and coding["ladder"]["kind"] == "coding" and coding["ladder"]["rung"] == 3


def test_starting_a_drill_needs_a_checked_profile(db, app):
    app.reviewed_at = None
    with pytest.raises(ValueError):
        interview.start_drill(db, app)


def test_follow_ups_come_before_one_mark_for_the_whole_exchange(db, app, marker):
    s = interview.start_drill(db, app)
    step = _serve(db, s, "acme-k1")
    assert step["interview"]["max_follow_ups"] == 1
    r = study.submit(db, s, {"text": "The index is a sorted B-tree, so no scan; writes update it too."}, 3, 60_000)
    assert r["followup"]["question"] == "When would Postgres ignore that index?" and r["score"] is None
    assert db.scalars(select(Attempt)).all() == []  # nothing marked yet
    shown = study.current(db, s)
    assert shown["interview"]["follow_ups"] == [{"n": 0, "text": "When would Postgres ignore that index?"}]

    r = study.submit(db, s, {"text": "When most rows match: a sequential scan is cheaper."}, 3, 30_000)
    assert r["score"] == 1.0 and r["feedback"]["verdict"] == "correct"
    assert r["feedback"]["reference_answer"] and r["feedback"]["follow_up_answers"][0]["answer"]
    attempt = db.scalars(select(Attempt)).one()
    assert attempt.context == "interview" and len(attempt.response["exchange"]) == 3
    assert marker.calls.count("grade_interview") == 1


def test_marking_ramps_up_but_mastery_never_moves_with_it(db, app, marker):
    marker.met = lambda point: "no" if point.startswith("Mentions selectivity") else "yes"
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k1")
    r = study.submit(db, s, {"text": "answer"}, 3, 60_000)
    assert r["followup"]  # its one follow-up is always asked (no call needed to choose it)
    r = study.submit(db, s, {"text": "follow-up answer"}, 3, 20_000)
    # The tier-3 point (the role's bar) isn't counted at stage 1: a right answer.
    tier3 = next(p for p in r["feedback"]["points"] if p["tier"] == 3)
    assert not tier3["counted"] and r["score"] == 1.0
    assert all(p["tier"] <= 2 for p in r["feedback"]["evidence_points"])

    for _ in range(2):
        record = interview.record_mark(app, "knowledge", 0.9)
    assert record["raised"] and interview.round_stage(app, "knowledge") == 2
    for _ in range(3):
        interview.record_mark(app, "knowledge", 0.9)
    assert interview.round_stage(app, "knowledge") == 3

    # At stage 3 the bar counts in the score you see; the evidence for mastery is the same.
    from swe_tutor.llm import interview as marker_mod

    item = _item(db, "acme-k1")
    out = marker_mod.grade_interview(item, [{"by": "learner", "response": {"text": "x"}}], stage=3)
    assert out.score < mastery.CORRECT_SCORE
    assert [p["met"] for p in out.feedback["evidence_points"]] == ["yes", "yes"]


def test_evidence_lands_on_every_topic_the_exchange_touches(db, app, graph, marker):
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k1")
    study.submit(db, s, {"text": "a"}, 3, 60_000)
    r = study.submit(db, s, {"text": "b"}, 3, 30_000)
    evidence = db.scalars(select(Attempt)).one().feedback["evidence"]
    assert {e["topic_id"] for e in evidence} == {"db-indexes", "db-query-planning"}
    primary = next(e for e in evidence if e["primary"])
    assert primary["topic_id"] == "db-indexes" and r["mastery"]["level"] == primary["level"]
    assert db.get(mastery.Mastery, ("db-indexes", primary["level"])) is not None
    assert db.get(mastery.Mastery, ("db-query-planning", next(e["level"] for e in evidence if not e["primary"])))


def test_a_miss_teaches_the_weakest_topic_then_asks_a_similar_question(db, app, marker):
    marker.met = lambda point: "no"
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k1")
    study.submit(db, s, {"text": "no idea really"}, 2, 60_000)
    r = study.submit(db, s, {"text": "not sure"}, 2, 20_000)
    assert r["score"] < mastery.FORGOTTEN_BELOW and r["teaching"]["topic_id"] in ("db-indexes", "db-query-planning")
    lesson, similar = s.state["queue"][0], s.state["queue"][1]
    assert lesson["type"] == "lesson" and lesson["interview"] == app.id
    assert similar["type"] == "interview" and similar["similar_to"].startswith("Why can an index")
    # The lesson survives even for a level you've already learned.
    mastery.record_direct(db, lesson["topic_id"], lesson["level"], mastery.Evidence(1.0, 12))
    assert not study._settled(db, lesson)
    # The missed problem comes back later, not now.
    card = db.get(InterviewCard, _item(db, "acme-k1").id)
    assert card.due > datetime.now(UTC) + timedelta(hours=12)
    nxt = study.advance(db, s)
    assert nxt["type"] == "lesson"


def test_a_drill_never_runs_dry(db, app, marker):
    marker.follow_up = -1
    s = interview.start_drill(db, app)
    for _ in range(7):  # more than the bank holds: new ones are written
        step = study.current(db, s)
        assert step["type"] == "item", step
        r = study.submit(db, s, {"text": "an answer", "choice": 0, "code": "def two_sum(n, t):\n    return [0, 1]\n"},
                         3, 30_000)
        if r.get("followup"):
            study.submit(db, s, {"text": "more"}, 3, 10_000)
        study.advance(db, s)
        assert len(interview.pending(s)) >= 1
    assert "interview_write" in marker.calls


def test_quick_questions_have_no_follow_ups(db, app, marker):
    s = interview.start_drill(db, app)
    step = _serve(db, s, "acme-k2")
    right = step["item"]["choices"].index("WHERE last_name = 'Lee'")
    r = study.submit(db, s, {"choice": right}, 4, 20_000)
    assert r["score"] == 1.0 and "followup" not in r and "grade_interview" not in marker.calls


def test_code_is_marked_by_its_tests(db, app, marker):
    marker.follow_up = -1
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-c1")
    wrong = "def two_sum(nums, target):\n    return [0, 1]\n"
    r = study.submit(db, s, {"code": wrong, "approach": "hash map", "complexity": "O(n)"}, 3, 600_000)
    assert r["feedback"]["passed"] < r["feedback"]["total"]
    assert r["score"] <= 0.7  # failing a hidden test caps it, however well it's explained
    correctness = next(p for p in r["feedback"]["points"] if p["dimension"] == "correctness")
    assert correctness["met"] in ("partly", "no")


def test_the_interviewer_is_not_a_hint_but_the_tutor_is(db, app, marker):
    s = interview.start_drill(db, app)
    step = _serve(db, s, "acme-k1")
    item_id = step["item"]["id"]
    db.add(ChatMessage(thread=f"interviewer:{item_id}", role="user", content="Is the table large?"))
    db.flush()
    assert study.tutor_questions(db, item_id, s.state["current"]["served_at"]) == 0
    db.add(ChatMessage(thread=f"item:{item_id}", role="user", content="A hint please"))
    db.flush()
    assert study.tutor_questions(db, item_id, s.state["current"]["served_at"]) == 1


def test_a_re_solve_keeps_the_model_answer_hidden(db, app, marker):
    from swe_tutor.llm import tutor

    marker.follow_up = -1
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k2")
    study.submit(db, s, {"choice": 0}, 3, 10_000)
    item = _item(db, "acme-k2")
    assert "full solution allowed" in tutor._context(db, f"item:{item.id}", "", 0)
    study.end(db, s)
    again = interview.start_drill(db, app)
    _serve(db, again, "acme-k2")  # back to be re-solved
    assert "Full solution NOT allowed" in tutor._context(db, f"item:{item.id}", "", 0)
    assert "hasn't answered" in tutor._context(db, f"interviewer:{item.id}", "", 0)


def test_a_due_re_solve_comes_back_in_the_next_drill(db, app, marker):
    marker.follow_up = -1
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k2")
    study.submit(db, s, {"choice": 9}, 3, 10_000)  # wrong
    card = db.get(InterviewCard, _item(db, "acme-k2").id)
    card.due = datetime.now(UTC) - timedelta(minutes=1)
    study.end(db, s)
    again = interview.start_drill(db, app)
    first = again.state["queue"][0]
    assert first["item_id"] == card.item_id and first["resolve"]


def test_a_daily_session_leaves_a_drill_open(db, app, marker):
    s = interview.start_drill(db, app)
    study.start_daily(db, new_topics=1)
    assert s.ended_at is None
    other = interview.start_drill(db, app)
    assert s.ended_at is not None and other.ended_at is None  # one drill at a time


def test_run_follows_the_company_format(db, app, marker, tmp_path, monkeypatch):
    from fastapi import HTTPException

    from swe_tutor.api import learn

    item = _item(db, "acme-c1")
    r = learn._run_interview_code(db, item, item.data["reference_answer"])
    assert r["examples_only"] and r["total"] == 1  # the visible example, not the hidden tests
    app.profile = {**app.profile, "rounds": [{**app.profile["rounds"][0], "format": {"can_run_code": False}}]}
    with pytest.raises(HTTPException) as e:
        learn._run_interview_code(db, item, "print(1)")
    assert e.value.status_code == 403


def test_written_questions_go_through_the_same_checks(db, app, graph, marker):
    from swe_tutor.llm import interview as writer

    slot = interview.slot_step(db, graph, app, "knowledge", topic_id="ds-caching")
    rows = writer.write_questions(db, graph, app, slot)
    assert len(rows) == 2 and all(r.application_id == app.id for r in rows)
    assert all(r.data["interview"]["round"] == "knowledge" for r in rows)
    assert interview.unseen_for_slot(db, slot, set()) == rows


def test_preparation_writes_a_slot_ahead(db, app, graph, marker):
    from swe_tutor.engine import prepare

    slot = interview.slot_step(db, graph, app, "knowledge", topic_id="ds-caching")
    assert prepare.readiness(db, graph, [slot], set()) == [False]
    missing = prepare.needs(db, graph, [slot], set())
    assert [n.kind for n in missing] == ["interview"] and missing[0].key == interview.slot_key(slot)
    prepare._write_interview(slot, 1)
    db.expire_all()
    assert prepare.readiness(db, graph, [slot], set()) == [True]


def test_end_summarises_a_drill(db, app, marker):
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k2")
    study.submit(db, s, {"choice": 0}, 3, 10_000)
    study.end(db, s)
    assert s.summary["questions"] == 1
    assert db.scalars(select(StudySession).where(StudySession.kind == "interview")).one().ended_at is not None


DESIGN_SET = """
  - {import_key: d0, round: design, set: url, stage: 0, topic_id: ds-design-process, kind: short,
     prompt: "Design a URL shortener. First, the requirements?", reference_answer: r,
     interview: {points: [{point: Functional and non-functional, dimension: requirements, tier: 1},
                          {point: Clarifies before designing, dimension: technique, tier: 1}]}}
  - {import_key: d1, round: design, set: url, stage: 1, topic_id: ds-estimation, kind: short,
     prompt: "Estimates?", reference_answer: r, interview: {points: [{point: QPS from DAU, dimension: estimates, tier: 1}]}}
  - {import_key: d2, round: design, set: url, stage: 2, topic_id: be-api-design, kind: short,
     prompt: "API and data model?", reference_answer: r, interview: {points: [{point: POST and GET, dimension: api, tier: 1}]}}
  - {import_key: d3, round: design, set: url, stage: 3, topic_id: ds-scalability, kind: short,
     prompt: "High-level design?", reference_answer: r, interview: {points: [{point: Cache reads, dimension: architecture, tier: 1}]}}
  - {import_key: d4, round: design, set: url, stage: 4, topic_id: ds-caching, kind: short,
     prompt: "Deep dive: the cache.", reference_answer: r, interview: {points: [{point: Eviction policy, dimension: depth, tier: 1}],
     follow_ups: [{question: "What if it goes down?", answer: "Fall back to the DB.", points: [{point: Fallback, dimension: reliability, tier: 1}]}]}}
"""


@pytest.fixture
def design_app(db, graph, tmp_path) -> JobApplication:
    profiles = tmp_path / "interviews" / "profiles"
    profiles.mkdir(parents=True)
    (profiles / "acme.yaml").write_text(PROFILE + DESIGN_SET)
    report = interview_import.import_profiles(db, graph, profiles)
    assert report.questions_added == 9, report.as_dict()
    return db.scalars(select(JobApplication)).one()


def test_a_design_set_runs_stage_by_stage_each_on_its_topic(db, graph, design_app, marker):
    s = interview.start_drill(db, design_app)
    step = _serve(db, s, "d0")
    assert step["interview"]["stage_name"] == "Requirements" and step["interview"]["max_follow_ups"] == 0
    queued = [st for st in s.state["queue"] if st.get("set") == "url"]
    assert [st["stage"] for st in queued] == [1, 2, 3, 4]  # the rest of the set, in order, questions preset
    seen_topics = []
    for stage in range(5):
        r = study.submit(db, s, {"text": f"stage {stage} answer", "diagram": "flowchart LR\n a --> b"}, 3, 60_000)
        if stage == 4:
            assert r["followup"]["question"] == "What if it goes down?"  # follow-ups on the deep dive only
            r = study.submit(db, s, {"text": "fall back"}, 3, 20_000)
        else:
            assert "followup" not in r
        seen_topics.append(db.get(Attempt, r["attempt_id"]).feedback["evidence"][0]["topic_id"])
        nxt = study.advance(db, s)
        if stage < 4:
            assert nxt["interview"]["stage"] == stage + 1
    assert seen_topics == ["ds-design-process", "ds-estimation", "be-api-design", "ds-scalability", "ds-caching"]
    levels = {e["topic_id"]: e["level"] for a in db.scalars(select(Attempt)) for e in a.feedback["evidence"]}
    assert levels["ds-estimation"] == 3 and levels["ds-scalability"] == min(4, graph.topics["ds-scalability"].target_level)
    assert "Diagram (Mermaid)" in marker.graded[0]
    # One review schedule for the whole set, on its first stage.
    assert db.get(InterviewCard, _item(db, "d0").id) is not None and db.get(InterviewCard, _item(db, "d3").id) is None


def test_technique_counts_once_its_primer_has_been_read(db, design_app, marker):
    from swe_tutor.llm import interview as marker_mod

    item = _item(db, "d0")
    before = marker_mod.grade_interview(item, [{"by": "learner", "response": {"text": "x"}}], stage=1, technique=False)
    after = marker_mod.grade_interview(item, [{"by": "learner", "response": {"text": "x"}}], stage=1, technique=True)
    technique = [p for p in before.feedback["points"] if p["dimension"] == "technique"][0]
    assert not technique["counted"]
    assert [p for p in after.feedback["points"] if p["dimension"] == "technique"][0]["counted"]
    assert not any(p["dimension"] == "technique" for p in after.feedback["evidence_points"])  # never evidence


def test_a_written_design_set_is_found_by_its_slot(db, graph, design_app, marker):
    slot = interview.slot_step(db, graph, design_app, "design", topic_id="ds-caching")
    assert interview.unseen_for_slot(db, slot, set()) == []
    rows = interview.write_for_slot(db, graph, slot)
    assert [r.data["interview"]["stage"] for r in rows] == [0, 1, 2, 3, 4]
    assert [r.topic_id for r in rows][:4] == ["ds-design-process", "ds-estimation", "be-api-design", "ds-scalability"]
    assert rows[4].topic_id == "ds-caching" and rows[4].data["interview"]["follow_ups"]
    assert not rows[0].data["interview"]["follow_ups"]
    assert interview.unseen_for_slot(db, slot, set()) == [rows[0]]  # ready: no second write
    assert "as 5 stages" in marker.requests[0]

    s = interview.start_drill(db, design_app)
    state = study._state(s)
    state["queue"], state["current"] = [slot], None
    study._save(s, state)
    first = study.current(db, s)
    assert first["item"]["id"] == rows[0].id
    assert [st["item_id"] for st in s.state["queue"][:4]] == [r.id for r in rows[1:]]


def test_ml_roles_get_ml_stages(db, graph, design_app, marker):
    design_app.profile = {**design_app.profile, "rounds": [{**r, "ml": True} if r["type"] == "design" else r
                                                           for r in design_app.profile["rounds"]]}
    rows = interview.write_for_slot(db, graph, interview.slot_step(db, graph, design_app, "design", topic_id="ai-rag"))
    assert [r.topic_id for r in rows][2:4] == ["ml-features", "ml-serving"]


def _allow_ai(app):
    app.profile = {**app.profile, "rounds": [{**r, "format": {**r["format"], "ai_allowed": True}} if r["type"] == "coding"
                                             else r for r in app.profile["rounds"]]}


def test_an_ai_allowed_round_marks_how_you_use_the_ai(db, app, marker):
    _allow_ai(app)
    s = interview.start_drill(db, app)
    step = _serve(db, s, "acme-c1")
    assert step["interview"]["ai_allowed"]
    item_id = step["item"]["id"]
    db.add_all([ChatMessage(thread=f"pair:{item_id}", role="user", content="Write two_sum with a dict"),
                ChatMessage(thread=f"pair:{item_id}", role="assistant", content="def two_sum(...)")])
    db.flush()
    assert study.tutor_questions(db, item_id, s.state["current"]["served_at"]) == 0  # allowed here: not a hint
    marker.follow_up = -1
    code = _item(db, "acme-c1").data["reference_answer"]
    r = study.submit(db, s, {"code": code}, 3, 300_000)
    assert r["feedback"]["pair_used"] is True
    assert "chat with the AI assistant" in marker.graded[-1] and "Write two_sum with a dict" in marker.graded[-1]
    row = db.get(mastery.Mastery, ("dsa-arrays-hashing", 3))
    assert row.alpha + row.beta - 2 == pytest.approx(mastery.DIRECT_WEIGHT * 0.5)  # half weight with the AI


def test_the_writer_asks_for_ai_use_points_when_ai_is_allowed(db, graph, app, marker):
    from swe_tutor.llm import interview as writer

    _allow_ai(app)
    edges = mastery.topic_edges(db)
    slot = interview.slot_step(db, graph, app, "coding")
    request = writer.write_request(db, graph, edges, app, slot, interview.exclusions(db), "", 2)
    assert "ai_use" in request and "Never ask about: Shell and terminal commands" in request


def test_readiness_mixes_recent_marks_with_topic_depth(db, graph, app, marker):
    edges = mastery.topic_edges(db)
    before = interview.readiness(graph, app, edges)
    assert set(before) == {"coding", "design"}
    assert before["coding"]["drilled"] is None and before["coding"]["depth"] == 0.0
    assert before["coding"]["score"] is None  # how deep its topics go alone doesn't say you're ready
    for _ in range(2):
        interview.record_mark(app, "coding", 1.0)
    after = interview.readiness(graph, app, edges)["coding"]
    assert after["drilled"] == interview.STAGE_CREDIT[1] and after["answers"] == 2
    assert after["score"] == round((interview.STAGE_CREDIT[1] + 0.0) / 2, 3)


def test_history_and_due_resolves(db, app, marker):
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k2")
    study.submit(db, s, {"choice": 9}, 3, 10_000)
    hist = interview.history(db, app)
    assert len(hist) == 1 and hist[0]["round"] == "knowledge" and hist[0]["score"] == 0.0
    assert interview.due_resolves(db, app) == []  # it comes back later, not now
    card = db.get(InterviewCard, hist[0]["item_id"])
    card.due = datetime.now(UTC) - timedelta(minutes=1)
    assert [d["item_id"] for d in interview.due_resolves(db, app)] == [hist[0]["item_id"]]
    # They're drawn as Markdown: one cut short inside its link shows the link's marks, and links to the wrong place.
    slug = "longest-substring-without-repeating-characters"
    item = _item(db, "acme-k2")
    item.prompt = f"[{slug.replace('-', ' ').title()}](https://leetcode.com/problems/{slug}/) on LeetCode.\n\nSolve it there."
    assert [q["prompt"] for q in (*interview.history(db, app), *interview.due_resolves(db, app))] == [item.prompt, item.prompt]


def test_a_debrief_comes_up_first_in_the_next_drill(db, graph, app, marker):
    interview.add_debrief(app, "2026-11-04", [{"round": "knowledge", "text": "How would you shard the orders table?"},
                                              {"round": "behavioural", "text": "  "}])
    assert app.profile["reported"][-1]["source_title"] == "Your debrief"
    assert app.debriefs[-1]["questions"] == [{"round": "knowledge", "text": "How would you shard the orders table?"}]
    with pytest.raises(ValueError):
        interview.add_debrief(app, "", [])
    s = interview.start_drill(db, app)
    first = s.state["queue"][0]
    assert first["provenance"] == "debrief" and first["debrief"].startswith("How would you shard")
    assert not app.state["debrief_queue"]  # taken
    step = study.current(db, s)
    assert step["interview"]["provenance"] == "debrief"
    assert "the learner was asked this" in marker.requests[-1]
    written = db.get(Item, step["item"]["id"])
    assert written.data["interview"]["debrief_text"].startswith("How would you shard")
    # An ordinary slot on the same topic never takes a debrief's question, nor the other way round.
    ordinary = {**first, "provenance": "style"}
    ordinary.pop("debrief")
    assert written not in interview.unseen_for_slot(db, ordinary, set())


def test_the_application_api_shows_readiness_history_and_debriefs(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from swe_tutor.config import get_settings

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    d = get_settings().interviews_dir
    (d / "profiles").mkdir(parents=True)
    (d / "profiles" / "acme.yaml").write_text(PROFILE)
    from swe_tutor.api.app import create_app

    with TestClient(create_app()) as c:
        app_id = c.get("/api/interviews").json()["applications"][0]["id"]
        body = c.get(f"/api/interviews/{app_id}").json()
        assert set(body["readiness"]) == {"coding", "design"} and body["history"] == [] and body["due"] == []
        assert body["open_session_id"] is None
        r = c.post(f"/api/interviews/{app_id}/debriefs", json={"held_on": "2026-11-04",
                                                               "questions": [{"round": "coding", "text": "LRU cache"}]})
        assert r.status_code == 200 and r.json()["debriefs"][0]["questions"][0]["text"] == "LRU cache"
        assert c.post(f"/api/interviews/{app_id}/debriefs", json={"questions": []}).status_code == 422
        started = c.post(f"/api/interviews/{app_id}/drill").json()
        assert c.get(f"/api/interviews/{app_id}").json()["open_session_id"] == started["session_id"]
    get_settings.cache_clear()


def test_a_drill_writes_its_application_note(db, graph, app, marker, tmp_path):
    from swe_tutor.vault import notes
    from swe_tutor.vault.writer import Vault

    vault = Vault(tmp_path / "vault")
    vault.ensure()
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k1")
    study.submit(db, s, {"text": "A sorted B-tree: no scan."}, 3, 60_000)
    study.submit(db, s, {"text": "When most rows match."}, 3, 20_000)
    interview.add_debrief(app, "2026-11-04", [{"round": "coding", "text": "LRU cache"}])
    notes.write_interview_note(db, graph, app, vault)
    text = (tmp_path / "vault" / notes.interview_rel(app)).read_text()
    assert "## Rounds" in text and "Coding" in text and "## Reported questions" in text and "Two Sum" in text
    assert "Why can an index make a query" in text
    assert "> [!question]- My answer" in text and "**Follow-up:** When would Postgres ignore that index?" in text
    assert "> [!success]- Model answer" in text and "LRU cache" in text
    assert "Python, Postgres, queues" not in text  # never the job description (nor the CV)
    first = text
    notes.write_interview_note(db, graph, app, vault)  # rewriting keeps your own notes section
    assert (tmp_path / "vault" / notes.interview_rel(app)).read_text().count("## My notes") == first.count("## My notes") == 1


def test_ending_a_drill_updates_the_note(db, app, marker, monkeypatch, tmp_path):
    from swe_tutor.vault import notes
    from swe_tutor.vault.writer import Vault

    vault = Vault(tmp_path / "v2")
    monkeypatch.setattr(notes, "get_vault", lambda: vault)
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-c1")
    study.submit(db, s, {}, None, 10_000, dont_know=True)
    study.end(db, s)
    text = (tmp_path / "v2" / notes.interview_rel(app)).read_text()
    assert "> ```python\n> def two_sum(nums, target):\n>     seen = {}" in text  # code keeps its shape in Obsidian


def test_answering_again_returns_the_same_mark(db, app, marker):
    s = interview.start_drill(db, app)
    _serve(db, s, "acme-k2")
    first = study.submit(db, s, {"choice": 0}, 3, 10_000)
    again = study.submit(db, s, {"choice": 1}, 3, 10_000)
    assert again["attempt_id"] == first["attempt_id"] and again["score"] == first["score"]
    assert len(db.scalars(select(Attempt)).all()) == 1


# ---------------------------------------------------------------- past work


PAST_WORK = """\
company: Northwind Robotics
role: "Past experience: warehouse robots"
profile:
  summary: My own past work.
  experience: true
  rounds:
    - {type: knowledge, count: 1, minutes: 30}
    - {type: coding, count: 1, minutes: 30}
  focus:
    - {topic_id: db-indexes, round: knowledge, why: Robots are looked up by aisle}
questions:
  - import_key: nw-k1
    round: knowledge
    topic_id: db-indexes
    kind: short
    prompt: How would you index robot positions so lookups by aisle stay fast?
    reference_answer: A composite index on (aisle, updated_at).
    interview:
      points: [{point: A composite index on the lookup columns, dimension: accuracy, tier: 1}]
  - import_key: nw-c1
    round: coding
    topic_id: dsa-arrays-hashing
    kind: linkout
    prompt: Solve it there, then paste your solution here with its complexity.
    interview:
      linkout: {title: Two Sum, url: "https://leetcode.com/problems/two-sum/"}
      points: [{point: A hash map from value to index, dimension: correctness, tier: 1}]
"""


@pytest.fixture
def past_work(db, graph, tmp_path) -> tuple[JobApplication, JobApplication]:
    """An application (Acme) and an entry for your own past work (Northwind)."""
    profiles = tmp_path / "interviews" / "profiles"
    profiles.mkdir(parents=True)
    (profiles / "acme.yaml").write_text(PROFILE)
    (profiles / "northwind.yaml").write_text(PAST_WORK)
    interview_import.import_profiles(db, graph, profiles)
    apps = {a.company: a for a in db.scalars(select(JobApplication))}
    return apps["Acme AI"], apps["Northwind Robotics"]


def _own_work_due(s):
    s.state = {**s.state, "interview": {**s.state["interview"], "since_cv": interview.CV_EVERY - 1}}


def test_past_work_comes_up_in_an_applications_drill(db, graph, past_work, marker):
    acme, northwind = past_work
    assert interview.summary(northwind)["experience"] and not interview.summary(acme)["experience"]
    marker.follow_up = -1
    s = interview.start_drill(db, acme)
    _own_work_due(s)  # no CV is needed: the slot for your own work takes a past-work question
    steps = interview.pick_next(db, graph, s, acme, set())
    k1 = _item(db, "nw-k1")
    assert [st["item_id"] for st in steps] == [k1.id]
    assert steps[0]["application_id"] == northwind.id and steps[0]["provenance"] == "cv"

    shown = _serve(db, s, "nw-k1")
    assert shown["interview"]["provenance"] == "cv" and shown["interview"]["experience"] == "Northwind Robotics"
    study.submit(db, s, {"text": "A composite index on aisle and time."}, 3, 20_000)
    # Marked against the past work's own profile: its marks and its re-solves, not Acme's.
    assert interview.round_state(northwind, "knowledge")["marks"] and not interview.round_state(acme, "knowledge")["marks"]
    card = db.get(InterviewCard, k1.id)
    assert card.application_id == northwind.id

    card.due = datetime.now(UTC) - timedelta(minutes=1)
    again = interview.experience_steps(db, acme, set())
    assert [st["item_id"] for st in again] == [k1.id] and again[0]["resolve"]


def test_past_work_stays_out_of_its_own_drill_coding_and_when_archived(db, past_work):
    acme, northwind = past_work
    k1 = _item(db, "nw-k1")
    assert interview.experience_steps(db, northwind, set()) == []
    assert interview.experience_steps(db, acme, {k1.id}) == []  # its coding problem stays in its own drills
    northwind.status = "archived"
    assert interview.experience_steps(db, acme, set()) == []


def test_written_past_work_questions_are_about_what_you_built(db, graph, past_work, marker):
    _, northwind = past_work
    slot = interview.pick_next(db, graph, interview.start_drill(db, northwind), northwind, {_item(db, "nw-k1").id,
                                                                                            _item(db, "nw-c1").id})[0]
    assert slot["provenance"] == "cv" and "item_id" not in slot
    interview.write_for_slot(db, graph, slot)
    assert "own past work at Northwind Robotics" in marker.requests[-1]
