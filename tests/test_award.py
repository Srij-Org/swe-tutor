"""One path to progress (engine/award.py): whatever shows what you know follows the same rules, and the
replay of your record (rescore.replay_all) gives each answer what it gave at the time."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import event

from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.base import Base
from swe_tutor.db.models import (
    Attempt,
    Item,
    LeetCodeProblem,
    Mastery,
    Milestone,
    ProgressEvent,
    Project,
    Repo,
    ReviewLog,
    ReviewUnit,
    StudySession,
)
from swe_tutor.engine import award, codebase, hard, interview, leetcode, mastery, rescore, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import projects
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import CodeReview, GradeResult

TOPIC, LEVEL = "dsa-arrays-hashing", 3
SLUG = "contains-duplicate"  # a LeetCode problem on TOPIC, which counts at L3
A_DAY = timedelta(days=1)


@pytest.fixture(autouse=True)
def marks(monkeypatch):
    """Claude's marks: whatever `marks["score"]` says, for an explanation, a solution or a milestone."""
    given = {"score": 1.0}

    def structured(_purpose, _system, _prompt, output, **_kw):
        if output is CodeReview:
            return CodeReview(
                summary="",
                strengths=[],
                issues=[],
                design_questions=[],
                acceptance_met=[],
                passed=False,
                topic_evidence=[{"topic_id": TOPIC, "level": LEVEL, "score": given["score"]}],
            )
        return GradeResult(
            score=given["score"], verdict="correct", feedback="", rubric_hits=[], missing=[], misconceptions=[]
        )

    monkeypatch.setattr(llm, "structured", structured)
    monkeypatch.setattr(projects, "read_repo", lambda _path: "")
    monkeypatch.setattr(projects, "read_commits", lambda _path: "")
    return given


@pytest.fixture(autouse=True)
def unlocked(db, graph):
    for edge in graph.prereqs[TOPIC]:
        mastery.infer_known(db, edge.prereq_id, edge.required_level)


def _session(db, kind="focus"):
    s = StudySession(kind=kind, state={"queue": [], "history": []}, summary={})
    db.add(s)
    db.flush()
    return s


def _question(db, topic=TOPIC, level=None, kind="code", **data):
    item = Item(
        topic_id=topic, level=level or LEVEL, kind=kind, prompt=f"q{db.query(Item).count()}", model="fake", data=data
    )
    db.add(item)
    db.flush()
    return item


def _attempt(db, item, context, score, **kw):
    a = Attempt(
        item_id=item.id, item=item, context=context, response={}, score=score, confidence=3, **{"feedback": {}, **kw}
    )
    db.add(a)
    db.flush()
    return a


# ---------------------------------------------------------------- every source, through its own code


def _in_a_session(db, graph, score, context="practice", item=None, **step):
    item = item or _question(db)
    s = _session(db)
    a = _attempt(db, item, context, score, session_id=s.id)
    step = {"type": context, "topic_id": item.topic_id, "level": item.level, **step}
    s.state = {**s.state, "history": [{**step, "attempt_id": a.id}]}
    return sess.apply_learning(db, s, graph, step, item, a)


def _an_explanation(db, graph, _score):
    return sess._submit_explanation(
        db, _session(db), graph, {"type": "explain", "topic_id": TOPIC, "level": LEVEL}, "Because.", None
    )


def _a_solution(db, _graph, _score):
    if db.get(LeetCodeProblem, SLUG) is None:
        leetcode.load_problems(db, PROJECT_ROOT / "curriculum")
    return leetcode.submit_solution(db, SLUG, "pass", 10, used_help=False)


def _a_milestone(db, graph, _score):
    p = Project(
        title="P", pitch="", status="active", milestones=[Milestone(order_index=0, title="M", topic_ids=[TOPIC])]
    )
    db.add(p)
    db.flush()
    return projects.review_milestone(db, graph, p.milestones[0], "", "")


def _an_interview(db, graph, score):
    item, s = _question(db), _session(db, "interview")
    a = _attempt(db, item, "interview", score, session_id=s.id)
    step = {"type": "interview", "topic_id": TOPIC, "level": LEVEL}
    s.state = {**s.state, "history": [{**step, "attempt_id": a.id}]}
    return interview.apply(db, s, graph, step, item, a)


def _a_codebase_question(db, graph, score):
    item = _question(db, concept_topics=[f"{TOPIC}@{LEVEL}"])
    return codebase.concept_evidence(db, graph, item, Attempt(score=score, feedback={}), mastery.Evidence(score, 2.0))


