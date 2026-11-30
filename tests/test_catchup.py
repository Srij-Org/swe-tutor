"""'New to me' catch-ups: breaking a question down, new topics, the learner model, the session."""

import pytest
import yaml

from swe_tutor.config import PROJECT_ROOT, get_settings
from swe_tutor.db.models import Attempt, Catchup, Item, Mastery, ReviewUnit
from swe_tutor.engine import catchup, mastery, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm.schemas import Breakdown, CatchupPlanResult, CatchupTopic, QuestionConcept


@pytest.fixture
def learner_data(tmp_path, monkeypatch):
    """A throwaway data dir, so added topics never touch the real one."""
    monkeypatch.setenv("TUTOR_DATA_DIR", str(tmp_path / "data"))
    get_settings.cache_clear()
    yield get_settings().added_topics_path
    get_settings.cache_clear()


def _existing(concept, topic_id, level=1):
    return CatchupTopic(concept=concept, existing_topic_id=topic_id, level=level, new_track_id="", new_id="",
                        new_name="", new_summary="", new_key_terms=[], new_prereq_ids=[])


def _new(concept, track, topic_id, name, prereqs):
    return CatchupTopic(concept=concept, existing_topic_id="", level=1, new_track_id=track, new_id=topic_id,
                        new_name=name, new_summary="What it is.", new_key_terms=["term"], new_prereq_ids=prereqs)


@pytest.fixture
def planner(monkeypatch, fake_llm):
    """Claude's breakdown and plan replaced: two ideas; one maps to a topic, one is new."""
    from swe_tutor.llm import generate

    plan = {"topics": [_existing("Comparisons", "py-conditionals"),
                       _new("Iteration counters", "python", "py-iteration-counters", "Iteration counters",
                            ["py-running-code", "py-loops"])]}  # py-loops is the question's own topic: dropped
    fallback = generate.llm.structured

    def structured(purpose, system, prompt, output, **kw):
        if output is Breakdown:
            return Breakdown(concepts=[QuestionConcept(name="Comparisons", what="Checking if values match", phrase=""),
                                       QuestionConcept(name="Iteration counters", what="Counting loop runs", phrase=""),
                                       QuestionConcept(name="Printing", what="Showing output", phrase="")])
        if output is CatchupPlanResult:
            return CatchupPlanResult(topics=plan["topics"])
        return fallback(purpose, system, prompt, output, **kw)

    monkeypatch.setattr(generate.llm, "structured", structured)
    return plan


def _new_to_me(db, s):
    step = sess.current(db, s)
    assert step["type"] == "item", step
    result = sess.submit(db, s, {}, None, 5_000, unfamiliar=True)
    return result, db.get(Attempt, result["attempt_id"])


def _practice_session(db):
    s = sess.start_focus(db, "py-loops")
    assert sess.current(db, s)["context"] == "pretest"  # a question before a new topic's lesson
    sess.submit(db, s, {"choice": 1}, 2, 5_000)
    sess.advance(db, s)
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    return s


# ---------------------------------------------------------------- the learner model


def test_new_to_me_overrides_what_the_diagnostic_inferred(db, graph):
    mastery.infer_known(db, "py-conditionals", 3)
    for lvl in (1, 2, 3):
        scheduler.ensure_unit(db, "py-conditionals", lvl)
    assert mastery.topic_edges(db)["py-conditionals"] == 3
    mastery.mark_unfamiliar(db, "py-conditionals")
    assert mastery.topic_edges(db).get("py-conditionals", 0) == 0
    assert not mastery.is_mastered(db.get(Mastery, ("py-conditionals", 1)))
    assert db.query(ReviewUnit).filter_by(topic_id="py-conditionals").count() == 0


