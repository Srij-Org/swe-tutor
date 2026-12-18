"""After two misses running on one idea: a short card explaining it afresh instead of another re-test,
and the re-test from the next day (session._queue_retest, lesson_help.reteach)."""

from datetime import UTC, datetime, timedelta

import pytest

from swe_tutor.db.models import Attempt, Item, Lesson, LessonHelp, StudySession
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import lesson_help, prepare
from swe_tutor.engine import session as sess
from swe_tutor.llm.schemas import HelpCard

TOPIC = "db-indexes"


@pytest.fixture
def writer(monkeypatch):
    asked = []

    def structured(purpose, system, prompt, output, **kw):
        asked.append(prompt)
        return HelpCard(fits=True, title="Afresh", body_md="You treated it as a copy. It isn't.", check=None)

    monkeypatch.setattr(lesson_help.llm, "structured", structured)
    return asked


def _session(db, *queue):
    s = StudySession(kind="daily", state={"queue": list(queue), "current": None, "history": [], "requeued": [],
                                          "practice_counts": {}})
    db.add(s)
    db.flush()
    return s


def _answer(db, s, score=0.0, context="review", topic=TOPIC, data=None):
    item = Item(topic_id=topic, level=1, kind="short", prompt=f"q{db.query(Item).count()}", model="fake", data=data or {})
    db.add(item)
    db.flush()
    a = Attempt(item_id=item.id, item=item, session_id=s.id, context=context, response={"text": "a copy"}, score=score,
                confidence=3, feedback={})
    db.add(a)
    db.flush()
    return a


def _second_miss(db, s, topic=TOPIC):
    first = _answer(db, s, topic=topic, data={"skill": "Covering"})
    sess._queue_retest(s, {"type": "review", "topic_id": topic, "level": 1}, first)
    retest = next(st for st in s.state["queue"] if st["type"] == "retest" and st["topic_id"] == topic)
    s.state = {**s.state, "queue": [st for st in s.state["queue"] if st is not retest]}
    second = _answer(db, s, context="retest", topic=topic, data={"retest_of": first.id})
    sess._queue_retest(s, retest, second)
    return first, second


def test_a_second_miss_running_brings_a_card_then_a_re_test_from_tomorrow(db, graph, writer):
    s = _session(db)
    first, second = _second_miss(db, s)
    assert s.state["queue"] == [{"type": "reteach_card", "topic_id": TOPIC, "level": 1, "of": second.id}]
    step = sess.current(db, s)
    assert step["type"] == "reteach_card" and step["card"]["title"] == "Afresh"
    assert first.item.prompt in writer[0] and second.item.prompt in writer[0]  # written from both answers
    assert sess.current(db, s)["card"]["id"] == step["card"]["id"] and len(writer) == 1  # kept, not rewritten
    assert sess.advance(db, s)["type"] == "complete"
    [entry] = get_setting(db, "follow_ups")
    assert entry["attempt_id"] == second.id and entry["taught"] and "card" not in entry
    assert datetime.fromisoformat(entry["due"]) > datetime.now(UTC)
    assert sess.follow_up_steps(db, consume=False) == []


def test_the_count_starts_again_after_a_card(db, graph):
    s = _session(db)
    missed = _answer(db, s, context="retest")
    sess._queue_retest(s, {"type": "retest", "topic_id": TOPIC, "level": 1, "reason": "mistake", "taught": True}, missed)
    assert [st["type"] for st in s.state["queue"]] == ["retest"] and "second_miss" not in missed.feedback


def test_an_unsure_answers_re_test_missed_is_a_first_miss(db, graph):
    s = _session(db)
    sess._queue_retest(s, {"type": "retest", "topic_id": TOPIC, "level": 1, "reason": "unsure"}, _answer(db, s, context="retest"))
    assert [st["type"] for st in s.state["queue"]] == ["retest"]


def test_a_card_not_reached_comes_next_session_and_so_do_those_past_the_limit(db, graph):
    s = _session(db)
    topics = (TOPIC, "net-dns", "net-http")
    for t in topics:
        _second_miss(db, s, t)
    assert sum(st["type"] == "reteach_card" for st in s.state["queue"]) == sess.MAX_CARDS
    sess.end(db, s)
    entries = get_setting(db, "follow_ups")
    assert {e["topic_id"] for e in entries} == set(topics) and all(e["card"] for e in entries)
    set_setting(db, "follow_ups", [{**e, "due": (datetime.now(UTC) - timedelta(minutes=1)).isoformat()} for e in entries])
    steps = sess.follow_up_steps(db)
    assert [st["type"] for st in steps] == ["reteach_card"] * 3
    later = _session(db, *steps)  # planned with them, ended before any
    sess.end(db, later)
    assert all(e["card"] for e in get_setting(db, "follow_ups"))


def test_a_card_read_in_a_later_session_is_re_tested_the_day_after(db, graph, writer):
    old = _session(db)
    _, second = _second_miss(db, old)
    s = _session(db, {"type": "reteach_card", "topic_id": TOPIC, "level": 1, "of": second.id})
    assert sess.current(db, s)["type"] == "reteach_card"
    sess.advance(db, s)
    [entry] = get_setting(db, "follow_ups")
    assert entry["attempt_id"] == second.id and entry["taught"]


def test_a_card_is_written_ahead_and_not_counted_as_asking_for_help(db, graph, writer):
    db.add(Lesson(topic_id=TOPIC, level=1, style="worked", content={"title": "Indexes", "hook": "", "key_takeaways": [],
                  "common_mistakes": [], "parts": [{"skill": "Covering", "explanation_md": "All columns are there."}]}))
    s = _session(db)
    _, second = _second_miss(db, s)
    db.commit()
    steps = s.state["queue"]
    assert prepare.readiness(db, graph, steps, set()) == [False]
    [need] = prepare.needs(db, graph, steps, set())
    prepare._write_reteach(need.attempt_id)
    db.expire_all()
    assert prepare.readiness(db, graph, steps, set()) == [True] and prepare.needs(db, graph, steps, set()) == []
    card = db.query(LessonHelp).one()
    assert card.part == "Covering" and "All columns are there." in writer[0]
    assert lesson_help.requests_by_part(db, TOPIC, 1) == {}


def test_a_codebase_topic_shows_its_own_lesson_again(db, graph, writer):
    assert lesson_help.taught_before(db, TOPIC, 1, "Covering") is None  # no lesson: nothing to show
    db.add(Lesson(topic_id=TOPIC, level=1, style="worked", content={"title": "Indexes", "parts": [
        {"skill": "B-trees", "explanation_md": "Sorted."}, {"skill": "Covering", "explanation_md": "All columns are there."}]}))
    db.flush()
    card = lesson_help.taught_before(db, TOPIC, 1, "Covering")
    assert card["title"] == "Covering" and "All columns are there." in card["body_md"] and writer == []
