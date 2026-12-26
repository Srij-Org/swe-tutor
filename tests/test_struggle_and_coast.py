"""Within a session: three misses in a first level's practice stop it for today (explained again, two easier questions),
and a first lesson whose checks all go right offers a test-out."""

from datetime import UTC, datetime, timedelta

import pytest

from swe_tutor.db.models import Attempt, Item, StudySession, Topic
from swe_tutor.engine import custom, mastery, pace, slip
from swe_tutor.engine import session as sess

TOPIC = "tool-shell"  # builds on nothing
KEY = (TOPIC, 1)


@pytest.fixture(autouse=True)
def cards(monkeypatch):
    monkeypatch.setattr(sess, "_reteach_card", lambda *_a: {"id": 1})


def _item(db, level=1):
    item = Item(topic_id=TOPIC, level=level, kind="mcq", prompt=f"q{db.query(Item).count()}", model="fake",
                data={"choices": ["right", "wrong"], "answer_index": 0, "explanation": "e", "reference_answer": "right"})
    db.add(item)
    db.flush()
    return item


def _session(db, *queue, **state):
    s = StudySession(kind="daily", state={"queue": list(queue), "current": None, "history": [], **state}, summary={})
    db.add(s)
    db.flush()
    return s


def _step(kind="practice", level=1, **kw):
    return {"type": kind, "topic_id": TOPIC, "level": level, **kw}


def _answer(db, s, step, right, **kw):
    """Put a step on screen and answer it."""
    step = {**step, "item_id": _item(db, step["level"]).id}
    s.state = {**s.state, "current": step}
    db.flush()
    return sess.submit(db, s, {"choice": 0 if right else 1}, kw.pop("confidence", 3), 1000, **kw)


def _miss(db, s, n):
    return [_answer(db, s, _step(), False) for _ in range(n)]


def _waiting(s):
    return [st["type"] for st in s.state["queue"] if (st["topic_id"], st["level"]) == KEY]


# ---------------------------------------------------------------- three misses


def test_three_misses_bring_a_card_and_two_easier_questions(db, graph, fake_llm):
    s = _session(db, *[_step()] * 3, {"type": "review", "topic_id": "math-vectors", "level": 1})
    second = _miss(db, s, 2)[-1]
    assert "pause" not in second and "reteach_card" not in _waiting(s)
    third = _miss(db, s, 1)[0]
    assert third["pause"] == {"card": True, "questions": 2}
    assert _waiting(s) == ["reteach_card", "practice", "practice"]  # no re-test beside them
    assert s.state["queue"][0]["stopped"]  # the card says two easier questions come first, not "from tomorrow"
    assert all(st["after_miss"] for st in s.state["queue"] if st["type"] == "practice")
    assert s.state["queue"][-1]["topic_id"] == "math-vectors"  # the rest of the session goes on


def test_the_card_is_written_from_what_happened(db, graph, monkeypatch):
    from swe_tutor.engine import lesson_help

    asked = []
    monkeypatch.setattr(lesson_help.llm, "structured", lambda _p, _s, prompt, *_a, **_k: asked.append(prompt))
    monkeypatch.setattr(lesson_help, "_store", lambda *_a, **_k: None)
    item = _item(db)
    miss = Attempt(item_id=item.id, item=item, context="practice", response={"choice": 1}, score=0.0, feedback={})
    db.add(miss)
    db.flush()
    lesson_help.reteach(db, graph, {}, miss)
    assert "twice running" not in asked[0] and "several questions" in asked[0]


def test_then_nothing_more_on_it_however_they_go(db, graph, fake_llm):
    s = _session(db)
    _miss(db, s, 3)
    s.state = {**s.state, "queue": [_step(after_miss=True)]}
    assert "pause" not in _answer(db, s, _step(), False)
    s.state = {**s.state, "queue": []}
    last = _answer(db, s, _step(), False)
    assert last["pause"] == {"done": True}
    assert _waiting(s) == []


def test_it_waits_until_tomorrow_and_comes_back(db, graph, fake_llm):
    s = _session(db)
    _miss(db, s, 3)
    resting, _ = pace.levels(db, {})
    assert resting[KEY].reason == "today"
    assert not any(st.get("topic_id") == TOPIC for st in sess.plan_daily(db, graph, minutes=15, teach=True))
    for a in db.query(Attempt):
        a.created_at = datetime.now(UTC) - timedelta(days=1)
    db.flush()
    assert KEY not in pace.levels(db, {})[0]


def test_a_custom_session_leaves_it_too(db, graph, fake_llm):
    s = custom.start(db, [TOPIC, "math-vectors"], [], 75)
    _miss(db, s, 3)
    s.state = {**s.state, "queue": [], "current": None}
    assert sess.current(db, s)["topic"]["id"] == "math-vectors"