def test_never_met_is_a_fresh_start_not_a_penalty(db, graph):
    mastery.mark_unfamiliar(db, "py-loops")  # never seen at all: nothing recorded
    assert db.get(Mastery, ("py-loops", 1)) is None
    # Practised before, then forgotten: a half-weight failure, so relearning takes a few answers.
    mastery.record_direct(db, "py-functions", 1, mastery.Evidence(1.0, mastery.DIRECT_WEIGHT))
    mastery.record_direct(db, "py-functions", 1, mastery.Evidence(1.0, mastery.DIRECT_WEIGHT))
    assert mastery.is_mastered(db.get(Mastery, ("py-functions", 1)))
    mastery.mark_unfamiliar(db, "py-functions")
    assert not mastery.is_mastered(db.get(Mastery, ("py-functions", 1)))


# ---------------------------------------------------------------- new topics in the curriculum


def test_required_by_makes_an_existing_topic_depend_on_a_new_one(tmp_path):
    from swe_tutor.curriculum.loader import read_tracks

    path = tmp_path / "added-topics.yaml"
    path.write_text(yaml.safe_dump({"topics": [{"track": "maths", "id": "math-dot-basics", "name": "Dot product basics",
                                                "prereqs": ["math-vectors"],
                                                "required_by": [{"id": "math-similarity", "level": 1}]}]}))
    topics = {t.id: t for track in read_tracks(PROJECT_ROOT / "curriculum", additions=path) for t in track.topics}
    assert "math-dot-basics" in topics
    assert any(p.prereq_id == "math-dot-basics" and p.required_level == 1 for p in topics["math-similarity"].prereqs)
    # Without the additions file (as in tests), nothing of the learner's is read.
    assert "math-dot-basics" not in {t.id for track in read_tracks(PROJECT_ROOT / "curriculum") for t in track.topics}


def test_a_new_topic_that_would_make_a_cycle_loses_its_required_by(db, learner_data):
    # It builds on math-similarity, so math-vectors (an ancestor of math-similarity) can't require it.
    entry = {"track": "maths", "id": "math-cycle", "name": "Cycle maker", "prereqs": ["math-similarity"],
             "required_by": [{"id": "math-vectors", "level": 1}]}
    [kept] = catchup.add_topics(db, [entry])
    assert "required_by" not in kept
    graph = load_graph(db)
    assert "math-cycle" in graph.topics
    assert not any(e.prereq_id == "math-cycle" for e in graph.prereqs.get("math-vectors", []))


# ---------------------------------------------------------------- the whole catch-up


def test_new_to_me_hides_the_answer_and_is_not_a_mistake(db, graph, fake_llm):
    from swe_tutor.vault import notes

    s = _practice_session(db)
    result, attempt = _new_to_me(db, s)
    for key in sess.REVEAL_KEYS:
        assert key not in result["feedback"]
    assert attempt.dont_know and attempt.feedback["unfamiliar"] and "explanation" in attempt.feedback
    assert notes.find_mistakes(db) == []


def test_catch_up_teaches_the_gaps_then_asks_the_question_again(db, graph, planner, learner_data):
    s = _practice_session(db)
    _, attempt = _new_to_me(db, s)
    c = catchup.create(db, s, attempt, ["Comparisons", "Iteration counters"])

    graph = load_graph(db)
    assert "py-iteration-counters" in graph.topics
    new_prereqs = [e.prereq_id for e in graph.prereqs["py-iteration-counters"]]
    assert new_prereqs == ["py-running-code"]  # the question's own topic can't be a prerequisite
    assert any(e.prereq_id == "py-iteration-counters" for e in graph.prereqs["py-loops"])
    saved = yaml.safe_load(learner_data.read_text())["topics"]
    assert [t["id"] for t in saved] == ["py-iteration-counters"]
    assert db.get(Mastery, ("py-conditionals", 1)) is None  # never met: a fresh start

    queue = s.state["queue"]
    tagged = [st for st in queue if st.get("catchup") == c.id]
    assert queue[: len(tagged)] == tagged  # at the front
    assert [st["type"] for st in tagged] == ["lesson", "practice", "practice"] * 2 + ["retry"]
    assert tagged[-1]["item_id"] == attempt.item_id
    plan = catchup.describe(db, graph, c)
    assert [st["kind"] for st in plan["steps"]] == ["topic", "new", "retry"]

    step = sess.advance(db, s)  # on to the catch-up
    assert step["type"] == "lesson" and step["catchup"]["index"] == 1 and step["catchup"]["total"] == 7
    for _ in range(30):
        if step["type"] == "item" and step["context"] == "retry":
            break
        if step["type"] == "item":
            assert step["catchup"]["id"] == c.id  # extra practice stays part of the catch-up
            sess.submit(db, s, {"choice": 0}, 3, 20_000)
        step = sess.advance(db, s)
    assert step["item"]["id"] == attempt.item_id
    assert step["catchup"]["covered"] == ["Conditionals", "Iteration counters"]
    assert step["catchup"]["total"] == 7  # two good answers learn a new topic: no extra practice
    sess.submit(db, s, {"choice": 0}, 3, 20_000)
    assert db.get(Catchup, c.id).status == "done"


