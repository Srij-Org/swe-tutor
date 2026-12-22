"""From L4, right answers on two different days (gates.two_days, award.rules): one good sitting isn't
depth. A level right on one day only is right for today, and waits for a later day as a hard level does."""

from datetime import UTC, datetime, timedelta

import pytest

from swe_tutor.db.models import Attempt, Item, Mastery, ReviewUnit, StudySession, Topic
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import award, gates, hard, mastery, pace, rescore, scheduler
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


def test_at_l5_the_two_days_are_two_questions(db, graph):
    """The same design twice is one design."""
    design = _item(db, 5, "design")
    _attempt(db, design, days_ago=2)
    row = _one_short(db, graph, 5)
    _live(db, graph, design)
    assert mastery.confirming_today(row)
    _a_day_passes(db, row)
    _live(db, graph, design)
    assert not mastery.is_mastered(row) and not mastery.confirming_today(row)  # another one today would do it
    _live(db, graph, _item(db, 5, "design"))
    assert mastery.is_mastered(row)


# ---------------------------------------------------------------- what it doesn't apply to


def test_a_level_a_diagnostic_places_doesnt_wait(db, graph):
    row = _one_short(db, graph)
    award.record(db, graph, TOPIC, 4, mastery.attempt_evidence(1.0, context="diagnostic"), placing=True)
    assert mastery.is_mastered(row)


def test_drills_follow_their_own_rules(db, graph):
    for _ in range(3):
        award.record(db, graph, "iv-design-requirements", 4, mastery.attempt_evidence(1.0, kind="short"))
    assert mastery.is_mastered(db.get(Mastery, ("iv-design-requirements", 4)))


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
