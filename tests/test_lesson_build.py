"""Building a suggested lesson and studying it: the topic it uses or adds, a lesson written around the
gap, what it builds on checked first, and back to the code that showed it."""

import pytest

from swe_tutor.api import content
from swe_tutor.config import get_settings
from swe_tutor.curriculum.loader import read_tracks
from swe_tutor.db.models import Lesson, LessonSuggestion, Topic
from swe_tutor.engine import custom, lesson_build, mastery
from swe_tutor.engine import session as sess
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm import generate, lesson_suggestions
from swe_tutor.llm.client import LLMError
from swe_tutor.llm.schemas import FollowOn, FollowOns, LessonContent, SuggestedLesson, SuggestedLessons

TOPIC = "tool-test-design"


@pytest.fixture
def lessons(fake_llm, monkeypatch):
    """The requests lessons were written from."""
    asked: list[str] = []
    write = generate.llm.structured

    def structured(purpose, system, prompt, output, **kw):
        if output is LessonContent:
            asked.append(prompt)
        return write(purpose, system, prompt, output, **kw)

    monkeypatch.setattr(generate.llm, "structured", structured)
    return asked


def suggestion(db, **kw):
    row = LessonSuggestion(**{
        "title": "Structuring tests", "covers": ["One behaviour per test"], "topic_id": TOPIC, "level": 1, "proposal": {},
        "sources": [{"kind": "milestone", "id": 1, "title": "API tests", "why": "Each test checks five things.", "points": [1]}],
        **kw})
    db.add(row)
    db.flush()
    return row


def proposed(db, **kw):
    return suggestion(db, title="Naming tests", topic_id=None, proposal={
        "track_id": "tooling", "name": "Naming tests well", "summary": "Names that say what broke.",
        "key_terms": ["test name"], "prereq_ids": ["tool-pytest"]}, **kw)


def know_all_before(db, topic_id, upto=0):
    """Everything the topic builds on is known, and the topic itself up to a level."""
    for t in load_graph(db).ancestors(topic_id):
        for lvl in range(1, 4):
            mastery.infer_known(db, t, lvl)
    for lvl in range(1, upto + 1):
        mastery.infer_known(db, topic_id, lvl)


def listed(db, row):
    return next(x for x in lesson_suggestions.as_dicts(db, load_graph(db)) if x["id"] == row.id)


def lesson_steps(db, s):
    """Go through the session to its end, right every time; the lessons it showed, as (topic, level, id)."""
    shown = []
    for _ in range(80):
        step = sess.current(db, s)
        if step["type"] == "complete":
            return shown
        if step["type"] == "lesson":
            shown.append((step["topic"]["id"], step["step"]["level"], step["lesson_id"]))
            sess.advance(db, s)
        else:
            sess.submit(db, s, {"choice": 0}, 3, 20_000)
            sess.advance(db, s)
    raise AssertionError("the session never ended")


def test_build_writes_one_lesson_as_edited_on_the_topic_that_teaches_it(db, lessons):
    row, topics = suggestion(db), db.query(Topic).count()
    lesson_build.build(db, row.id, "  Structuring my  tests ", ["Arrange, act, assert", " "])
    assert (row.status, row.title, row.covers) == ("built", "Structuring my tests", ["Arrange, act, assert"])
    assert len(lessons) == 1 and db.query(Topic).count() == topics
    assert '"Structuring my tests"' in lessons[0] and "Arrange, act, assert" in lessons[0]
    assert "Each test checks five things." in lessons[0] and "never refer to their code" in lessons[0]
    lesson = db.get(Lesson, row.lesson_id)
    assert (lesson.topic_id, lesson.level) == (TOPIC, 1)
    lesson_build.build(db, row.id, "Again", [])  # a second press changes nothing
    assert len(lessons) == 1 and row.title == "Structuring my tests"


def test_built_from_the_page_its_done_when_the_lesson_is_there(db, lessons):
    row = suggestion(db)
    db.commit()
    job = content.build_lesson(row.id, content.BuildLesson(title="Arranging tests", covers=["Arrange, act, assert"]))
    assert (job["state"], job["about"], job["title"], job["result"]) == ("done", str(row.id), "Arranging tests", {"topic_id": TOPIC})
    db.refresh(row)
    assert row.status == "built" and len(lessons) == 1


