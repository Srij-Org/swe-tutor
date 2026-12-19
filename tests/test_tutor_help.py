"""Help before an answer: asking what something means is free; a hint makes a right answer count for
less, never a miss; leaning on several shows too little for what a level needs to see."""

from datetime import UTC, datetime, timedelta

import pytest

from swe_tutor.db.models import Attempt, ChatMessage, Item, Mastery, StudySession
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import mastery, rescore, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm import grade, tutor
from swe_tutor.llm.client import LLMError
from swe_tutor.llm.schemas import HelpAsked

TOPIC = "net-dns"


@pytest.mark.parametrize("hints", [0, 1, 2, 3, 4])
def test_a_hint_never_turns_a_right_answer_into_a_miss(hints):
    ev = mastery.attempt_evidence(0.838, hints_used=hints, kind="scenario", concept="git checkpoints")
    assert ev.score == 0.838
    assert ev.weight == pytest.approx(mastery.DIRECT_WEIGHT * max(0.3, 1 - 0.2 * hints))
    shown = hints < 3  # led most of the way there: it counts, but doesn't show the idea on its own
    assert (ev.practised, ev.produced, ev.applied, bool(ev.concept)) == (shown,) * 4


def test_hints_dont_soften_a_miss():
    plain = mastery.attempt_evidence(0.3, kind="short")
    hinted = mastery.attempt_evidence(0.3, hints_used=4, kind="short")
    assert (hinted.score, hinted.weight) == (plain.score, plain.weight)


def test_seeing_the_solution_still_caps_the_answer():
    assert mastery.attempt_evidence(1.0, hints_used=1, assisted=True).score <= 0.3


# ---------------------------------------------------------------- what was asked


def _asked(db, item, *messages, ago=1):
    at = datetime.now(UTC) - timedelta(minutes=ago)
    for n, text in enumerate(messages):
        db.add(ChatMessage(thread=f"item:{item.id}", role="user", content=text, created_at=at + timedelta(seconds=2 * n)))
        db.add(ChatMessage(thread=f"item:{item.id}", role="assistant", content="It means...",
                           created_at=at + timedelta(seconds=2 * n + 1)))
    db.flush()


def _question(db, **current):
    item = Item(topic_id=TOPIC, level=1, kind="short", prompt="What does it cost you?", model="t",
                data={"rubric": ["a"], "reference_answer": "r", "explanation": ""})
    db.add(item)
    db.flush()
    served = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    s = StudySession(kind="daily", summary={}, state={
        "queue": [], "history": [], "requeued": [], "practice_counts": {},
        "current": {"type": "practice", "topic_id": TOPIC, "level": 1, "item_id": item.id, "served_at": served, **current}})
    db.add(s)
    db.flush()
    return s, item


def _judge(monkeypatch, help_numbers, seen=None):
    def structured(purpose, _system, text, *_a, **_kw):
        assert purpose == "tutor_help_kind"
        if seen is not None:
            seen.append(text)
        return HelpAsked(help=help_numbers)

    monkeypatch.setattr(tutor.llm, "structured", structured)


@pytest.fixture
def right(monkeypatch):
    monkeypatch.setattr(sess.grade, "grade", lambda *_a, **_kw: grade.Outcome(0.84, "claude", {"verdict": "correct"}))


def _answer(db, s, hints=0):
    result = sess.submit(db, s, {"text": "time"}, 3, 20_000, hints_used=hints)
    return result, db.get(Attempt, result["attempt_id"])


def test_asking_what_something_means_is_free(db, graph, no_concepts, right, monkeypatch):
    s, item = _question(db)
    _asked(db, item, "What does bump the version mean?", "What is the first part asking?")
    seen = []
    _judge(monkeypatch, [], seen)
    result, attempt = _answer(db, s)
    assert result["tutor_help"] == 0 and attempt.hints_used == 0
    assert "1. What does bump the version mean?" in seen[0] and item.prompt in seen[0]
    assert db.get(Mastery, (TOPIC, 1)).produced


