"""From L4, right answers on two different days (gates.two_days, award.rules): one good sitting isn't
depth. A level right on one day only is right for today, and waits for a later day as a hard level does.
At L5 each of the two is a whole piece of work, a design or an argument, and two of them learn it."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi import BackgroundTasks

from swe_tutor.api import content, meta
from swe_tutor.db.models import Attempt, Item, Mastery, ReviewUnit, StudySession, Topic
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import award, custom, gates, hard, mastery, pace, rescore, scheduler
from swe_tutor.engine import session as sess

TOPIC = "agt-how-llms-behave"  # builds on nothing
A_DAY = timedelta(days=1)


@pytest.fixture(autouse=True)
def ready_for_l4(db):
    db.get(Topic, TOPIC).target_level = 4
    mastery.infer_known(db, TOPIC, 3)


def _item(db, level=4, kind="scenario", concept="", topic=TOPIC):
    item = Item(
        topic_id=topic,
        level=level,
        kind=kind,
        prompt=f"q{db.query(Item).count()}",
        model="fake",
        data={"key_concept": concept},
    )
    db.add(item)
    db.flush()
    return item


def _attempt(db, item, score=1.0, days_ago=0, context="practice", **kw):
    a = Attempt(
        item_id=item.id, item=item, context=context, response={}, score=score, confidence=3, feedback={},
        created_at=datetime.now(UTC) - days_ago * A_DAY, **kw,
    )  # fmt: skip
    db.add(a)
    db.flush()
    return a


def _session(db, *queue):
    s = StudySession(kind="focus", state={"queue": list(queue), "history": []}, summary={})
    db.add(s)
    db.flush()
    return s


def _live(db, graph, item=None, score=1.0, s=None):
    """An answer given now, through a session."""
    item = item or _item(db)
    step = {"type": "practice", "topic_id": item.topic_id, "level": item.level}
    return sess.apply_learning(db, s or _session(db), graph, step, item, _attempt(db, item, score))


def _one_short(db, graph, level=4, answers=3):
    """A level one right answer from the line, with everything else it asks for already shown."""
    row = mastery.get_or_create(db, TOPIC, level)
    row.alpha, row.beta, row.streak, row.direct_attempts = 3.9, 1.1, 2, answers
    row.produced = row.practised = row.applied = True
    row.covered = {c: "right" for c in graph.topics[TOPIC].key_concepts}
    db.flush()
    return row


def _a_day_passes(db, row):
    for a in db.query(Attempt):
        a.created_at -= A_DAY
    row.provisional_since -= A_DAY
    db.flush()


def _waiting(db, graph, level=4):
    row = _one_short(db, graph, level)
    _live(db, graph, _item(db, level))
    assert mastery.confirming_today(row)
    return row


# ---------------------------------------------------------------- one sitting isn't enough


def test_l4_right_in_one_sitting_waits_for_another_day(db, graph):
    step = {"type": "practice", "topic_id": TOPIC, "level": 4}
    s = _session(db, *[dict(step) for _ in range(8)])
    for concept in graph.topics[TOPIC].key_concepts:
        effects = _live(db, graph, _item(db, concept=concept), s=s)
    row = db.get(Mastery, (TOPIC, 4))
    assert mastery.confirming_today(row) and not effects["newly_mastered"]
    assert db.get(ReviewUnit, (TOPIC, 4)) is None
    assert not s.state["queue"]  # nothing more today can learn it

    _a_day_passes(db, row)
    assert _live(db, graph)["newly_mastered"]
    # Only a hard level's first review comes early.
    assert scheduler._as_utc(db.get(ReviewUnit, (TOPIC, 4)).due) > datetime.now(UTC) + hard.FIRST_REVIEW


@pytest.mark.parametrize(
    "earlier, counts",
    [
        ({}, True),
        ({"level": 5}, True),  # deeper shows it too
        ({"level": 3}, False),
        ({"score": 0.7}, False),
        ({"days_ago": 0}, False),
        ({"context": "check"}, False),
        ({"context": "try_first"}, False),
        ({"context": "pretest"}, False),
        ({"assisted": True}, False),
        ({"hints_used": mastery.HINTS_TOO_MANY}, False),
        ({"discounted": True}, False),
    ],
    ids=str,
)
def test_a_right_answer_outside_the_lesson_on_an_earlier_day_is_what_counts(db, graph, earlier, counts):
    earlier = {"days_ago": 1, **earlier}
    _attempt(db, _item(db, earlier.pop("level", 4)), **earlier)
    row = _one_short(db, graph)
    _live(db, graph)
    assert mastery.is_mastered(row) is counts
    assert (row.provisional_since is None) is counts


def test_a_level_a_deeper_answer_lifts_waits_too_and_a_deeper_one_confirms_it(db, graph):
    row = _one_short(db, graph)
    _live(db, graph, _item(db, 5, "design"))
    assert mastery.confirming_today(row)
    _a_day_passes(db, row)
    _live(db, graph, _item(db, 5, "design"))
    assert mastery.is_mastered(row) and db.get(ReviewUnit, (TOPIC, 4)) is not None


def test_credit_from_another_topic_cant_learn_it_in_one_day(db, graph):
    row = _one_short(db, graph)
    row.alpha, row.beta = 4.0, 1.01
    ev = mastery.attempt_evidence(1.0, kind="scenario")
    assert not award.credit(db, graph, TOPIC, 4, ev, 1.0)
    _attempt(db, _item(db), days_ago=1)
    assert award.credit(db, graph, TOPIC, 4, ev, 1.0)


@pytest.mark.parametrize("later", [{"context": "check"}, {"hints_used": mastery.HINTS_TOO_MANY}], ids=str)
def test_the_answer_on_the_later_day_has_to_count_too(db, graph, later):
    row = _waiting(db, graph)
    _a_day_passes(db, row)
    item = _item(db)
    award.answer(db, graph, item, _attempt(db, item, **later))
    assert mastery.above_line(row) and not mastery.is_mastered(row)
    _live(db, graph)
    assert mastery.is_mastered(row)


# ---------------------------------------------------------------- L5: two whole designs


@pytest.fixture
def ready_for_l5(db):
    db.get(Topic, TOPIC).target_level = 5
    mastery.infer_known(db, TOPIC, 4)


def _design(db, graph, score=1.0, item=None, kind="design", **answer):
    """An answer at L5 given now, through a session. Returns the level's belief."""
    item = item or _item(db, 5, kind)
    step = {"type": "practice", "topic_id": TOPIC, "level": 5}
    sess.apply_learning(db, _session(db), graph, step, item, _attempt(db, item, score, **answer))
    return db.get(Mastery, (TOPIC, 5))