def test_nothing_jumps_ahead_of_a_catch_up(db, graph):
    from swe_tutor.db.models import Lesson, StudySession

    db.add(Lesson(topic_id="tool-shell", level=1, style="worked", content={}))
    queue = [{"type": "lesson", "style": "worked", "topic_id": "py-running-code", "level": 1, "catchup": 1},
             {"type": "lesson", "style": "worked", "topic_id": "tool-shell", "level": 1}]
    s = StudySession(kind="daily", state={"queue": queue, "current": None, "history": []})
    db.add(s)
    db.flush()
    assert sess._take_next(db, graph, s, queue)[0] == queue[0]


def test_a_ready_review_does_not_jump_ahead_of_a_catch_up(db, graph):
    """Start catch-up means start it: its lesson is served (written now if need be) before a review."""
    from swe_tutor.db.models import StudySession

    mastery.infer_known(db, "math-vectors", 2)
    for i in range(2):
        db.add(Item(topic_id="math-vectors", level=2, kind="mcq", prompt=f"vectors {i}",
                    data={"choices": ["a", "b"], "answer_index": 0}))
    review = {"type": "review", "topic_id": "math-vectors", "level": 2}
    queue = [{"type": "lesson", "style": "worked", "topic_id": "py-running-code", "level": 1, "catchup": 1},
             {"type": "practice", "topic_id": "py-running-code", "level": 1, "catchup": 1}, review]
    s = StudySession(kind="daily", state={"queue": queue, "current": None, "history": []})
    db.add(s)
    db.flush()
    assert sess._take_next(db, graph, s, queue) == (queue[0], queue[1:])


def test_in_a_diagnostic_the_catch_up_waits_for_the_next_session(db, graph, planner, learner_data):
    planner["topics"] = [_existing("Comparisons", "py-conditionals")]
    s = sess.start_diagnostic(db, "python")
    _, attempt = _new_to_me(db, s)
    c = catchup.create(db, s, attempt, ["Comparisons"])
    assert c.status == "pending" and s.state.get("queue", []) == []
    assert "py-conditionals" in s.state["diagnostic"]["unknown"]  # settled without asking
    daily = sess.start_daily(db, new_topics=0)
    assert daily.state["queue"][0]["catchup"] == c.id
    assert db.get(Catchup, c.id).status == "active" and db.get(Catchup, c.id).session_id == daily.id


def test_ending_mid_catch_up_carries_the_rest_over(db, graph, planner, learner_data):
    planner["topics"] = [_existing("Comparisons", "py-conditionals")]
    s = _practice_session(db)
    _, attempt = _new_to_me(db, s)
    c = catchup.create(db, s, attempt, ["Comparisons"])
    sess.advance(db, s)
    sess.current(db, s)  # reading the catch-up lesson
    sess.end(db, s)
    c = db.get(Catchup, c.id)
    assert c.status == "pending" and [st["type"] for st in c.steps] == ["lesson", "practice", "practice", "retry"]
    assert c.steps[-1]["item_id"] == attempt.item_id
    nxt = sess.start_daily(db, new_topics=0)
    assert [st["type"] for st in nxt.state["queue"][:4]] == ["lesson", "practice", "practice", "retry"]