SOURCES = [_in_a_session, _an_explanation, _a_solution, _a_milestone, _an_interview, _a_codebase_question]
every_source = pytest.mark.parametrize("source", SOURCES, ids=lambda f: f.__name__.strip("_"))


def _one_short(db, graph, answers=2, topic=TOPIC, level=LEVEL):
    """A level one right answer from learned, with everything else it asks for already shown."""
    row = mastery.get_or_create(db, topic, level)
    row.alpha, row.beta, row.streak, row.direct_attempts = 3.9, 1.1, 2, answers
    row.produced = row.practised = row.applied = True
    row.covered = {c: "right" for c in graph.topics[topic].key_concepts}
    db.flush()
    return row


@every_source
def test_a_level_gets_its_review_when_its_learned_whatever_learned_it(db, graph, source):
    row = _one_short(db, graph)
    source(db, graph, 1.0)
    assert mastery.is_mastered(row)
    assert db.get(ReviewUnit, (TOPIC, LEVEL)) is not None


@every_source
def test_a_hard_level_waits_for_a_later_day_whatever_asks_it(db, graph, source):
    row = _one_short(db, graph, answers=40)
    assert hard.is_hard(db, TOPIC, LEVEL)
    source(db, graph, 1.0)
    assert not mastery.is_mastered(row) and row.provisional_since is not None
    assert db.get(ReviewUnit, (TOPIC, LEVEL)) is None

    row.provisional_since -= A_DAY
    source(db, graph, 1.0)
    assert mastery.is_mastered(row)
    # Its first review comes early, whoever learned it.
    assert scheduler._as_utc(db.get(ReviewUnit, (TOPIC, LEVEL)).due) <= datetime.now(UTC) + hard.FIRST_REVIEW


@every_source
def test_a_level_missing_something_stays_short_whatever_asks_it(db, graph, source):
    row = _one_short(db, graph)
    row.covered = {}
    source(db, graph, 1.0)
    assert not mastery.is_mastered(row)


@pytest.mark.parametrize("source", [s for s in SOURCES if s != _a_solution], ids=lambda f: f.__name__.strip("_"))
def test_l4_right_in_one_day_waits_for_another_whatever_asks_it(db, graph, monkeypatch, source):
    """(A LeetCode solution counts at L3.)"""
    monkeypatch.setitem(globals(), "LEVEL", 4)
    monkeypatch.setattr(graph.topics[TOPIC], "target_level", 4)  # how deep a codebase question counts
    mastery.infer_known(db, TOPIC, 3)
    row = _one_short(db, graph, level=4)
    source(db, graph, 1.0)
    assert not mastery.is_mastered(row) and row.provisional_since is not None
    assert db.get(ReviewUnit, (TOPIC, 4)) is None
    row.provisional_since -= A_DAY
    source(db, graph, 1.0)
    assert mastery.is_mastered(row) and db.get(ReviewUnit, (TOPIC, 4)) is not None


def test_work_that_cant_learn_a_level_leaves_a_waiting_one_waiting(db, graph):
    """Interview work on a topic that isn't open yet: it neither confirms the level nor pulls it back."""
    row = _one_short(db, graph, answers=40)
    _in_a_session(db, graph, 1.0)
    row.provisional_since = since = row.provisional_since - A_DAY
    award.record(db, graph, TOPIC, LEVEL, mastery.attempt_evidence(1.0, kind="code"), hold=True)
    assert mastery.above_line(row) and row.provisional_since == since
    _in_a_session(db, graph, 1.0)
    assert mastery.is_mastered(row)


def test_an_explanation_that_learns_a_level_says_so(db, graph):
    _one_short(db, graph)
    assert _an_explanation(db, graph, 1.0)["newly_mastered"]


def test_a_level_learned_by_work_that_builds_on_it_gets_its_review(db, graph):
    edge = graph.prereqs[TOPIC][0]
    row = _one_short(db, graph, topic=edge.prereq_id, level=edge.required_level)
    row.alpha, row.beta = 4.0, 1.01  # just short: the credit takes it over
    _in_a_session(db, graph, 1.0)
    assert mastery.is_mastered(row)
    assert db.get(ReviewUnit, (edge.prereq_id, edge.required_level)) is not None