def test_only_messages_that_ask_for_help_count(db, graph, no_concepts, right, monkeypatch):
    s, item = _question(db)
    _asked(db, item, "What does bump mean?", "Is my answer on the right lines?")
    _judge(monkeypatch, [2, 7])  # a number it made up is ignored
    result, attempt = _answer(db, s)
    assert result["tutor_help"] == 1 and attempt.hints_used == 1


def test_notes_and_hints_still_count(db, graph, no_concepts, right, monkeypatch):
    s, item = _question(db, notes_opened=True)
    _asked(db, item, "What does bump mean?")
    _judge(monkeypatch, [])
    assert _answer(db, s)[0]["tutor_help"] == 1
    s, item = _question(db)
    assert _answer(db, s, hints=2)[0]["tutor_help"] == 2


def test_when_it_cant_be_judged_the_messages_cost_one_hint_in_all(db, graph, no_concepts, right, monkeypatch):
    def fail(*_a, **_kw):
        raise LLMError("offline")

    monkeypatch.setattr(tutor.llm, "structured", fail)
    s, item = _question(db)
    _asked(db, item, "a?", "b?", "c?")
    assert _answer(db, s)[0]["tutor_help"] == 1


def test_no_messages_no_call(db, graph, no_concepts, right, monkeypatch):
    monkeypatch.setattr(tutor.llm, "structured", lambda *_a, **_kw: pytest.fail("nothing to judge"))
    s, _ = _question(db)
    assert _answer(db, s)[0]["tutor_help"] == 0


# ---------------------------------------------------------------- past answers


def _past(db, score, hints, *messages, context="practice", kind="short", level=1):
    item = Item(topic_id=TOPIC, level=level, kind=kind, prompt="q", model="t", data={"rubric": ["a"]})
    db.add(item)
    db.flush()
    _asked(db, item, *messages)
    a = Attempt(item_id=item.id, context=context, response={"text": "x"}, score=score, feedback={}, hints_used=hints)
    db.add(a)
    db.flush()
    return a


def test_past_right_answers_that_help_pushed_below_the_line_are_counted_again(db, graph, no_concepts, monkeypatch):
    lost = _past(db, 0.838, 3, "What does bump mean?", "What is the first part asking?")  # and notes opened
    fine = _past(db, 1.0, 1, "Give me a hint")  # still counted as right: left as it is
    miss = _past(db, 0.5, 2, "What does it mean?", "And this?")
    _judge(monkeypatch, [])
    row = mastery.get_or_create(db, TOPIC, 1)
    row.alpha, row.beta = 1.67, 2.33  # as the old rule left it
    before = mastery.mean(row)
    set_setting(db, "rescore_version", 10)
    rescore.run_once(db, None)
    assert (lost.hints_used, fine.hints_used, miss.hints_used) == (1, 1, 2)
    assert row.produced and row.practised and mastery.mean(row) > before


def test_nothing_is_written_while_claude_is_asked(db, graph, no_concepts, monkeypatch):
    for _ in range(2):
        _past(db, 0.85, 2, "a?", "b?")
    db.commit()
    waiting = []
    monkeypatch.setattr(tutor, "help_asked", lambda *_a: waiting.append(bool(db.dirty or db.new)) or 0)
    rescore.count_help_again(db)
    assert waiting == [False, False]


def test_counting_again_never_loses_a_level(db, graph, no_concepts, monkeypatch):
    _past(db, 0.85, 2, "a?", "b?")
    _judge(monkeypatch, [1, 2])
    mastery.infer_known(db, TOPIC, 1)
    scheduler.ensure_unit(db, TOPIC, 1)
    set_setting(db, "rescore_version", 10)
    rescore.run_once(db, None)
    assert mastery.is_mastered(db.get(Mastery, (TOPIC, 1)))