def test_too_deep_is_refused(db, graph, planner, learner_data):
    planner["topics"] = [_existing("Comparisons", "py-conditionals")]
    s = _practice_session(db)
    _, attempt = _new_to_me(db, s)
    c = catchup.create(db, s, attempt, ["Comparisons"])
    c.depth = catchup.MAX_DEPTH
    state = dict(s.state)
    state["current"] = {**state["queue"][0], "answered": True}
    s.state = state
    with pytest.raises(ValueError, match="two catch-ups deep"):
        catchup.create(db, s, attempt, ["Comparisons"])
    with pytest.raises(ValueError, match="Tick at least one"):
        c.depth = 1
        catchup.create(db, s, attempt, [])


def test_breakdown_keeps_only_phrases_that_are_in_the_question(db, graph, planner):
    from swe_tutor.llm import generate

    item = Item(topic_id="py-loops", level=1, kind="short", prompt="How many times does it print?", data={})
    db.add(item)
    db.flush()
    concepts = generate.breakdown(db, graph, item)
    assert [c["name"] for c in concepts] == ["Comparisons", "Iteration counters", "Printing"]
    assert item.data["concepts"] == concepts  # cached for next time


def test_only_plain_phrases_from_the_question_are_highlighted():
    from swe_tutor.llm.generate import usable_phrase

    prompt = "You compute the residual vector $r = y - X\\hat{w}$ for the `fit` call."
    assert usable_phrase("residual vector", prompt) == "residual vector"
    assert usable_phrase("$r = y - X\\hat{w}$", prompt) == ""  # maths is rendered: can't be matched
    assert usable_phrase("fit", prompt) == "fit" and usable_phrase("`fit`", prompt) == ""
    assert usable_phrase("not in it", prompt) == ""


# ---------------------------------------------------------------- a lesson part that was new to you


def _at_lesson(db):
    """A focus session on the lesson's first part (after the question before it)."""
    from swe_tutor.db.models import Lesson

    s = sess.start_focus(db, "py-loops")
    sess.current(db, s)
    sess.submit(db, s, {"choice": 1}, 2, 5_000)
    step = sess.advance(db, s)
    assert step["type"] == "lesson" and step["step"]["part"] == 0, step
    return s, db.get(Lesson, step["lesson_id"])


def test_a_lesson_part_new_to_me_teaches_the_gaps_then_brings_the_part_back(db, graph, planner, learner_data):
    planner["topics"] = [_existing("Comparisons", "py-conditionals")]
    s, lesson = _at_lesson(db)
    before = {(m.topic_id, m.level): (m.p_mastery, m.status) for m in db.query(Mastery).filter_by(topic_id="py-loops")}
    after_lesson = [dict(st) for st in s.state["queue"]]

    c = catchup.create_for_lesson(db, s, lesson, 0, ["Comparisons"])
    assert c.item_id is None and c.lesson_id == lesson.id and c.part == 0 and c.topic_id == "py-loops"
    assert lesson.content["parts"][0]["concepts"][0]["name"] == "Comparisons"  # cached on the part
    queue = s.state["queue"]
    assert [st["type"] for st in queue[:4]] == ["lesson", "practice", "practice", "lesson"]
    assert queue[3] | {} == {"type": "lesson", "topic_id": "py-loops", "level": 1, "style": lesson.style, "part": 0,
                             "lesson_id": lesson.id, "revisit": True, "catchup": c.id}
    assert queue[4:] == after_lesson  # then the lesson carries on: its check, then practice
    plan = catchup.describe(db, load_graph(db), c)
    assert [st["kind"] for st in plan["steps"]] == ["topic", "revisit"] and plan["from"] == "lesson"
    assert plan["gist"] == lesson.content["parts"][0]["skill"]
    # Only the ideas' topics are reset; the lesson's own topic is untouched.
    assert {(m.topic_id, m.level): (m.p_mastery, m.status)
            for m in db.query(Mastery).filter_by(topic_id="py-loops")} == before

    step = sess.advance(db, s)
    assert step["type"] == "lesson" and step["topic"]["id"] == "py-conditionals" and step["catchup"]["from"] == "lesson"
    for _ in range(20):
        if step["type"] == "lesson" and step["step"].get("revisit"):
            break
        if step["type"] == "item":
            sess.submit(db, s, {"choice": 0}, 3, 20_000)
        step = sess.advance(db, s)
    assert step["lesson_id"] == lesson.id and step["step"]["part"] == 0
    assert step["catchup"]["covered"] == ["Conditionals"]
    assert db.get(Catchup, c.id).status == "active"
    step = sess.advance(db, s)  # read again: done
    assert db.get(Catchup, c.id).status == "done"
    assert step["type"] == "item" and step["context"] == "check"