@pytest.mark.parametrize("kind", ["design", "argue", "critique", "scenario"])
def test_two_right_designs_on_two_days_learn_l5(db, graph, ready_for_l5, kind):
    """There's no list of key concepts to get through one by one: a design uses most of them at once."""
    row = _design(db, graph, kind=kind)
    assert mastery.confirming_today(row)
    _design(db, graph, kind=kind)
    assert mastery.confirming_today(row)  # both on one day
    _a_day_passes(db, row)
    _design(db, graph, kind=kind)
    assert mastery.is_mastered(row) and db.get(ReviewUnit, (TOPIC, 5)) is not None


def test_the_same_design_twice_is_one_design(db, graph, ready_for_l5):
    design = _item(db, 5, "design")
    row = _design(db, graph, item=design)
    _a_day_passes(db, row)
    _design(db, graph, item=design)
    assert not mastery.is_mastered(row) and not mastery.confirming_today(row)  # another one today would do it
    _design(db, graph)
    assert mastery.is_mastered(row)


def test_a_missed_design_starts_the_count_again(db, graph, ready_for_l5):
    row = _design(db, graph)
    _a_day_passes(db, row)
    _design(db, graph, 0.3)
    assert not mastery.above_line(row) and row.provisional_since is None
    _design(db, graph)
    assert mastery.confirming_today(row)  # yesterday's was before the miss
    _a_day_passes(db, row)
    _design(db, graph)
    assert mastery.is_mastered(row)