def test_a_missed_review_that_loses_its_level_is_logged_before_the_review_goes(db, graph):
    """Its lapses are what make a level hard, so the last one has to be there."""
    mastery.infer_known(db, TOPIC, LEVEL)
    row = db.get(Mastery, (TOPIC, LEVEL))
    row.alpha, row.beta, row.lapsed = 4.1, 1.0, True  # one slip already forgiven
    scheduler.ensure_unit(db, TOPIC, LEVEL)
    _in_a_session(db, graph, 0.0, "review")
    assert not mastery.is_mastered(row) and db.get(ReviewUnit, (TOPIC, LEVEL)) is None
    assert [log.rating for log in db.query(ReviewLog).filter_by(topic_id=TOPIC, level=LEVEL)] == [3, 1]


# ---------------------------------------------------------------- a mark changed later


def _disputed_later(db, attempt, score):
    previous, attempt.score = attempt.score, score
    sess._regrade_earlier(db, attempt, previous)


def test_an_earlier_answer_disputed_to_right_on_a_hard_level_waits_for_a_later_day(db, graph):
    a = _attempt(db, _question(db), "practice", 0.3, created_at=datetime.now(UTC) - A_DAY)
    row = _one_short(db, graph, answers=40)
    row.alpha, row.beta = 7.0, 2.4  # its miss is in here: right instead, the level is over the line
    _disputed_later(db, a, 1.0)
    assert mastery.above_line(row) and not mastery.is_mastered(row)
    assert db.get(ReviewUnit, (TOPIC, LEVEL)) is None
    _in_a_session(db, graph, 1.0)  # that answer was yesterday's, so one more right today confirms it
    assert mastery.is_mastered(row)


def test_an_earlier_answer_disputed_to_right_confirms_a_level_that_was_waiting_for_it(db, graph):
    row = _one_short(db, graph, answers=40)
    _in_a_session(db, graph, 1.0)
    row.provisional_since -= 2 * A_DAY
    a = _attempt(db, _question(db), "practice", 0.7, created_at=datetime.now(UTC) - A_DAY)
    sess.apply_learning(db, _session(db), graph, {"type": "practice", "topic_id": TOPIC, "level": LEVEL}, a.item, a)
    assert not mastery.is_mastered(row)
    _disputed_later(db, a, 0.9)
    assert mastery.is_mastered(row) and db.get(ReviewUnit, (TOPIC, LEVEL)) is not None


def test_a_raised_mark_never_costs_a_waiting_level_its_place(db, graph):
    """It crossed the line before all it's missing was asked for, so only the later day is left to show."""
    a = _attempt(db, _question(db), "practice", 0.7)
    row = _one_short(db, graph, answers=40)
    _in_a_session(db, graph, 1.0)
    row.covered, since = {}, row.provisional_since
    assert since is not None
    _disputed_later(db, a, 0.9)
    assert mastery.above_line(row) and row.provisional_since == since


# ---------------------------------------------------------------- the replay


def test_the_replay_gives_every_source_the_weight_it_had(db, graph, marks):
    """The same record, replayed: every belief comes out as it was."""
    for m in db.query(Mastery):  # what the fixture placed has no answers behind it
        db.delete(m)
    db.flush()
    for _ in range(2):
        _in_a_session(db, graph, 1.0, item=_question(db, "py-loops", 1, "short"))
    for score, source in (
        (1.0, _in_a_session),
        (0.4, _an_interview),
        (0.9, _a_solution),
        (0.7, _an_explanation),
        (0.85, _a_milestone),
        (1.0, _an_interview),
        (0.5, _a_solution),
        (1.0, _in_a_session),
    ):
        marks["score"] = score
        source(db, graph, score)
    _in_a_session(db, graph, 1.0, "build", item=_question(db), topics=[TOPIC, "py-loops"])
    db.flush()

    lived = {(m.topic_id, m.level): [m.alpha, m.beta, m.streak, m.direct_attempts] for m in db.query(Mastery)}
    replayed = {
        key: [v[k] for k in ("alpha", "beta", "streak", "direct_attempts")]
        for key, v in rescore.replay_all(db, graph).items()
    }
    assert set(replayed) == set(lived)
    for key, belief in lived.items():
        assert replayed[key] == pytest.approx(belief), key


def test_the_replay_counts_a_codebase_answer_on_the_concepts_it_shows(db, graph):
    repo = Repo(slug="shop", name="Shop", source="/tmp/shop")
    db.add(repo)
    db.flush()
    item = _question(db, "py-loops", 1, "short", concept_topics=["db-indexes@2"])
    item.repo_id = repo.id
    _in_a_session(db, graph, 1.0, item=item)
    assert db.get(Mastery, ("db-indexes", 2)).direct_attempts == 1
    assert rescore.replay_all(db, graph)[("db-indexes", 2)]["direct_attempts"] == 1


