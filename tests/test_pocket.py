"""Phone reviews: which reviews the phone takes, which questions fit a phone, and that a review
done on the phone counts exactly like one done on the Mac."""

from datetime import timedelta

import pytest

from swe_tutor.db.models import Attempt, Item, Mastery, ReviewLog, ReviewUnit, StudySession
from swe_tutor.engine import mastery, prepare, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import generate


def _due(db, topic, level, hours_ago=1):
    mastery.infer_known(db, topic, level)
    unit = scheduler.ensure_unit(db, topic, level)
    unit.due = scheduler.now_utc() - timedelta(hours=hours_ago)
    db.flush()
    return unit


def _phone_item(db, topic, level, prompt="Why use a list rather than a tuple here?", **data):
    item = Item(topic_id=topic, level=level, kind="mcq", prompt=prompt, model="t",
                data={"choices": ["It can change", "It's faster"], "answer_index": 0, "explanation": "e", **data})
    db.add(item)
    db.flush()
    return item


def test_the_phone_takes_shallow_levels_of_hands_on_tracks_and_deeper_ones_elsewhere(db, graph):
    for topic, level in [("py-loops", 2), ("py-running-code", 3), ("net-internet-basics", 3), ("math-vectors", 1)]:
        _due(db, topic, level)
    steps = sess.plan_pocket(db, graph, minutes=15)
    planned = {(st["topic_id"], st["level"]) for st in steps}
    assert ("py-running-code", 3) not in planned  # applying code: on the Mac
    assert {("py-loops", 2), ("net-internet-basics", 3), ("math-vectors", 1)} <= planned
    assert all(st["type"] == "review" and st["phone"] for st in steps)
    maths = next(st for st in steps if st["topic_id"] == "math-vectors")
    assert "short" not in maths["kinds"] and "mcq" in maths["kinds"]  # maths is never prose
    _, mac = sess.pocket_units(db, graph)
    assert [(u.topic_id, u.level) for u in mac] == [("py-running-code", 3)]


def test_a_phone_session_is_sized_to_the_minutes_and_fills_up_with_early_reviews(db, graph):
    for topic in ["py-loops", "py-conditionals", "py-expressions", "net-internet-basics", "tool-shell", "fe-html-css",
                  "agt-how-llms-behave", "math-vectors"]:
        _due(db, topic, 1)
    assert len(sess.plan_pocket(db, graph, minutes=5)) == round(5 / sess.PHONE_REVIEW_MINUTES)
    for u in db.query(ReviewUnit):
        u.due = scheduler.now_utc() + timedelta(hours=20)  # nothing due, all due tomorrow
    db.flush()
    early = sess.plan_pocket(db, graph, minutes=10)
    assert early and all(st.get("early") for st in early)
    for u in db.query(ReviewUnit):
        u.due = scheduler.now_utc() + timedelta(days=9)
    db.flush()
    assert sess.plan_pocket(db, graph, minutes=10) == []  # all caught up


def test_only_questions_that_fit_a_phone_are_served_there(db):
    fits = _phone_item(db, "py-loops", 1)
    code = _phone_item(db, "py-loops", 1, prompt="What does this print?\n```python\nfor i in range(3): print(i)\n```")
    long_short = Item(topic_id="py-loops", level=1, kind="short", prompt="Explain loops.", model="t",
                      data={"rubric": ["a", "b", "c"], "reference_answer": "r"})
    brief_short = Item(topic_id="py-loops", level=1, kind="short", prompt="Why does a while loop need a condition?",
                       model="t", data={"rubric": ["it stops the loop", "Optionally: an example"],
                                        "reference_answer": "So it ends."})
    maths = _phone_item(db, "math-vectors", 1, prompt="What does a vector's length measure?")
    maths_tagged = _phone_item(db, "math-vectors", 1, prompt="What does a dot product of 0 mean?", format="phone")
    db.add_all([long_short, brief_short])
    db.flush()
    unseen = generate.unseen_items(db, "py-loops", 1, ["mcq", "short"], phone=True, track_id="python")
    assert set(unseen) == {fits, brief_short}
    assert generate.unseen_items(db, "math-vectors", 1, ["mcq"], phone=True, track_id="maths") == [maths_tagged]
    assert code in generate.unseen_items(db, "py-loops", 1, ["mcq"])  # the Mac still uses it
    assert maths in generate.unseen_items(db, "math-vectors", 1, ["mcq"])


def test_phone_stock_is_counted_and_written_separately(db, graph, fake_llm):
    step = sess.phone_step(graph, "py-loops", 1)
    mac_step = {"type": "review", "topic_id": "py-loops", "level": 1}
    assert prepare.step_key(graph, step) != prepare.step_key(graph, mac_step)
    _phone_item(db, "py-loops", 1, prompt="What does `for` repeat over?\n```python\nfor x in y: pass\n```")
    [need] = prepare.needs(db, graph, [step], set())
    assert need.phone  # the code question doesn't count as phone stock
    assert not prepare.needs(db, graph, [mac_step], set()) or prepare.needs(db, graph, [mac_step], set())[0].want > 1