def test_a_partly_right_design_neither_counts_nor_starts_the_count_again(db, graph, ready_for_l5):
    row = _design(db, graph)
    _a_day_passes(db, row)
    _design(db, graph, 0.7)
    assert mastery.above_line(row) and not mastery.is_mastered(row)
    _design(db, graph)
    assert mastery.is_mastered(row)


@pytest.mark.parametrize("answer", [
    {"kind": "short"}, {"kind": "mcq"}, {"context": "check"}, {"hints_used": mastery.HINTS_TOO_MANY}, {"assisted": True},
], ids=str)  # fmt: skip
def test_only_a_whole_design_of_your_own_counts(db, graph, ready_for_l5, answer):
    """A quick re-test or a design you were led through can't stand in for one of them, first or second."""
    row = _design(db, graph, **answer)
    assert not mastery.above_line(row)
    _design(db, graph)
    assert mastery.confirming_today(row)
    _a_day_passes(db, row)
    _design(db, graph, **answer)
    assert not mastery.is_mastered(row)


def test_a_project_milestone_isnt_one_of_the_designs(db, graph, ready_for_l5):
    award.record(db, graph, TOPIC, 5, award.built(1.0))
    row = db.get(Mastery, (TOPIC, 5))
    assert not mastery.above_line(row)
    _design(db, graph)
    _a_day_passes(db, row)
    award.record(db, graph, TOPIC, 5, award.built(1.0))
    assert not mastery.is_mastered(row)


@pytest.mark.parametrize("missed_since", [False, True])
def test_a_design_put_right_later_counts_for_its_own_day(db, graph, ready_for_l5, missed_since):
    a = _attempt(db, _item(db, 5, "design"), 0.7, days_ago=2)
    if missed_since:
        _attempt(db, _item(db, 5, "design"), 0.2, days_ago=1)
    row = _design(db, graph)
    assert mastery.confirming_today(row)
    a.score = 0.9
    sess._regrade_earlier(db, a, 0.7)
    assert mastery.is_mastered(row) is not missed_since


def test_a_session_asks_for_one_design_and_moves_on_when_its_right(db, graph, ready_for_l5):
    """A second one the same day couldn't count, so it isn't planned, or written ahead. Nor could one before
    the lesson, which a level you were right on yourself would start its next one with."""
    db.get(Mastery, (TOPIC, 4)).direct_attempts = 3
    lesson, practice = sess.topic_block(db, TOPIC, 5)
    assert (lesson["type"], practice["type"]) == ("lesson", "practice")
    assert sess._step_minutes(practice) == sess.DESIGN_MINUTES
    assert sess._step_minutes(lesson) + sess._step_minutes(practice) == custom.level_minutes(5)
    assert gates.to_show(db, graph, [practice]) == {}  # any design will do: none is aimed at one concept

    s = _session(db)
    for score, asked_again in ((0.3, True), (1.0, False)):
        s.state = {**s.state, "queue": []}
        item = _item(db, 5, "design")
        sess.apply_learning(db, s, graph, practice, item, _attempt(db, item, score))
        assert any(st["type"] == "practice" for st in s.state["queue"]) is asked_again


def test_the_countdown_and_the_topic_page_say_what_l5_takes(db, graph, ready_for_l5):
    step = {"type": "practice", "topic_id": TOPIC, "level": 5}

    def left():
        p = sess.level_progress(db, graph, _session(db), step)
        return p["needed"], p["gate"], content._next_level(db, graph, TOPIC, 4)["needs"]

    assert left() == (1, "later_day", ["two_right"])
    assert content._next_level(db, graph, TOPIC, 4)["ideas"] == 0
    row = _design(db, graph)
    assert left() == (0, "later_day", ["later_day"])
    _a_day_passes(db, row)
    assert left() == (1, None, ["another"])


def test_the_design_that_learns_l5_is_a_hard_one(db, graph, ready_for_l5):
    step = {"type": "practice", "topic_id": TOPIC, "level": 5}
    assert sess.target_difficulty(db, step) < 3
    _a_day_passes(db, _design(db, graph))
    assert sess.target_difficulty(db, step) == 3


