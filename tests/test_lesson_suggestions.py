"""Lessons worth building: what a project or LeetCode review suggests learning, kept as suggestions
only. Nothing is written or added to the curriculum, and each review is read once."""

import pytest
from fastapi import HTTPException

from swe_tutor.api import content
from swe_tutor.config import PROJECT_ROOT
from swe_tutor.db.models import LeetCodeSubmission, Lesson, LessonSuggestion, Mastery, Milestone, Project, Topic
from swe_tutor.engine import leetcode
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import lesson_suggestions
from swe_tutor.llm.client import LLMError
from swe_tutor.llm.schemas import GradeResult, SuggestedLesson, SuggestedLessons

REVIEW = {
    "summary": "Works, but the tests are hard to follow.", "acceptance_met": [True, False], "passed": False,
    "issues": [
        {"severity": "important", "location": "test_app.py:3", "explanation": "One test checks five things.", "hint": "Split it."},
        {"severity": "nit", "location": "app.py:9", "explanation": "NITPICK about a name.", "hint": "Rename."},
    ],
}


def lesson(**kw):
    return SuggestedLesson(**{
        "points": [1], "already_suggested": None, "title": "Structuring tests", "why": "Your tests each check several things.",
        "covers": ["One behaviour per test"], "topic_id": "tool-test-design", "level": 1, "new_track_id": "", "new_name": "",
        "new_summary": "", "new_key_terms": [], "new_prereq_ids": [], **kw})


def new_topic(**kw):
    return lesson(**{"topic_id": "", "level": 3, "title": "Naming tests", "new_track_id": "tooling",
                     "new_name": "Naming tests well", "new_summary": "Names that say what broke.",
                     "new_key_terms": ["test name"], "new_prereq_ids": ["tool-pytest", "nope"], **kw})


@pytest.fixture
def claude(monkeypatch):
    """Claude's suggestions, set by the test (`reply`), and the requests it was sent (`asked`)."""

    class Fake:
        reply: list = []
        asked: list[str] = []
        during = None

    fake = Fake()
    fake.asked = []

    def structured(purpose, system, prompt, output, **kw):
        assert purpose == "lesson_suggestions" and output is SuggestedLessons
        fake.asked.append(prompt)
        if fake.during:
            fake.during()
        if isinstance(fake.reply, Exception):
            raise fake.reply
        return SuggestedLessons(lessons=fake.reply)

    monkeypatch.setattr(lesson_suggestions.llm, "structured", structured)
    return fake


def milestone(db, review=REVIEW, title="Tests"):
    p = Project(title="Notes app", pitch="A notes app.", status="active")
    p.milestones = [Milestone(order_index=0, title=title, acceptance=["It runs", "Six tests pass"], review=dict(review))]
    db.add(p)
    db.flush()
    return p.milestones[0]


def submission(db, **review):
    leetcode.load_problems(db, PROJECT_ROOT / "curriculum")
    sub = LeetCodeSubmission(slug="two-sum", code="pass", review={
        "score": 0.5, "verdict": "partially_correct", "feedback": "Quadratic.", "missing": [], "misconceptions": [], **review})
    db.add(sub)
    db.flush()
    return sub


def listed(db):
    return lesson_suggestions.as_dicts(db, load_graph(db))


def test_a_review_suggests_a_lesson_and_writes_nothing_else(db, claude):
    claude.reply = [lesson(), new_topic()]
    topics = db.query(Topic).count()
    m = milestone(db)
    lesson_suggestions.check(db, "milestone", m.id)
    one, two = sorted(listed(db), key=lambda s: s["id"])
    assert (one["fit"], one["topic"]["id"], one["status"]) == ("learn", "tool-test-design", "suggested")
    assert one["sources"] == [{"kind": "milestone", "id": m.id, "title": "Tests", "points": [1],
                               "why": "Your tests each check several things."}]
    assert (two["fit"], two["new_topic"], two["level"]) == ("new", "Naming tests well", 1)  # a new topic starts at L1
    assert db.get(LessonSuggestion, two["id"]).proposal["prereq_ids"] == ["tool-pytest"]  # made-up ids dropped
    assert db.query(Topic).count() == topics and db.query(Lesson).count() == 0


def test_one_reviews_suggestions_keep_their_order_most_useful_first(db, claude):
    claude.reply = [lesson(), new_topic()]
    lesson_suggestions.check(db, "milestone", milestone(db).id)
    assert [s["title"] for s in listed(db)] == ["Structuring tests", "Naming tests"]


def test_claude_reads_the_issues_and_unmet_criteria_but_not_the_nits(db, claude):
    lesson_suggestions.check(db, "milestone", milestone(db).id)
    prompt = claude.asked[0]
    assert "1. (important) One test checks five things." in prompt
    assert "2. (criterion not met) Six tests pass" in prompt
    assert "NITPICK" not in prompt
    assert "tool-test-design: Test design (at L0)" in prompt
    assert "## interviewing" not in prompt  # taught only in drills


def test_a_review_is_read_once_and_a_failure_can_be_tried_again(db, claude):
    m = milestone(db)
    claude.reply = LLMError("busy")
    with pytest.raises(LLMError):
        lesson_suggestions.check(db, "milestone", m.id)
    assert "lessons_checked" not in m.review and m.review["summary"] == REVIEW["summary"]
    claude.reply = []
    lesson_suggestions.check(db, "milestone", m.id)
    lesson_suggestions.check(db, "milestone", m.id)
    assert m.review["lessons_checked"] and len(claude.asked) == 2


