"""Session flow tests with Claude replaced by a deterministic fake."""

from swe_tutor.db.models import Explanation, Item, ReviewUnit
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine import session as sess


def _kinds(steps):
    return [s["type"] for s in steps]


def answer(db, s, correct=True, confidence=3):
    step = sess.current(db, s)
    assert step["type"] == "item", step
    return sess.submit(db, s, {"choice": 0 if correct else 1}, confidence, 20_000)


def past_pretest(db, s):
    """A new topic's Level 1 block opens with a question whose answer is held back until after the lesson."""
    step = sess.current(db, s)
    assert step["type"] == "item" and step["context"] == "pretest", step
    result = sess.submit(db, s, {"choice": 1}, 2, 10_000)
    assert result["score"] is None and result["feedback"] == {"verdict": "pretest"}
    assert db.get(mastery.Mastery, (step["topic"]["id"], 1)) is None  # no evidence before learning
    sess.advance(db, s)
    return step


def test_new_learner_daily_plan_starts_with_lessons_on_roots(db, graph, fake_llm):
    steps = sess.plan_daily(db, graph)
    assert _kinds(steps)[:5] == ["pretest", "lesson", "practice", "practice", "practice"]
    first_topics = {s["topic_id"] for s in steps}
    for t in first_topics:
        assert not graph.prereqs.get(t), f"{t} is not a root topic"


