"""Rules from the learning audit: a level rests only after days with misses (re-tests and reviews
count), re-teaching gives one full new lesson then short ones on the misconceptions, a lost level
goes back to learning, practice after a miss gets easier, lesson checks don't drive the streak, a
missed review is re-tested, skipping for later keeps the question, and interview work can't learn a
level past prerequisites you haven't met."""

from datetime import UTC, datetime, timedelta

from swe_tutor.db.models import Attempt, Item, Lesson, ReviewUnit, StudySession
from swe_tutor.engine import mastery, pace, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate

NOW = datetime(2026, 12, 1, 12, tzinfo=UTC)
W = mastery.DIRECT_WEIGHT


def _answer(db, topic, level, when, score, context="practice", kind="short", difficulty=2, concept=""):
    item = Item(
        topic_id=topic,
        level=level,
        kind=kind,
        prompt=f"q {topic} {level} {when} {id(object())}",
        model="fake",
        difficulty=difficulty,
        data={"key_concept": concept} if concept else {},
    )
    db.add(item)
    db.flush()
    db.add(Attempt(item_id=item.id, context=context, response={}, score=score, feedback={}, created_at=when))
    db.flush()
    return item


# ---------------------------------------------------------------- resting


def test_right_answers_on_two_days_dont_rest_a_level(db):
    for days_ago in (2, 1):
        _answer(db, "tool-shell", 3, NOW - timedelta(days=days_ago), 1.0)
    assert pace.levels(db, {"tool-shell": 2}, NOW) == ({}, {})


def test_misses_in_retests_and_reviews_count_as_struggle_days(db):
    _answer(db, "tool-shell", 3, NOW - timedelta(days=2), 0.2, context="retest")
    _answer(db, "tool-shell", 3, NOW - timedelta(days=1), 0.3, context="review")
    resting, _ = pace.levels(db, {"tool-shell": 2}, NOW)
    assert resting[("tool-shell", 3)] == pace.Rest(NOW - timedelta(days=1) + pace.REST, "struggle")
    assert pace.REST == timedelta(days=2)


def test_partly_right_isnt_a_struggle_day(db):
    for days_ago in (2, 1):
        _answer(db, "tool-shell", 3, NOW - timedelta(days=days_ago), 0.7)
    assert pace.levels(db, {"tool-shell": 2}, NOW) == ({}, {})


# ---------------------------------------------------------------- re-teaching


def test_the_first_reteach_is_a_full_new_lesson_and_later_ones_are_short(db, graph):
    db.add(
        Lesson(
            topic_id="tool-shell", level=3, style="worked", content={"parts": [{}]}, created_at=NOW - timedelta(days=10)
        )
    )
    _answer(db, "tool-shell", 3, NOW - timedelta(days=9), 0.2)
    first = generate.lesson_request(db, graph, {}, "tool-shell", 3, since=(NOW - timedelta(days=8)).isoformat())
    assert generate.RETEACH in first and generate.RETEACH_MINI not in first

    db.add(
        Lesson(
            topic_id="tool-shell", level=3, style="worked", content={"parts": [{}]}, created_at=NOW - timedelta(days=5)
        )
    )  # the full re-teach, written after practice began
    db.flush()
    again = generate.lesson_request(db, graph, {}, "tool-shell", 3, since=(NOW - timedelta(days=1)).isoformat())
    assert generate.RETEACH_MINI in again and generate.RETEACH not in again


# ---------------------------------------------------------------- a lost level


def _review_session(db, topic="py-loops", level=3):
    mastery.infer_known(db, topic, level)
    unit = scheduler.ensure_unit(db, topic, level)
    unit.due = scheduler.now_utc()
    s = sess.start_daily(db, new_topics=0)
    s.state = {**s.state, "queue": [st for st in s.state["queue"] if st["type"] == "review"][:1]}
    return s


def _miss(db, s):
    step = sess.current(db, s)
    assert step["type"] == "item", step
    key = db.get(Item, step["item"]["id"]).data["answer_index"]
    return sess.submit(db, s, {"choice": (key + 1) % 4}, 3, 20_000)


def test_a_lost_level_stops_its_reviews_and_goes_back_to_learning(db, graph, fake_llm):
    s = _review_session(db)
    _miss(db, s)  # a slip: still learned, held at the line
    assert db.get(ReviewUnit, ("py-loops", 3)) is not None
    s.state = {**s.state, "queue": [{"type": "review", "topic_id": "py-loops", "level": 3}]}
    sess.advance(db, s)
    _miss(db, s)  # the second miss in a row loses it
    assert not mastery.is_mastered(db.get(mastery.Mastery, ("py-loops", 3)))
    assert db.get(ReviewUnit, ("py-loops", 3)) is None


def test_units_of_levels_no_longer_learned_are_dropped_at_start(db):
    mastery.infer_known(db, "py-loops", 2)
    scheduler.ensure_unit(db, "py-loops", 1)
    scheduler.ensure_unit(db, "py-loops", 2)
    row = db.get(mastery.Mastery, ("py-loops", 2))
    row.alpha, row.beta, row.inferred = 3.0, 5.0, False
    db.flush()
    assert scheduler.drop_units_for_unlearned(db) == [("py-loops", 2)]
    assert db.get(ReviewUnit, ("py-loops", 1)) is not None
    assert db.get(ReviewUnit, ("py-loops", 2)) is None