def test_from_a_lesson_reopened_above_a_question_the_question_comes_back_after_the_part(
        db, graph, planner, learner_data):
    planner["topics"] = [_existing("Comparisons", "py-conditionals")]
    s, lesson = _at_lesson(db)
    step = sess.advance(db, s)  # the check on part 1: reopen the lesson above it
    assert step["type"] == "item" and not s.state["current"].get("answered")
    question = step["item"]["id"]

    c = catchup.create_for_lesson(db, s, lesson, 0, ["Comparisons"])
    assert s.state["current"] is None
    tagged = [st for st in s.state["queue"] if st.get("catchup") == c.id]
    assert [st.get("revisit") or st.get("waiting") for st in tagged[-2:]] == [True, True]
    assert tagged[-1]["item_id"] == question
    assert [st["kind"] for st in catchup.describe(db, load_graph(db), c)["steps"]] == ["topic", "revisit", "waiting"]

    sess.advance(db, s)
    sess.current(db, s)
    sess.end(db, s)  # mid catch-up: the rest (with the same question) leads the next session
    c = db.get(Catchup, c.id)
    assert c.status == "pending" and c.steps[-1]["item_id"] == question and c.steps[-2]["lesson_id"] == lesson.id
    assert "item_id" not in c.steps[0]  # catch-up practice is picked again


def test_a_lesson_catch_up_respects_the_depth_limit(db, graph, planner, learner_data):
    planner["topics"] = [_existing("Comparisons", "py-conditionals")]
    s, lesson = _at_lesson(db)
    c = catchup.create_for_lesson(db, s, lesson, 0, ["Comparisons"])
    c.depth = catchup.MAX_DEPTH
    s.state = {**s.state, "current": dict(s.state["queue"][0])}
    with pytest.raises(ValueError, match="two catch-ups deep"):
        catchup.create_for_lesson(db, s, lesson, 0, ["Comparisons"])
    with pytest.raises(ValueError, match="no such part"):
        from swe_tutor.llm import generate

        generate.lesson_breakdown(db, graph, lesson, 9)


def test_the_vault_shows_a_lesson_part_that_was_new(db, graph, planner, learner_data, tmp_path):
    from swe_tutor.vault import notes
    from swe_tutor.vault.writer import Vault

    planner["topics"] = [_existing("Comparisons", "py-conditionals")]
    s, lesson = _at_lesson(db)
    catchup.create_for_lesson(db, s, lesson, 0, ["Comparisons"])
    vault = Vault(tmp_path / "v")
    vault.ensure()
    graph = load_graph(db)
    notes.write_topic_note(db, graph, "py-loops", vault)
    text = vault.path(notes.topic_rel(graph.topics["py-loops"])).read_text()
    skill = lesson.content["parts"][0]["skill"]
    assert "## 🧩 New to me in its lessons" in text and f"Part 1 ({skill}) was new to you" in text
    assert "Conditionals" in text.split("New to me in its lessons")[1]
    section, *_ = notes._session_section(db, graph, s)
    assert f"for the lesson part “{skill}”" in section and "in progress" in section