def test_a_new_topic_joins_the_curriculum(db, lessons):
    row = proposed(db)
    lesson_build.build(db, row.id, row.title, row.covers)
    assert row.topic_id == "tool-naming-tests-well"
    added = {t.id: t for tr in read_tracks(get_settings().curriculum_dir, additions=get_settings().added_topics_path)
             for t in tr.topics}[row.topic_id]
    assert added.name == "Naming tests well" and [p.prereq_id for p in added.prereqs] == ["tool-pytest"]
    assert added.added_from == "A lesson you built from a review of API tests"
    assert listed(db, row)["fit"] == "learn"


def test_a_title_you_change_names_the_new_topic(db, lessons):
    row = proposed(db)
    lesson_build.build(db, row.id, "Test names that explain failures", [])
    assert db.get(Topic, row.topic_id).name == "Test names that explain failures"


def test_a_failed_build_can_be_tried_again_without_a_second_topic(db, lessons, monkeypatch):
    row = proposed(db)
    write = generate.llm.structured

    def busy(*a, **kw):
        raise LLMError("busy")

    monkeypatch.setattr(generate.llm, "structured", busy)
    with pytest.raises(LLMError):
        lesson_build.build(db, row.id, row.title, row.covers)
    topics = db.query(Topic).count()
    assert row.status == "suggested" and row.lesson_id is None
    monkeypatch.setattr(generate.llm, "structured", write)
    lesson_build.build(db, row.id, row.title, row.covers)
    assert row.status == "built" and db.query(Topic).count() == topics


def test_a_title_is_needed(db, lessons):
    with pytest.raises(ValueError):
        lesson_build.build(db, suggestion(db).id, "  ", [])
    assert lessons == []


def test_the_lesson_is_the_next_level_and_later_ones_keep_the_gap_in_mind(db, lessons):
    row = suggestion(db, level=3)
    lesson_build.build(db, row.id, row.title, row.covers)
    assert db.get(Lesson, row.lesson_id).level == 1
    graph = load_graph(db)
    assert "Each test checks five things." in generate.lesson_request(db, graph, {}, TOPIC, 2)
    assert "Each test checks five things." not in generate.lesson_request(db, graph, {}, TOPIC, 4)
    assert "Each test checks five things." not in generate.lesson_request(db, graph, {}, "tool-pytest", 1)


def test_studying_it_checks_what_it_builds_on_first(db, lessons):
    row = suggestion(db)
    lesson_build.build(db, row.id, row.title, row.covers)
    assert listed(db, row)["checks_first"] > 0
    s = lesson_build.study(db, row.id)
    step = sess.current(db, s)
    assert step["step"]["type"] == "testout" and step["topic"]["id"] != TOPIC
    goal = s.state["custom"]["goal"]
    assert (goal[-1]["topic_id"], goal[-1]["level"]) == (TOPIC, 1)  # it stops at the suggested level


def test_with_nothing_missing_it_shows_the_built_lesson_then_is_studied(db, lessons):
    know_all_before(db, TOPIC)
    row = suggestion(db)
    lesson_build.build(db, row.id, row.title, row.covers)
    assert listed(db, row)["checks_first"] == 0
    s = lesson_build.study(db, row.id)
    assert lesson_steps(db, s) == [(TOPIC, 1, row.lesson_id)]
    assert row.status == "studied"
    assert s.summary["custom"]["built"] == {"title": "Structuring tests", "studied": True,
                                             "back_to": [{"kind": "milestone", "title": "API tests"}]}
    assert generate.lesson_request(db, load_graph(db), {}, TOPIC, 1).count("Each test checks five things.") == 0


def test_a_level_already_passed_gets_a_refresher(db, lessons):
    know_all_before(db, TOPIC, upto=2)
    old = generate.get_lesson(db, load_graph(db), {}, TOPIC, 1, "worked")
    row = suggestion(db)
    lesson_build.build(db, row.id, row.title, row.covers)
    s = lesson_build.study(db, row.id)
    assert lesson_steps(db, s) == [(TOPIC, 1, row.lesson_id)] and row.lesson_id != old.id
    assert row.status == "studied"