# ---------------------------------------------------------------- a missed review


def test_a_missed_review_comes_back_as_a_retest_of_that_answer(db, graph, fake_llm):
    s = _review_session(db)
    missed = _miss(db, s)
    assert [(st["type"], st.get("of")) for st in s.state["queue"]] == [("retest", missed["attempt_id"])]


def test_a_missed_phone_review_still_comes_back_as_a_review(db, graph, fake_llm):
    s = _review_session(db)
    s.state = {**s.state, "queue": [{**s.state["queue"][0], "phone": True}]}
    _miss(db, s)
    assert [st["type"] for st in s.state["queue"]] == ["review"]


# ---------------------------------------------------------------- easier after a miss


def test_after_a_miss_an_easier_question_beats_an_unasked_concept(db, graph):
    _answer(db, "tool-shell", 2, NOW, 1.0, kind="mcq", concept="pipes")
    hard_new_concept = Item(
        topic_id="tool-shell",
        level=2,
        kind="mcq",
        prompt="redirection to a file, append mode",
        model="fake",
        difficulty=3,
        data={"key_concept": "redirection"},
    )
    easy_asked_concept = Item(
        topic_id="tool-shell",
        level=2,
        kind="mcq",
        prompt="sort then uniq count lines",
        model="fake",
        difficulty=1,
        data={"key_concept": "pipes"},
    )
    db.add_all([hard_new_concept, easy_asked_concept])
    db.flush()
    usual = generate.select_item(db, graph, {}, "tool-shell", 2, ["mcq"], generate=False, difficulty=1)
    assert usual.id == hard_new_concept.id
    eased = generate.select_item(db, graph, {}, "tool-shell", 2, ["mcq"], generate=False, difficulty=1, after_miss=True)
    assert eased.id == easy_asked_concept.id


def test_a_practice_miss_marks_the_next_practice_step(db, graph):
    s = StudySession(kind="focus", state={"queue": [], "history": []}, summary={})
    db.add(s)
    db.flush()
    sess._after_practice(db, s, graph, "py-loops", 1, False, missed=True)
    assert s.state["queue"][0] == {"type": "practice", "topic_id": "py-loops", "level": 1, "after_miss": True}
    sess._after_practice(db, s, graph, "py-loops", 1, False, missed=False)
    assert "after_miss" not in s.state["queue"][0]


# ---------------------------------------------------------------- the streak


def test_lesson_checks_and_try_first_neither_raise_nor_reset_the_streak(db):
    for _ in range(2):
        mastery.record_direct(db, "py-loops", 1, mastery.attempt_evidence(1.0, context="practice"))
    for context in ("check", "try_first"):
        mastery.record_direct(db, "py-loops", 1, mastery.attempt_evidence(1.0, context=context))
        mastery.record_direct(db, "py-loops", 1, mastery.attempt_evidence(0.0, context=context))
    assert db.get(mastery.Mastery, ("py-loops", 1)).streak == 2


# ---------------------------------------------------------------- skipping


def _to_item(db, s):
    while sess.current(db, s)["type"] != "item":
        sess.advance(db, s)
    return sess.current(db, s)["item"]["id"]


def test_skipping_for_later_keeps_the_question_and_a_bad_one_retires_it(db, graph, fake_llm):
    s = sess.start_focus(db, "py-loops")
    first = _to_item(db, s)
    sess.skip(db, s, retire=False)
    assert not db.get(Item, first).retired
    second = _to_item(db, s)
    sess.skip(db, s)
    assert db.get(Item, second).retired


# ---------------------------------------------------------------- interview credit


def test_held_evidence_cant_learn_a_level_or_those_below(db):
    for _ in range(6):
        mastery.record_direct(db, "ds-design-process", 3, mastery.Evidence(1.0, W), hold=True)
    for level in (1, 2, 3):
        row = db.get(mastery.Mastery, ("ds-design-process", level))
        assert row is not None and not mastery.is_mastered(row)
        assert mastery.mean(row) > 0.79


def _apply(db, s, graph, topic, level):
    item = _answer(db, topic, level, NOW, 1.0)
    attempt = db.query(Attempt).filter(Attempt.item_id == item.id).one()
    sess.apply_learning(db, s, graph, {"type": "practice", "topic_id": topic, "level": level}, item, attempt)


def test_an_interview_session_cant_learn_a_level_whose_prerequisites_arent_met(db, graph, no_concepts):
    interview = StudySession(kind="interview", state={"queue": [], "history": []}, summary={})
    daily = StudySession(kind="daily", state={"queue": [], "history": []}, summary={})
    db.add_all([interview, daily])
    db.flush()
    for _ in range(4):
        _apply(db, interview, graph, "ds-design-process", 1)
    assert not mastery.is_mastered(db.get(mastery.Mastery, ("ds-design-process", 1)))
    for _ in range(3):  # the same answers on an unlocked topic learn it
        _apply(db, interview, graph, "py-running-code", 1)
    assert mastery.is_mastered(db.get(mastery.Mastery, ("py-running-code", 1)))