def test_a_test_out_goes_no_deeper_than_l4(db, graph):
    """Two quick questions can't stand in for two designs."""
    db.get(Topic, TOPIC).target_level = 5
    assert {st["level"] for st in sess.start_testout(db, TOPIC).state["queue"]} == {4}
    mastery.infer_known(db, TOPIC, 4)
    with pytest.raises(ValueError, match="L5"):
        sess.start_testout(db, TOPIC)


@pytest.mark.parametrize("target, edge, asks", [(3, 0, 3), (5, 3, 4), (5, 4, None)])
def test_the_pages_offer_a_test_out_at_the_level_it_asks(db, graph, target, edge, asks):
    """The button names the level, and isn't there where the test-out would be refused."""
    set_setting(db, "onboarded", True)
    set_setting(db, "goals", [TOPIC])
    db.get(Topic, TOPIC).target_level = target
    db.query(Mastery).filter_by(topic_id=TOPIC).delete()
    if edge:
        mastery.infer_known(db, TOPIC, edge)
    db.commit()
    today = {f["topic_id"]: f for f in meta.today(BackgroundTasks(), db)["frontier"]}
    assert today[TOPIC]["testout_level"] == content.topic_detail(TOPIC, db)["testout_level"] == asks


@pytest.mark.parametrize("days, learned", [((0, 1), True), ((0, 0), False), ((0,), False)])
def test_the_replay_counts_designs_the_same_way(db, graph, ready_for_l5, days, learned):
    for day in days:
        _attempt(db, _item(db, 5, "design")).created_at = gates.TWO_DAYS_SINCE + timedelta(days=day, hours=12)
    db.flush()
    replayed = rescore.replay_all(db, graph)[TOPIC, 5]
    assert replayed["alpha"] / (replayed["alpha"] + replayed["beta"]) >= mastery.MASTERY_THRESHOLD
    assert (replayed["provisional_since"] is None) is learned


# ---------------------------------------------------------------- what it doesn't apply to


def test_a_level_a_diagnostic_places_doesnt_wait(db, graph):
    row = _one_short(db, graph)
    award.record(db, graph, TOPIC, 4, mastery.attempt_evidence(1.0, context="diagnostic"), placing=True)
    assert mastery.is_mastered(row)


@pytest.mark.parametrize("level", [4, 5])
def test_drills_follow_their_own_rules(db, graph, level):
    for n in range(3):
        award.record(db, graph, "iv-design-requirements", level, mastery.attempt_evidence(1.0, kind="design"))
        assert mastery.is_mastered(db.get(Mastery, ("iv-design-requirements", level))) is (n > 0)


def _test_out(db, graph, topic=TOPIC):
    """Both questions right, picked rather than written, on ideas the level still had to show."""
    s, level = sess.start_testout(db, topic), graph.topics[topic].target_level
    for _ in range(sess.TESTOUT_QUESTIONS):
        item = _item(db, level, "mcq", topic=topic)
        a = _attempt(db, item, context="testout", session_id=s.id)
        effects = sess.apply_learning(db, s, graph, {"type": "testout", "topic_id": topic, "level": level}, item, a)
    return effects["testout"]


@pytest.mark.parametrize("topic", [TOPIC, "net-internet-basics"])  # aims for L4, and for less
def test_passing_a_test_out_makes_every_level_known(db, graph, topic):
    level = graph.topics[topic].target_level
    assert _test_out(db, graph, topic) == {"passed": True, "level": level, "waits": False}
    assert mastery.topic_edges(db)[topic] == level
    assert all(db.get(ReviewUnit, (topic, lv)) for lv in range(1, level + 1))
    # So does the replay.
    replayed = rescore.replay_all(db, graph)[topic, level]
    assert replayed["alpha"] / (replayed["alpha"] + replayed["beta"]) >= mastery.MASTERY_THRESHOLD
    assert replayed["provisional_since"] is None


def test_a_test_out_settles_a_level_that_was_waiting(db, graph):
    row = _waiting(db, graph)
    _test_out(db, graph)
    assert mastery.is_mastered(row)