def test_the_built_lesson_is_shown_even_after_another_on_that_level(db, lessons):
    know_all_before(db, TOPIC)
    first = sess.start_focus(db, TOPIC)
    while sess.current(db, first)["type"] != "lesson":
        sess.submit(db, first, {"choice": 1}, 2, 20_000)
        sess.advance(db, first)
    sess.end(db, first)
    row = suggestion(db)
    lesson_build.build(db, row.id, row.title, row.covers)
    assert lesson_steps(db, lesson_build.study(db, row.id))[0] == (TOPIC, 1, row.lesson_id)


def test_leaving_before_the_lesson_keeps_it_to_study(db, lessons):
    row = suggestion(db)
    lesson_build.build(db, row.id, row.title, row.covers)
    s = lesson_build.study(db, row.id)
    sess.current(db, s)
    sess.end(db, s)
    assert row.status == "built" and not s.summary["custom"]["built"]["studied"]


def test_only_a_built_lesson_can_be_studied_and_a_built_one_not_dismissed(db, lessons):
    row = suggestion(db)
    with pytest.raises(ValueError):
        lesson_build.study(db, row.id)
    lesson_build.build(db, row.id, row.title, row.covers)
    with pytest.raises(ValueError):
        content.set_lesson_suggestion_status(row.id, content.SuggestionStatus(status="dismissed"), db)


def test_other_custom_sessions_are_unchanged(db, lessons):
    s = custom.start(db, ["py-running-code"], [], 30)
    assert "built" not in s.state["custom"]
    sess.end(db, s)
    assert "built" not in s.summary["custom"]


# ---------------------------------------------------------------- asking for one


def answer(monkeypatch, *found):
    asked = []

    def structured(purpose, system, prompt, output, **kw):
        asked.append(prompt)
        return SuggestedLessons(lessons=list(found))

    monkeypatch.setattr(lesson_suggestions.llm, "structured", structured)
    return asked


def lesson(**kw):
    return SuggestedLesson(**{"points": [1], "already_suggested": None, "title": "Structuring tests", "why": "You asked.",
                              "covers": [], "topic_id": TOPIC, "level": 1, "new_track_id": "", "new_name": "",
                              "new_summary": "", "new_key_terms": [], "new_prereq_ids": [], **kw})


def test_asking_in_your_own_words_suggests_a_lesson(db, monkeypatch):
    asked = answer(monkeypatch, lesson())
    lesson_suggestions.ask(db, "how to  structure tests")
    assert "1. (asked for) how to structure tests" in asked[0]
    [got] = lesson_suggestions.as_dicts(db, load_graph(db))
    assert (got["status"], got["sources"][0]["kind"], got["sources"][0]["title"]) == ("suggested", "request", "how to structure tests")


def test_asking_for_a_dismissed_one_brings_it_back(db, monkeypatch):
    row = suggestion(db, status="dismissed")
    answer(monkeypatch, lesson())
    lesson_suggestions.ask(db, "how to structure tests")
    assert row.status == "suggested" and len(row.sources) == 2


def test_asking_for_nothing_or_nothing_teachable_says_so(db, monkeypatch):
    asked = answer(monkeypatch)
    with pytest.raises(ValueError):
        lesson_suggestions.ask(db, "  ")
    assert asked == []
    with pytest.raises(ValueError):
        lesson_suggestions.ask(db, "asdf")


def test_a_gap_seen_again_after_its_lesson_is_suggested_afresh(db, monkeypatch):
    built, studied = suggestion(db, status="built"), suggestion(db, level=2, status="studied")
    answer(monkeypatch, lesson(), lesson(level=2))
    lesson_suggestions.ask(db, "tests")
    assert len(built.sources) == 2 and len(studied.sources) == 1
    assert [r["status"] for r in lesson_suggestions.as_dicts(db, load_graph(db))].count("suggested") == 1


# ---------------------------------------------------------------- building on one


def follow_on(after=(), **kw):
    return FollowOn(**lesson(**kw).model_dump(), after=list(after))