def test_practice_until_mastered_then_review_unit_created(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    pretest = past_pretest(db, s)
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    again = sess.current(db, s)  # the question from before the lesson, now with its answer
    assert again["context"] == "check" and again["step"]["pretest"] and again["item"]["id"] == pretest["item"]["id"]
    r1 = answer(db, s)
    assert not r1["newly_mastered"] and r1["feedback"]["verdict"] == "correct"
    sess.advance(db, s)
    r2 = answer(db, s)
    assert r2["newly_mastered"]
    assert db.get(ReviewUnit, ("py-running-code", 1)) is not None
    # Remaining practice for the mastered level is dropped; L1 needs no explanation.
    nxt = sess.advance(db, s)
    assert nxt["type"] == "complete"


def test_mastering_level_two_asks_for_no_explanation(db, graph, fake_llm):
    """Mastered means the level's questions were just answered right: a write-up straight after
    adds no evidence and tests recall of the lesson, so the session moves on."""
    mastery.infer_known(db, "py-running-code", 1)
    s = sess.start_focus(db, "py-running-code")
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    answer(db, s)
    sess.advance(db, s)
    answer(db, s)
    assert sess.advance(db, s)["type"] == "complete"
    assert db.query(Explanation).count() == 0


def _two_part_lesson(monkeypatch, concepts=()):
    """Claude's lesson: two parts, each with two multiple-choice checks (on `concepts`, one per part)."""
    from swe_tutor.llm import generate
    from swe_tutor.llm.schemas import GeneratedItem, LessonContent, LessonPart, QuestionConcept, WorkedExample

    def check(n):
        idea = concepts[int(n[0]) - 1] if concepts else ""
        return GeneratedItem(
            kind="mcq",
            difficulty=1,
            prompt=f"Check {n}: which is it?",
            choices=["right one", "wrong one", "wrong two", "wrong three"],
            answer_index=0,
            expected_output="",
            parsons_lines=[],
            starter_code="",
            tests="",
            reference_answer="",
            rubric=[],
            explanation="Because.",
            concepts=[QuestionConcept(name=idea, what="", phrase="")] if idea else [],
        )

    lesson = LessonContent(
        title="t",
        hook="h",
        key_takeaways=[],
        common_mistakes=[],
        parts=[
            LessonPart(
                skill=f"skill {i}",
                explanation_md="e",
                worked_example=WorkedExample(problem="p", steps=[], final_answer="a"),
                questions=[check(f"{i}a"), check(f"{i}b")],
            )
            for i in (1, 2)
        ],
    )
    fake = generate.llm.structured
    monkeypatch.setattr(
        generate.llm,
        "structured",
        lambda purpose, system, prompt, output, **k: (
            lesson if output is LessonContent else fake(purpose, system, prompt, output, **k)
        ),
    )


def _answer_right(db, s, right=True):
    step = sess.current(db, s)
    item = db.get(Item, step["item"]["id"])
    answer_index = item.data["answer_index"]
    sess.submit(db, s, {"choice": answer_index if right else (answer_index + 1) % 4}, 3, 20_000)
    return step


def test_a_lesson_is_taught_one_skill_at_a_time(db, graph, fake_llm, monkeypatch):
    _two_part_lesson(monkeypatch)
    s = sess.start_focus(db, "py-running-code")
    past_pretest(db, s)
    first = sess.current(db, s)
    assert first["type"] == "lesson" and first["step"]["part"] == 0 and len(first["lesson"]["parts"]) == 2
    sess.advance(db, s)
    step = _answer_right(db, s, right=False)  # missed: the part's second question comes next
    assert step["context"] == "check" and step["step"]["part"] == 0
    sess.advance(db, s)
    spare = _answer_right(db, s)
    assert spare["context"] == "check" and spare["item"]["id"] != step["item"]["id"]
    part2 = sess.advance(db, s)
    assert part2["type"] == "lesson" and part2["step"]["part"] == 1
    sess.advance(db, s)
    assert _answer_right(db, s)["context"] == "check"  # right first time: no second question
    again = sess.advance(db, s)
    assert again["context"] == "check" and again["step"]["pretest"]  # then the question from before the lesson
    _answer_right(db, s)
    # A lesson's checks show performance just after the teaching: they don't make a streak, so
    # with one of them missed the level isn't learned yet and its practice follows. The missed
    # check's idea is re-tested with a new question at the end.
    assert not mastery.is_mastered(db.get(mastery.Mastery, ("py-running-code", 1)))
    assert db.get(mastery.Mastery, ("py-running-code", 1)).streak == 0
    nxt = sess.advance(db, s)
    assert nxt["type"] == "item" and nxt["context"] == "practice"
    assert any(st["type"] == "retest" and st["reason"] == "mistake" for st in s.state["queue"])
    # The unused check went into the bank, tagged with its part, for later practice.
    lesson_items = db.query(Item).filter(Item.prompt.like("Check 2b%")).all()
    assert lesson_items and lesson_items[0].data["part"] == 1


def test_the_question_from_before_the_lesson_is_dropped_once_its_idea_was_just_got_right(
    db, graph, fake_llm, monkeypatch
):
    from sqlalchemy.orm.attributes import flag_modified

    _two_part_lesson(monkeypatch, concepts=("Open folder", "Workspace-wide search"))
    s = sess.start_focus(db, "py-running-code")
    pretest = db.get(Item, past_pretest(db, s)["item"]["id"])
    pretest.data = {**pretest.data, "concepts": [{"name": "Workspace search", "what": "", "phrase": ""}]}
    flag_modified(pretest, "data")
    sess.advance(db, s)
    assert not _answered_right(db, s).get("pretest_skipped")  # part 1 is another idea
    sess.advance(db, s)
    sess.advance(db, s)
    assert _answered_right(db, s)["pretest_skipped"]  # part 2's check tested the same idea
    assert not any(st.get("pretest") for st in s.state["queue"])


def _answered_right(db, s):
    step = sess.current(db, s)
    assert step["context"] == "check", step
    return sess.submit(db, s, {"choice": db.get(Item, step["item"]["id"]).data["answer_index"]}, 3, 20_000)


def test_progress_shows_minutes_left(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    before = sess.current(db, s)["progress"]["minutes_left"]
    past_pretest(db, s)
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    after = sess.current(db, s)["progress"]["minutes_left"]
    assert before > after > 0


def test_starting_a_session_ends_the_open_one(db, graph, fake_llm):
    old = sess.start_daily(db)
    answer(db, old)
    new = sess.start_daily(db)
    assert old.ended_at is not None and new.ended_at is None


def test_the_recap_lists_the_levels_learned_in_the_session(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    mastery.record_event(db, "py-running-code", 1, "learned")
    mastery.record_event(db, "py-variables", 1, "learned")
    mastery.record_event(db, "py-variables", 1, "lost")  # learned, then lost again: not counted
    db.flush()
    summary = sess.end(db, s).summary
    assert summary["learned"] == [{"topic_id": "py-running-code", "level": 1}] and summary["confirmed"] == []


def test_practice_gets_harder_with_each_right_answer(db, graph, fake_llm):
    from swe_tutor.llm import generate

    for d in (3, 2, 1):  # bank order shouldn't matter
        db.add(
            Item(
                topic_id="py-loops",
                level=1,
                kind="mcq",
                prompt=f"difficulty {d} loop question {d * 7}",
                difficulty=d,
                model="fake",
                data={"choices": ["a", "b"], "answer_index": 0},
            )
        )
    db.flush()
    step = {"type": "practice", "topic_id": "py-loops", "level": 1}
    picked = []
    for _ in range(3):
        target = sess.target_difficulty(db, step)
        item = generate.select_item(
            db, graph, {}, "py-loops", 1, ["mcq"], {i.id for i in picked}, generate=False, difficulty=target
        )
        picked.append(item)
        mastery.record_direct(db, "py-loops", 1, mastery.attempt_evidence(1.0, confidence=3))
    assert [i.difficulty for i in picked] == [1, 2, 3]
    mastery.record_direct(db, "py-loops", 1, mastery.attempt_evidence(0.0))
    assert sess.target_difficulty(db, step) == 1  # a miss eases off
    assert sess.target_difficulty(db, {**step, "type": "review"}) == 2


def test_mistakes_and_unsure_answers_are_re_tested_next_session(db, graph, fake_llm):
    from datetime import UTC, datetime, timedelta

    from swe_tutor.db.settings_store import get_setting

    mastery.infer_known(db, "py-loops", 2)
    mastery.infer_known(db, "math-vectors", 2)
    for topic in ("py-loops", "math-vectors"):
        scheduler.ensure_unit(db, topic, 2).due = scheduler.now_utc()
    s = sess.start_daily(db, new_topics=0)
    missed = answer(db, s, correct=False)  # first review: missed
    sess.advance(db, s)
    unsure = answer(db, s, correct=True, confidence=2)  # second: right, but unsure
    sess.end(db, s)
    follow = {e["topic_id"]: e for e in get_setting(db, "follow_ups")}
    assert {e["reason"] for e in follow.values()} == {"mistake", "unsure"}
    assert {e["attempt_id"] for e in follow.values()} == {missed["attempt_id"], unsure["attempt_id"]}
    assert sess.follow_up_steps(db, consume=False) == []  # due tomorrow, not now
    for e in follow.values():
        e["due"] = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    from swe_tutor.db.settings_store import set_setting

    set_setting(db, "follow_ups", list(follow.values()))
    nxt = sess.start_daily(db, new_topics=0)
    retests = [st for st in nxt.state["queue"] if st["type"] == "retest"]
    assert {st["of"] for st in retests} == {missed["attempt_id"], unsure["attempt_id"]}
    assert get_setting(db, "follow_ups") == []
    # A re-test is a new question on the same idea, written for that answer.
    while sess.current(db, nxt)["context"] != "retest":
        answer(db, nxt)
        sess.advance(db, nxt)
    step = sess.current(db, nxt)
    item = db.get(Item, step["item"]["id"])
    assert item.data["retest_of"] in {missed["attempt_id"], unsure["attempt_id"]}


def test_every_daily_session_has_a_coding_block(db, graph, fake_llm):
    assert sess.coding_block(db, graph) == []  # nothing in Python learned yet
    mastery.infer_known(db, "py-running-code", 1)
    assert [st["stage"] for st in sess.coding_block(db, graph)] == ["predict"]  # tracing first
    for topic in ("py-running-code", "py-values-types"):
        mastery.infer_known(db, topic, 2)
    block = sess.coding_block(db, graph)
    assert [(st["stage"], st["kinds"]) for st in block] == [
        ("predict", ["predict_output"]),
        ("modify", ["modify", "fix"]),
        ("make", ["code"]),
    ]
    plan = [st["type"] for st in sess.plan_daily(db, graph)]
    assert plan.count("coding") == 3
    # It's served like any question, with the kinds the stage asks for.
    s = sess.start_daily(db, new_topics=0)
    s.state = {**s.state, "queue": [block[0]]}
    step = sess.current(db, s)
    assert step["context"] == "coding" and step["step"]["stage"] == "predict"


def test_try_first_in_a_strong_track_worked_examples_first_elsewhere(db, graph):
    from swe_tutor.db.settings_store import set_setting

    def direct(topic, level):
        for _ in range(2):
            mastery.record_direct(db, topic, level, mastery.attempt_evidence(1.0, confidence=3))

    direct("math-vectors", 1)
    assert sess.choose_style(db, "math-vectors", 2) == "worked"  # no background assumed
    set_setting(db, "strong_tracks", ["maths"])
    assert sess.choose_style(db, "math-vectors", 2) == "try_first"  # a strong subject, from Settings
    direct("py-loops", 1)
    assert sess.choose_style(db, "py-loops", 2) == "worked"  # new to programming: examples first
    direct("py-loops", 2)
    assert sess.choose_style(db, "py-loops", 3) == "try_first"  # fluent at the level below
    assert sess.choose_style(db, "math-vectors", 1) == "worked"


def test_practice_going_well_is_mixed_with_reviews(db, graph, fake_llm):
    mastery.infer_known(db, "math-vectors", 2)
    scheduler.ensure_unit(db, "math-vectors", 2).due = scheduler.now_utc()
    for _ in range(2):
        mastery.record_direct(db, "py-loops", 1, mastery.attempt_evidence(1.0, confidence=1))  # 2 right, not mastered
    review = {"type": "review", "topic_id": "math-vectors", "level": 2}
    for topic, level in (("math-vectors", 2), ("py-loops", 1), ("py-loops", 1)):  # written ahead, as in use
        db.add(
            Item(
                topic_id=topic,
                level=level,
                kind="mcq",
                prompt=f"{topic} question {len(topic) * level}",
                model="fake",
                data={"choices": ["a", "b"], "answer_index": 0},
            )
        )
    db.flush()
    s = sess.start_daily(db, new_topics=0)
    s.state = {
        **s.state,
        "queue": [{"type": "practice", "topic_id": "py-loops", "level": 1}] * 2 + [review],
        "history": [{"type": "practice", "topic_id": "py-loops", "level": 1, "attempt_id": 1}],
    }
    db.flush()
    assert sess.current(db, s)["context"] == "review"  # alternated in
    sess.submit(db, s, {"choice": 0}, 3, 20_000)
    sess.advance(db, s)
    assert sess.current(db, s)["context"] == "practice"  # then back


def test_a_build_task_comes_every_few_levels_learned(db, graph, fake_llm, monkeypatch):
    from swe_tutor.db.settings_store import get_setting
    from swe_tutor.llm import generate
    from swe_tutor.llm.schemas import GeneratedItem, ItemBatch

    def learn(topic, level):
        for _ in range(2):
            mastery.record_direct(db, topic, level, mastery.attempt_evidence(1.0, confidence=3))

    for topic in ("py-loops", "math-vectors"):
        learn(topic, 1)
    assert sess.build_step(db, graph) is None  # can't write functions yet
    for level in (1, 2, 3):
        learn("py-functions", level)
    learn("math-similarity", 1)
    step = sess.build_step(db, graph)
    assert step["type"] == "build" and step["level"] == 3 and len(step["topics"]) >= 2
    assert step["topic_id"] in step["topics"] and graph.topics[step["topic_id"]].track_id == "python"

    code = GeneratedItem(
        kind="code",
        difficulty=2,
        prompt="Write `dot(a, b)` and `norm(a)`.",
        choices=[],
        answer_index=-1,
        expected_output="",
        parsons_lines=[],
        starter_code="def dot(a, b): ...",
        tests="from solution import *\n\ndef test_dot():\n    assert dot([1, 2], [3, 4]) == 11\n",
        reference_answer="def dot(a, b):\n    return sum(x * y for x, y in zip(a, b))\n",
        rubric=[],
        explanation="e",
        concepts=[],
    )
    fake = generate.llm.structured
    monkeypatch.setattr(
        generate.llm,
        "structured",
        lambda purpose, system, prompt, output, **k: (
            ItemBatch(items=[code]) if output is ItemBatch else fake(purpose, system, prompt, output, **k)
        ),
    )
    s = sess.start_daily(db, new_topics=0)
    assert s.state["queue"][-1]["type"] == "build"
    s.state = {**s.state, "queue": [s.state["queue"][-1]]}
    shown = sess.current(db, s)
    assert shown["context"] == "build" and shown["build_topics"] == [graph.topics[t].name for t in step["topics"]]
    item = db.get(Item, shown["item"]["id"])
    assert item.data["build_topics"] == step["topics"]
    result = sess.submit(db, s, {"code": "def dot(a, b):\n    return sum(x * y for x, y in zip(a, b))\n"}, 3, 600_000)
    assert result["score"] == 1.0
    assert get_setting(db, "learned_at_last_build") == len(sess.learned_levels(db, graph))
    assert sess.build_step(db, graph) is None  # the next one comes after more learning


def test_a_guessed_diagnostic_answer_settles_nothing_as_known(db, graph, fake_llm):
    s = sess.start_diagnostic(db, "python")
    step = sess.current(db, s)
    sess.submit(db, s, {"choice": 0}, 1, 20_000)  # right, but a guess
    assert step["topic"]["id"] not in s.state["diagnostic"]["known"]


def test_explain_step_queued_before_explaining_is_skipped(db, graph, fake_llm):
    """A session planned before the once-per-topic rule may still hold a second explain step."""
    db.add(Explanation(topic_id="py-running-code", level=2, text="t", score=0.6, feedback={}))
    s = sess.start_focus(db, "py-running-code")
    s.state = {**s.state, "queue": [{"type": "explain", "topic_id": "py-running-code", "level": 3}]}
    db.flush()
    assert sess.current(db, s)["type"] == "complete"


def test_explanation_counts_at_the_level_asked(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    s.state = {**s.state, "queue": [], "current": {"type": "explain", "topic_id": "py-running-code", "level": 3}}
    db.flush()
    result = sess.submit(db, s, {"text": "Python runs a file top to bottom ..."}, None, 60_000)
    assert result["mastery"]["level"] == 3
    assert db.get(mastery.Mastery, ("py-running-code", 3)).direct_attempts == 1
    assert db.get(mastery.Mastery, ("py-running-code", 2)).direct_attempts == 0  # only the usual credit below


def test_a_studied_lesson_is_not_shown_again(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    past_pretest(db, s)
    assert sess.current(db, s)["type"] == "lesson"
    sess.advance(db, s)
    answer(db, s, correct=False)  # the pretest question again
    sess.advance(db, s)
    first = sess.current(db, s)
    assert first["context"] == "practice" and first["has_lesson"]
    sess.end(db, s)

    again = sess.start_focus(db, "py-running-code")
    assert [st["type"] for st in again.state["queue"]] == ["practice"] * 3
    step = sess.current(db, again)
    assert step["type"] == "item" and step["has_lesson"]
    # Planned sessions skip it too.
    assert all(st["type"] != "lesson" or st["topic_id"] != "py-running-code" for st in sess.plan_daily(db, graph))


def test_steps_for_a_level_mastered_since_planning_are_dropped(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    mastery.infer_known(db, "py-running-code", 1)  # e.g. learned elsewhere in the meantime
    assert sess.current(db, s)["type"] == "complete"


def test_reviews_dont_offer_the_lesson(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    sess.current(db, s)  # writes the lesson
    mastery.infer_known(db, "py-running-code", 1)
    unit = scheduler.ensure_unit(db, "py-running-code", 1)
    unit.due = scheduler.now_utc()
    review = sess.start_daily(db, new_topics=0)
    step = sess.current(db, review)
    assert step["context"] == "review" and not step["has_lesson"]


def _ask_tutor(db, item_id):
    from swe_tutor.db.models import ChatMessage

    db.add(ChatMessage(thread=f"item:{item_id}", role="user", content="what does this mean?"))
    db.flush()


def test_asking_the_tutor_before_answering_counts_as_a_hint(db, graph, fake_llm, monkeypatch):
    from swe_tutor.db.models import Attempt

    s = sess.start_focus(db, "py-running-code")
    past_pretest(db, s)
    sess.current(db, s)
    sess.advance(db, s)  # past the lesson
    step = sess.current(db, s)
    _ask_tutor(db, step["item"]["id"])
    monkeypatch.setattr(sess.tutor, "help_asked", lambda _item, asked: len(asked))  # not just what it means
    result = sess.submit(db, s, {"choice": 0}, 3, 20_000)
    assert result["tutor_help"] == 1
    assert db.get(Attempt, result["attempt_id"]).hints_used == 1


def test_a_diagnostic_answer_the_tutor_helped_with_settles_nothing_as_known(db, graph, fake_llm):
    s = sess.start_diagnostic(db, "python")
    step = sess.current(db, s)
    _ask_tutor(db, step["item"]["id"])
    sess.submit(db, s, {"choice": 0}, 4, 20_000)  # right, after being taught
    assert step["topic"]["id"] not in s.state["diagnostic"]["known"]


def test_wrong_answers_keep_practising_then_remediate(db, graph, fake_llm):
    for t in ["py-running-code", "py-values-types", "py-expressions"]:
        mastery.infer_known(db, t, 3)
    mastery.infer_known(db, "py-conditionals", 1)  # a first level stops sooner (tests/test_struggle_and_coast.py)
    s = sess.start_focus(db, "py-conditionals")
    sess.advance(db, s)  # past the lesson
    seen_remediation = False
    for _ in range(12):
        step = sess.current(db, s)
        if step["type"] == "complete":
            break
        if step["type"] != "item":
            sess.advance(db, s)
            continue
        if step["context"] == "remediation":
            seen_remediation = True
            break
        sess.submit(db, s, {"choice": 1}, 2, 10_000)
        sess.advance(db, s)
    assert seen_remediation


def test_failed_review_is_retested_once(db, graph, fake_llm):
    mastery.infer_known(db, "py-loops", 3)
    unit = scheduler.ensure_unit(db, "py-loops", 3)
    unit.due = scheduler.now_utc()
    s = sess.start_daily(db, new_topics=0)
    assert [st["type"] for st in s.state["queue"]] == ["review", "coding", "coding", "coding"]  # + the coding block
    s.state = {**s.state, "queue": s.state["queue"][:1]}  # just the review here
    answer(db, s, correct=False)
    # The review comes back once as a re-test of that answer (no extra one at the end).
    assert [st["type"] for st in s.state["queue"]] == ["retest"]
    sess.advance(db, s)
    _answer_right(db, s, right=False)  # its re-test, missed too (wrong by its own key)
    second = {"attempt_id": s.state["history"][-1]["attempt_id"]}
    # Asked twice: enough for one session. It's explained again instead (tests/test_reteach.py).
    assert [st["type"] for st in s.state["queue"]] == ["reteach_card"]
    sess.end(db, s)
    from swe_tutor.db.settings_store import get_setting

    follow = get_setting(db, "follow_ups")
    assert [(e["topic_id"], e["level"], e["attempt_id"]) for e in follow] == [("py-loops", 3, second["attempt_id"])]


def test_a_review_put_right_on_its_second_chance_needs_no_follow_up(db, graph, fake_llm):
    mastery.infer_known(db, "py-loops", 3)
    unit = scheduler.ensure_unit(db, "py-loops", 3)
    unit.due = scheduler.now_utc()
    s = sess.start_daily(db, new_topics=0)
    s.state = {**s.state, "queue": s.state["queue"][:1]}
    answer(db, s, correct=False)
    sess.advance(db, s)
    _answer_right(db, s)  # its re-test, put right
    sess.end(db, s)
    from swe_tutor.db.settings_store import get_setting

    assert not get_setting(db, "follow_ups")


def test_diagnostic_session_end_to_end(db, graph, fake_llm):
    s = sess.start_diagnostic(db, "python")
    asked = 0
    while True:
        step = sess.current(db, s)
        if step["type"] == "complete":
            break
        # Knows everything up to functions, nothing beyond.
        topic = step["topic"]["id"]
        knows = topic in {
            "py-running-code",
            "py-values-types",
            "py-expressions",
            "py-conditionals",
            "py-loops",
            "py-functions",
        }
        sess.submit(db, s, {"choice": 0 if knows else 1}, 3, 15_000)
        sess.advance(db, s)
        asked += 1
        assert asked < 30
    summary = s.summary
    assert "py-functions" in summary["known"]
    assert "py-classes" in summary["unknown"]
    edges = mastery.topic_edges(db)
    assert edges.get("py-loops", 0) >= 3
    assert edges.get("py-classes", 0) == 0


def test_diagnostic_from_scratch_ends_immediately(db, fake_llm):
    s = sess.start_diagnostic(db, "python", from_scratch=True)
    assert s.ended_at is not None
    assert sess.current(db, s)["type"] == "complete"


def test_item_payload_hides_answers(db, fake_llm):
    item = Item(
        topic_id="py-loops",
        level=3,
        kind="parsons",
        prompt="order",
        data={"lines": ["a = 1", "b = 2", "print(a + b)"], "reference_answer": "x", "tests": "t", "rubric": ["r"]},
    )
    db.add(item)
    db.flush()
    p = sess.item_payload(item)
    assert "reference_answer" not in p and "tests" not in p and "rubric" not in p
    assert sorted(p["lines"]) == sorted(item.data["lines"]) and p["lines"] != item.data["lines"]


def test_timestamps_round_trip_timezone_aware(db, fake_llm):
    s = sess.start_diagnostic(db, "python", from_scratch=True)
    db.expire_all()
    s = db.get(type(s), s.id)
    assert s.started_at.tzinfo is not None and s.ended_at.tzinfo is not None
    # Ending an already-ended session (e.g. a double click) must not fail.
    sess.end(db, s)


def test_recall_queue_asks_now_then_a_week_later(db, graph):
    from datetime import UTC, datetime, timedelta

    from swe_tutor.db.models import Resource
    from swe_tutor.db.settings_store import get_setting, set_setting

    r = Resource(topic_id="py-loops", url="https://example.com", title="Loops", kind="article")
    db.add(r)
    db.flush()
    set_setting(db, "recall_queue", ["py-conditionals"])  # an entry in the old format
    sess.queue_resource_recall(db, r)
    preview = sess.recall_steps(db, {}, consume=False)
    assert [(s["topic_id"], s.get("resource_id")) for s in preview] == [
        ("py-conditionals", None),
        ("py-loops", r.id),
        ("py-loops", r.id),
    ]
    assert len(get_setting(db, "recall_queue")) == 2  # a preview changes nothing
    assert len(sess.recall_steps(db, {})) == 3
    [follow_up] = get_setting(db, "recall_queue")
    due = datetime.fromisoformat(follow_up["due"])
    assert follow_up["round"] == 2 and due - datetime.now(UTC) > timedelta(days=6)
    assert sess.recall_steps(db, {}) == []  # not due yet


def test_page_text_skips_page_chrome():
    from swe_tutor.llm.resources import _PageText

    parser = _PageText()
    parser.feed(
        '<html><head><meta name="description" content="How loops work"><script>var x</script></head>'
        "<body><nav>Home | About</nav><article><h1>Loops</h1><p>A loop repeats code.</p></article>"
        "<footer>(c) 2026</footer></body></html>"
    )
    text = "".join(parser.parts)
    assert parser.description == "How loops work"
    assert "A loop repeats code." in text and "Home" not in text and "var x" not in text and "2026" not in text


def test_a_retired_question_chosen_in_advance_is_replaced(db, graph, fake_llm):
    from swe_tutor.db.models import StudySession

    old = Item(topic_id="py-loops", level=1, kind="short", prompt="Old question", data={}, retired=True)
    db.add(old)
    db.flush()
    s = StudySession(
        kind="focus",
        state={
            "queue": [{"type": "practice", "topic_id": "py-loops", "level": 1, "item_id": old.id}],
            "current": None,
            "history": [],
        },
    )
    db.add(s)
    db.flush()
    step = sess.current(db, s)
    assert step["type"] == "item" and step["item"]["id"] != old.id


def test_the_running_count_is_kept_with_the_session(db, graph, fake_llm):
    """The "N right · N levels learned" beside the progress bar: kept in the session, so leaving
    and resuming carries on from it. A question before its lesson and a miss don't add to it."""
    s = sess.start_focus(db, "py-running-code")
    past_pretest(db, s)
    sess.advance(db, s)  # the lesson
    assert answer(db, s)["tally"] == {"right": 1, "learned": 0}
    sess.advance(db, s)
    r = answer(db, s)
    assert r["newly_mastered"] and r["tally"] == {"right": 2, "learned": 1}
    db.commit()
    db.expire_all()  # left and resumed: a fresh read of the session
    assert sess.current(db, db.get(type(s), s.id))["progress"]["tally"] == {"right": 2, "learned": 1}


def test_a_mock_s_held_marks_add_nothing_to_the_running_count(db, graph, fake_llm, monkeypatch):
    from swe_tutor.engine import mock

    monkeypatch.setattr(mock, "running", lambda s: True)
    s = sess.start_focus(db, "py-running-code")
    past_pretest(db, s)
    sess.advance(db, s)
    assert answer(db, s)["tally"] == {"right": 0, "learned": 0}


def test_a_miss_adds_nothing_to_the_running_count(db, graph, fake_llm):
    s = sess.start_focus(db, "py-running-code")
    past_pretest(db, s)
    sess.advance(db, s)
    assert answer(db, s, correct=False)["tally"] == {"right": 0, "learned": 0}