def test_nothing_to_learn_from_makes_no_call(db, claude):
    clean = milestone(db, REVIEW | {"issues": REVIEW["issues"][1:], "acceptance_met": [True, True]})
    lesson_suggestions.check(db, "milestone", clean.id)
    lesson_suggestions.check(db, "leetcode", submission(db, score=1.0, missing=["A tiny thing"]).id)
    assert claude.asked == [] and listed(db) == [] and clean.review["lessons_checked"]


def test_a_leetcode_review_suggests_from_what_it_missed(db, claude):
    claude.reply = [lesson(topic_id="dsa-arrays-hashing", title="Hash maps for lookups")]
    sub = submission(db, missing=["A hash map makes it linear"])
    lesson_suggestions.check(db, "leetcode", sub.id)
    assert "1. (missed) A hash map makes it linear" in claude.asked[0]
    assert listed(db)[0]["sources"][0] | {"why": ""} == {"kind": "leetcode", "id": sub.id, "title": "Two Sum", "points": [1], "why": ""}
    lesson_suggestions.check(db, "leetcode", submission(db).id)  # a low score with nothing listed: its feedback
    assert "1. Quadratic." in claude.asked[1]


def test_the_same_gap_again_strengthens_one_suggestion(db, claude):
    claude.reply = [lesson()]
    lesson_suggestions.check(db, "milestone", milestone(db).id)
    lesson_suggestions.check(db, "milestone", milestone(db, title="Search").id)  # same topic and level
    first = listed(db)[0]
    claude.reply = [new_topic(already_suggested=first["id"])]  # Claude says it's the same one
    lesson_suggestions.check(db, "milestone", milestone(db, title="Delete").id)
    assert [len(s["sources"]) for s in listed(db)] == [3]


def test_a_new_review_of_a_milestone_replaces_what_its_last_one_showed(db, claude):
    claude.reply = [lesson(), new_topic()]
    m = milestone(db)
    lesson_suggestions.check(db, "milestone", m.id)
    m.review = dict(REVIEW)  # reviewed again
    claude.reply = [lesson(why="Still several things per test.")]
    lesson_suggestions.check(db, "milestone", m.id)
    rows = {s["title"]: s["sources"] for s in listed(db)}
    assert [(x["why"], x.get("old")) for x in rows["Structuring tests"]] == [("Still several things per test.", None)]
    assert [x.get("old") for x in rows["Naming tests"]] == [True]


def test_suggestions_about_a_review_replaced_meanwhile_are_dropped(db, claude):
    m = milestone(db)

    def reviewed_again():
        m.review = REVIEW | {"summary": "Better."}
        db.commit()

    claude.reply, claude.during = [lesson()], reviewed_again
    lesson_suggestions.check(db, "milestone", m.id)
    assert listed(db) == [] and "lessons_checked" not in m.review


def test_what_does_not_fit_is_left_out(db, claude):
    claude.reply = [
        lesson(points=[9]),  # tied to no point of the review
        lesson(topic_id="iv-code-test"),  # interview technique: drills only
        new_topic(new_track_id="nope"),
        new_topic(new_name="Test Design", title="Really an existing topic"),
    ]
    lesson_suggestions.check(db, "milestone", milestone(db).id)
    assert [(s["title"], s["topic"]["id"]) for s in listed(db)] == [("Really an existing topic", "tool-test-design")]


def test_a_level_already_passed_is_a_refresher(db, claude):
    db.add(Mastery(topic_id="tool-test-design", level=1, alpha=9.0, beta=1.0, direct_attempts=4, streak=3))
    claude.reply = [lesson()]
    lesson_suggestions.check(db, "milestone", milestone(db).id)
    assert listed(db)[0]["fit"] == "refresh"


def test_dismissed_stays_dismissed_until_brought_back(db, claude):
    claude.reply = [lesson()]
    lesson_suggestions.check(db, "milestone", milestone(db).id)
    sid = listed(db)[0]["id"]
    content.set_lesson_suggestion_status(sid, content.SuggestionStatus(status="dismissed"), db)
    lesson_suggestions.check(db, "milestone", milestone(db, title="Search").id)
    assert [(s["status"], len(s["sources"])) for s in listed(db)] == [("dismissed", 2)]
    assert content.set_lesson_suggestion_status(sid, content.SuggestionStatus(status="suggested"), db)[0]["status"] == "suggested"
    with pytest.raises(HTTPException):
        content.set_lesson_suggestion_status(999, content.SuggestionStatus(status="dismissed"), db)


def test_another_subject_lists_none(db, claude):
    claude.reply = [lesson()]
    lesson_suggestions.check(db, "milestone", milestone(db).id)
    graph = load_graph(db)
    graph.subject = "psychology"
    assert lesson_suggestions.as_dicts(db, graph) == []


def test_no_review_yet_says_so(db, claude):
    with pytest.raises(ValueError):
        lesson_suggestions.check(db, "milestone", milestone(db, {}).id)


def test_a_leetcode_submission_says_which_one_it_was(db, monkeypatch):
    leetcode.load_problems(db, PROJECT_ROOT / "curriculum")
    monkeypatch.setattr(leetcode.llm, "structured", lambda *a, **kw: GradeResult(
        score=0.9, verdict="correct", feedback="Linear.", rubric_hits=[], missing=[], misconceptions=[]))
    got = leetcode.submit_solution(db, "two-sum", "code", 10, False)
    assert db.get(LeetCodeSubmission, got["submission_id"]).slug == "two-sum"