def new_one(name, after=(), **kw):
    return follow_on(after, topic_id="", new_track_id="tooling", new_name=name, title=name, why=f"{name} comes next.", **kw)


def further(monkeypatch, *found):
    asked = []

    def structured(purpose, system, prompt, output, **kw):
        assert output is FollowOns
        asked.append(prompt)
        return FollowOns(lessons=list(found))

    monkeypatch.setattr(lesson_suggestions.llm, "structured", structured)
    return asked


def prereqs(db, topic_id):
    return {e.prereq_id: e.required_level for e in load_graph(db).prereqs.get(topic_id, [])}


def test_building_on_a_lesson_only_suggests_and_is_done_once(db, monkeypatch):
    parent, topics = suggestion(db, status="studied"), db.query(Topic).count()
    asked = further(monkeypatch, new_one("Sharing fixtures"), new_one("Faking slow parts", after=[1]))
    lesson_suggestions.extend(db, parent.id)
    lesson_suggestions.extend(db, parent.id)
    assert len(asked) == 1 and "The lesson to build on: Structuring tests" in asked[0]
    assert db.query(Topic).count() == topics
    rows = {r["title"]: r for r in lesson_suggestions.as_dicts(db, load_graph(db))}
    assert rows["Structuring tests"]["extended"] and not rows["Sharing fixtures"]["extended"]
    assert rows["Faking slow parts"]["status"] == "suggested"
    assert rows["Faking slow parts"]["best_after"] == ["Sharing fixtures"]
    assert rows["Faking slow parts"]["sources"][0]["kind"] == "follow_on"


def test_follow_ons_are_linked_to_the_lesson_and_to_each_other_when_built(db, fake_llm, monkeypatch):
    write = generate.llm.structured
    parent = suggestion(db, status="studied", level=3)
    further(monkeypatch, new_one("Sharing fixtures"), new_one("Faking slow parts", after=[1]))
    lesson_suggestions.extend(db, parent.id)
    monkeypatch.setattr(generate.llm, "structured", write)
    first, second = db.query(LessonSuggestion).filter(LessonSuggestion.id != parent.id).order_by(LessonSuggestion.id)
    for r in (first, second):
        lesson_build.build(db, r.id, r.title, r.covers)
    assert prereqs(db, first.topic_id) == {TOPIC: 2}
    assert prereqs(db, second.topic_id) == {TOPIC: 2, first.topic_id: 1}
    assert db.get(Topic, first.topic_id).added_from == "Builds on your lesson Structuring tests"


def test_a_follow_on_built_before_its_earlier_step_still_links_to_the_lesson(db, fake_llm, monkeypatch):
    write = generate.llm.structured
    parent = suggestion(db, status="built")
    further(monkeypatch, new_one("Sharing fixtures"), new_one("Faking slow parts", after=[1]))
    lesson_suggestions.extend(db, parent.id)
    monkeypatch.setattr(generate.llm, "structured", write)
    second = db.query(LessonSuggestion).filter_by(title="Faking slow parts").one()
    lesson_build.build(db, second.id, second.title, second.covers)
    assert prereqs(db, second.topic_id) == {TOPIC: 1}


def test_the_lesson_itself_and_what_you_know_are_not_further(db, monkeypatch):
    parent = suggestion(db, status="studied", level=2)
    mastery.infer_known(db, "tool-pytest", 1)
    further(monkeypatch, follow_on(level=2), follow_on(topic_id="tool-pytest"), follow_on(level=3, title="Deeper"))
    lesson_suggestions.extend(db, parent.id)
    assert [(r.title, r.level) for r in db.query(LessonSuggestion).filter(LessonSuggestion.id != parent.id)] == [("Deeper", 3)]
    assert len(parent.sources) == 1


def test_nowhere_further_says_so_and_an_unbuilt_one_cant_be_built_on(db, monkeypatch):
    asked = further(monkeypatch)
    with pytest.raises(ValueError):
        lesson_suggestions.extend(db, suggestion(db).id)
    assert asked == []
    with pytest.raises(ValueError, match="stands on its own"):
        lesson_suggestions.extend(db, suggestion(db, status="built").id)