def test_writing_phone_questions_asks_for_phone_rules_and_tags_them(db, graph, monkeypatch):
    from swe_tutor.llm.schemas import ItemBatch

    seen = {}
    good = {"kind": "mcq", "difficulty": 1, "prompt": "Why would you pick a set over a list?",
            "choices": ["Fast membership checks", "Keeps items in order"], "answer_index": 0, "expected_output": "",
            "parsons_lines": [], "starter_code": "", "tests": "", "reference_answer": "", "rubric": [],
            "explanation": "Sets hash their items.", "concepts": []}
    code = {**good, "prompt": "What prints?\n```python\nprint({1, 1})\n```"}

    def fake_structured(purpose, system, prompt, schema, **kw):
        seen["prompt"] = prompt
        return ItemBatch.model_validate({"items": [good, code]})

    monkeypatch.setattr(generate.llm, "structured", fake_structured)
    monkeypatch.setattr(generate.llm, "_config", lambda purpose: ("claude-sonnet-5-5", None))
    monkeypatch.setattr(generate, "CHECK_KEYS", False)
    rows = generate.generate_items(db, graph, mastery.topic_edges(db), "py-values-types", 1, ["mcq"], n=2, phone=True)
    assert "answered on a phone" in seen["prompt"]
    assert [r.prompt for r in rows] == [good["prompt"]] and rows[0].data["format"] == "phone"


def _answer_review(db, graph, s, choice=0):
    shown = sess.current(db, s)
    assert shown["type"] == "item" and shown["step"]["type"] == "review", shown
    return sess.submit(db, s, {"choice": choice}, confidence=3, duration_ms=20_000)


@pytest.mark.parametrize("right", [True, False])
def test_a_phone_review_counts_exactly_like_one_on_the_mac(db, graph, monkeypatch, right):
    """Same answer, same scheduling and mastery, whichever device it was given on."""
    monkeypatch.setattr(scheduler._scheduler, "enable_fuzzing", False, raising=False)
    results = {}
    for kind in ("pocket", "daily"):
        for table in (Attempt, ReviewLog, ReviewUnit, Mastery, StudySession, Item):
            db.query(table).delete()
        db.flush()
        unit = _due(db, "net-internet-basics", 2, hours_ago=30)
        _phone_item(db, "net-internet-basics", 2, prompt="What does DNS turn into an IP address?")
        queue = [sess.phone_step(graph, "net-internet-basics", 2)] if kind == "pocket" else \
            [{"type": "review", "topic_id": "net-internet-basics", "level": 2}]
        s = StudySession(kind=kind, state={"queue": queue, "current": None, "history": [], "requeued": []})
        db.add(s)
        db.flush()
        _answer_review(db, graph, s, choice=0 if right else 1)
        row = db.get(Mastery, ("net-internet-basics", 2))
        results[kind] = (unit.reps, unit.lapses, round(scheduler._as_utc(unit.due).timestamp() / 60),
                         [r.rating for r in db.query(ReviewLog).order_by(ReviewLog.id)], round(row.alpha, 6),
                         round(row.beta, 6))
    assert results["pocket"] == results["daily"]


def test_a_missed_phone_review_comes_back_as_a_phone_question(db, graph):
    _due(db, "net-internet-basics", 2)
    _phone_item(db, "net-internet-basics", 2, prompt="What does DNS turn into an IP address?")
    _phone_item(db, "net-internet-basics", 2, prompt="Why is DNS cached by resolvers?")
    s = StudySession(kind="pocket", state={"queue": [sess.phone_step(graph, "net-internet-basics", 2)],
                                           "current": None, "history": [], "requeued": []})
    db.add(s)
    db.flush()
    _answer_review(db, graph, s, choice=1)
    again = s.state["queue"][0]
    assert again["phone"] and again["kinds"] == sess.phone_step(graph, "net-internet-basics", 2)["kinds"]


def test_a_level_reviewed_on_one_device_is_dropped_from_the_other(db, graph):
    _due(db, "net-internet-basics", 2)
    _phone_item(db, "net-internet-basics", 2, prompt="What does DNS turn into an IP address?")
    mac = sess.start_daily(db, new_topics=0)
    assert any(st["topic_id"] == "net-internet-basics" for st in mac.state["queue"])
    phone = sess.start_pocket(db, minutes=5)
    assert mac.ended_at is None, "starting a phone session leaves the Mac's waiting"
    _answer_review(db, graph, phone)
    sess.advance(db, phone)
    later = sess.current(db, mac)
    assert not (later.get("step", {}).get("type") == "review" and later["topic"]["id"] == "net-internet-basics")
    assert phone.ended_at is not None  # its one review done
    _due(db, "tool-shell", 1)
    waiting = sess.start_pocket(db, minutes=5)
    sess.start_daily(db, new_topics=0)
    assert waiting.ended_at is None, "starting on the Mac leaves the phone's session open"


def test_a_phone_session_never_serves_anything_but_phone_reviews(db, graph):
    _due(db, "net-internet-basics", 2)
    _phone_item(db, "net-internet-basics", 2, prompt="What does DNS turn into an IP address?")
    s = StudySession(kind="pocket", state={
        "queue": [{"type": "lesson", "topic_id": "py-loops", "level": 1},
                  {"type": "review", "topic_id": "py-loops", "level": 1},
                  sess.phone_step(graph, "net-internet-basics", 2)],
        "current": None, "history": [], "requeued": []})
    db.add(s)
    db.flush()
    shown = sess.current(db, s)
    assert shown["step"]["type"] == "review" and shown["topic"]["id"] == "net-internet-basics"