def test_with_no_card_left_it_just_stops(db, graph, fake_llm):
    s = _session(db, history=[{"type": "reteach_card", "topic_id": "x", "level": 1, "of": 0}] * sess.MAX_CARDS)
    assert _miss(db, s, 3)[-1]["pause"] == {"card": False, "questions": 0}
    assert _waiting(s) == []


def test_a_silly_mistake_takes_the_stop_back(db, graph, fake_llm):
    s = _session(db, *[_step()] * 3)
    third = _miss(db, s, 3)[-1]
    slip.undo(db, third["attempt_id"])
    assert "reteach_card" not in _waiting(s) and "practice" in _waiting(s)
    assert KEY not in pace.levels(db, {})[0]


def test_deeper_levels_and_catch_ups_go_on_as_before(db, graph, fake_llm):
    s = _session(db)
    for step in (_step(level=2), _step(catchup=7)):
        results = [_answer(db, s, step, False) for _ in range(3)]
        assert not any("pause" in r for r in results)


# ---------------------------------------------------------------- a lesson that all goes right


def _checks(db, s, rights, **last):
    return [_answer(db, s, _step("check", part=n, spare=[]), right, **(last if n == len(rights) - 1 else {}))
            for n, right in enumerate(rights)][-1]


def test_a_lesson_all_right_offers_a_test_out_once_it_is_over(db, graph, fake_llm):
    s = _session(db, _step("check", part=2), *[_step()] * 3)
    assert _checks(db, s, [True, True])["testout_offer"] is None  # a check is still to come
    s.state = {**s.state, "queue": [_step()] * 3}
    offer = _answer(db, s, _step("check", part=2, spare=[]), True)["testout_offer"]
    assert offer == {"level": sess.testout_level(graph.topics[TOPIC], 0)}


@pytest.mark.parametrize("last", [{"hints_used": 1}, {"confidence": 1}])
def test_not_with_a_hint_or_a_guess(db, graph, fake_llm, last):
    assert _checks(db, _session(db, _step()), [True, True], **last)["testout_offer"] is None


def test_nor_after_a_miss_a_single_check_or_on_a_deeper_level(db, graph, fake_llm):
    assert _checks(db, _session(db, _step()), [False, True])["testout_offer"] is None
    assert _checks(db, _session(db, _step()), [True])["testout_offer"] is None
    s = _session(db)
    assert [_answer(db, s, _step("check", 2, part=n, spare=[]), True) for n in range(2)][-1]["testout_offer"] is None


def test_taking_it_swaps_the_block_and_a_miss_goes_back_to_practice(db, graph, fake_llm):
    other = {"type": "practice", "topic_id": "math-vectors", "level": 1}
    s = _session(db, *[_step()] * 3, other, history=[_step("lesson")])
    _checks(db, s, [True, True])
    step = sess.take_testout(db, s)
    assert step["context"] == "testout"
    assert [st["type"] for st in s.state["queue"]] == ["testout", "practice"] and s.state["queue"][1] == other
    sess.submit(db, s, {"choice": 1}, 3, 1000)
    assert [(st["type"], st["topic_id"]) for st in s.state["queue"]][1:] == [("practice", TOPIC)] * 3  # no lesson again


def test_passing_it_learns_the_topic_to_that_depth(db, graph, fake_llm):
    s = _session(db, *[_step()] * 3)
    level = _checks(db, s, [True, True])["testout_offer"]["level"]
    sess.take_testout(db, s)
    sess.submit(db, s, {"choice": 0}, 3, 1000)
    sess.advance(db, s)
    assert sess.submit(db, s, {"choice": 0}, 3, 1000)["testout"]["passed"]
    assert mastery.topic_edges(db)[TOPIC] == level


def test_it_goes_when_you_move_on(db, graph, fake_llm):
    s = _session(db, *[_step()] * 3)
    _checks(db, s, [True, True])
    sess.advance(db, s)
    with pytest.raises(ValueError):
        sess.take_testout(db, s)


def test_a_codebase_topic_keeps_its_own_pace(db, graph):
    repo = Topic(id="rp-demo-start", track_id=db.get(Topic, TOPIC).track_id, name="Demo", summary="s", target_level=3)
    db.add(repo)
    db.flush()
    item = Item(topic_id=repo.id, level=1, kind="mcq", prompt="q", model="fake", data={})
    db.add(item)
    db.flush()
    for _ in range(pace.STOP_MISSES):
        db.add(Attempt(item_id=item.id, item=item, context="practice", response={}, score=0.0, feedback={}))
    db.flush()
    assert (repo.id, 1) not in pace.levels(db, {})[0]  # its session doesn't stop it, so nothing says it's resting