def _picked_right(db, when, n=3):
    for i in range(n):
        _attempt(db, _question(db, "db-indexes", 1, "mcq"), "practice", 1.0, created_at=when + timedelta(minutes=i))


def _replayed(db, graph, topic="db-indexes", level=1):
    v = rescore.replay_all(db, graph)[topic, level]
    return Mastery(
        topic_id=topic, level=level, alpha=v["alpha"], beta=v["beta"], provisional_since=v["provisional_since"]
    )


def test_the_replay_judges_an_answer_by_the_rules_of_its_day(db, graph):
    _picked_right(db, datetime(2026, 10, 20, tzinfo=UTC))
    assert mastery.is_mastered(_replayed(db, graph))  # three right picks learned a level then


def test_the_replay_asks_for_a_written_answer_from_december_on(db, graph):
    _picked_right(db, datetime(2026, 12, 5, tzinfo=UTC))
    assert not mastery.is_mastered(_replayed(db, graph))
    _attempt(db, _question(db, "db-indexes", 1, "short"), "practice", 1.0, created_at=datetime(2026, 12, 6, tzinfo=UTC))
    assert mastery.is_mastered(_replayed(db, graph))  # its key concepts weren't asked for until the 18th


def test_the_shared_databases_replay_runs_on_a_copy_here(db, graph, monkeypatch):
    """It's thousands of small queries, and each is a trip across the network there: minutes in all."""
    _picked_right(db, datetime(2026, 12, 5, tzinfo=UTC), n=20)
    here = rescore.replay_all(db, graph)
    sent = []
    event.listen(db.get_bind(), "before_cursor_execute", lambda *args: sent.append(args[2]))
    monkeypatch.setattr(rescore, "_shared", lambda _db: True)
    assert rescore.replay_all(db, graph) == here
    assert len(sent) == len(Base.metadata.tables)  # each table read once, and nothing written


def test_the_replay_keeps_a_guess_you_gave_up_forgotten(db, graph):
    """Learning a topic again from the start gives up the levels a diagnostic only guessed."""
    s = _session(db, "diagnostic")
    s.state = {"diagnostic": {"known": ["py-loops"], "probe_level": 1}}
    _attempt(db, _question(db, "db-indexes", 1, "mcq"), "diagnostic", 1.0, session_id=s.id,
             created_at=datetime.now(UTC) - A_DAY)
    mastery.infer_known(db, "py-loops", 1)
    assert mastery.is_mastered(_replayed(db, graph, "py-loops"))
    sess.start_relearn(db, "py-loops")
    assert not mastery.is_mastered(_replayed(db, graph, "py-loops"))


def test_the_replay_asks_for_what_a_level_needs_now(db, graph):
    _picked_right(db, datetime.now(UTC) - timedelta(hours=1))
    assert not mastery.is_mastered(_replayed(db, graph))  # no written answer, and no concept shown


@pytest.mark.parametrize("days, learned", [(0, False), (1, True)])
def test_the_replay_waits_for_a_later_day_on_a_hard_level(db, graph, no_concepts, days, learned):
    start = datetime.now(UTC) - timedelta(days=3)
    for i, score in enumerate([1.0, 0.0] * 7 + [1.0, 1.0, 1.0]):
        _attempt(
            db, _question(db, "db-indexes", 1, "short"), "practice", score, created_at=start + timedelta(seconds=i)
        )
    _attempt(
        db,
        _question(db, "db-indexes", 1, "short"),
        "practice",
        1.0,
        created_at=start + timedelta(days=days, seconds=30),
    )
    assert mastery.is_mastered(_replayed(db, graph)) is learned


def test_a_raised_mark_on_a_hard_level_still_waits_for_a_later_day(db, graph, no_concepts):
    start = datetime.now(UTC) - timedelta(minutes=2)
    answers = [
        _attempt(
            db, _question(db, "db-indexes", 1, "short"), "practice", score, created_at=start + timedelta(seconds=i)
        )
        for i, score in enumerate([1.0, 0.0] * 7 + [1.0, 1.0, 0.7])
    ]
    row = mastery.get_or_create(db, "db-indexes", 1)
    row.alpha, row.beta, row.direct_attempts = 6.0, 4.0, len(answers)
    db.flush()
    answers[-1].score = 0.9
    assert rescore.raise_levels(db, graph, [answers[-1]]) == []
    assert mastery.above_line(row) and row.provisional_since is not None
    assert db.get(ReviewUnit, ("db-indexes", 1)) is None
    assert not db.query(ProgressEvent).filter_by(topic_id="db-indexes", kind="learned").count()