def test_a_hard_level_passed_in_a_test_out_still_waits_for_a_later_day(db, graph):
    row = _one_short(db, graph, answers=40)
    row.alpha, row.beta, row.streak = 6.0, 6.0, 0
    assert _test_out(db, graph) == {"passed": True, "level": 4, "waits": True}
    assert mastery.confirming_today(row) and mastery.topic_edges(db)[TOPIC] == 3
    _a_day_passes(db, row)
    _live(db, graph)
    assert mastery.is_mastered(row)


# ---------------------------------------------------------------- a mark changed later


@pytest.mark.parametrize("right_before", [False, True])
def test_a_dispute_won_on_an_earlier_answer_counts_for_its_own_day(db, graph, right_before):
    if right_before:
        _attempt(db, _item(db), days_ago=3)
    a = _attempt(db, _item(db), 0.3, days_ago=1)
    row = _one_short(db, graph)
    row.alpha, row.beta = 7.0, 2.4  # its miss is in here: right instead, the level is over the line
    a.score = 1.0
    sess._regrade_earlier(db, a, 0.3)
    assert mastery.is_mastered(row) is right_before
    _live(db, graph)  # that answer was yesterday's, so a right one today makes two days
    assert mastery.is_mastered(row)


# ---------------------------------------------------------------- what comes next


def test_a_level_right_for_today_is_left_until_a_later_day(db, graph):
    set_setting(db, "goals", [TOPIC])

    def planned():
        return any(
            st["topic_id"] == TOPIC and st["level"] == 4 and st["type"] in sess.BLOCK_TYPES
            for st in sess.plan_daily(db, graph, consume_recall=False)
        )

    row = _one_short(db, graph)
    assert planned()
    _live(db, graph)
    assert not planned()
    _a_day_passes(db, row)
    assert planned()


def test_a_waiting_level_is_asked_again_not_taught_again(db, graph):
    """Misses on two days rest a level, then bring a new lesson. Right since, all it needs is asking again."""
    for days_ago in (2, 1):
        _attempt(db, _item(db), 0.2, days_ago)
    row = _waiting(db, graph)
    assert pace.levels(db, mastery.topic_edges(db))[0][TOPIC, 4].reason == "confirm"
    _a_day_passes(db, row)
    assert pace.levels(db, mastery.topic_edges(db)) == ({}, {})


def test_keep_going_skips_a_level_right_for_today(db, graph):
    graph.topics[TOPIC].target_level = 3  # learned to its target: a level deeper is what's left
    assert [st["level"] for st in sess.keep_going_steps(db, graph) if st["topic_id"] == TOPIC]
    _waiting(db, graph)
    assert not [st for st in sess.keep_going_steps(db, graph) if st["topic_id"] == TOPIC]


def test_studying_a_topic_right_for_today_says_when_to_come_back(db, graph):
    row = _waiting(db, graph)
    with pytest.raises(ValueError, match="L4.*later day"):
        sess.start_focus(db, TOPIC)
    _a_day_passes(db, row)
    assert {st["level"] for st in sess.start_focus(db, TOPIC).state["queue"]} == {4}


@pytest.mark.parametrize("right_before, gate", [(False, "later_day"), (True, None)])
def test_the_countdown_says_when_a_later_day_is_needed(db, graph, right_before, gate):
    if right_before:
        _attempt(db, _item(db), days_ago=1)
    _one_short(db, graph)
    step = {"type": "practice", "topic_id": TOPIC, "level": 4}
    assert sess.level_progress(db, graph, _session(db), step)["gate"] == gate


# ---------------------------------------------------------------- the replay


@pytest.mark.parametrize("since, learned", [(-A_DAY, True), (timedelta(0), False)])
def test_the_replay_asks_for_two_days_from_when_the_rule_came_in(db, graph, no_concepts, since, learned):
    noon = gates.TWO_DAYS_SINCE + timedelta(hours=12) + since
    for i in range(3):
        a = _attempt(db, _item(db))
        a.created_at = noon + timedelta(minutes=i)
    db.flush()
    replayed = rescore.replay_all(db, graph)[TOPIC, 4]
    assert (replayed["provisional_since"] is None) is learned
