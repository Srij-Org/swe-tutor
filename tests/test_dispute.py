"""Disputing a grade: Opus marks the answer again, and the answer then counts as if it had been marked
that way from the start. The answer still on screen is replayed exactly (what it set off is put back,
then it's applied at its new mark); an earlier one is corrected by its own evidence."""

from fastapi import BackgroundTasks
from sqlalchemy import select

from swe_tutor.api import learn
from swe_tutor.db.models import Attempt, Item, Mastery, ProgressEvent, ReviewUnit, StudySession
from swe_tutor.engine import mastery, scheduler, slip
from swe_tutor.engine import session as sess
from swe_tutor.llm import grade

TOPIC = "py-conditionals"
PREREQS = ("py-running-code", "py-values-types", "py-expressions")


def _outcome(score):
    return grade.Outcome(score, "claude", {"verdict": grade._verdict(score), "points": []})


def _two_right_so_far(db):
    """Two right in a row on TOPIC L1 (light evidence, so not learned yet): one more learns it."""
    for t in PREREQS:
        mastery.infer_known(db, t, 3)
    for _ in range(2):
        mastery.record_direct(db, TOPIC, 1, mastery.Evidence(1.0, 0.5))
    assert db.get(Mastery, (TOPIC, 1)).streak == 2


def _answer_on_screen(db, s, monkeypatch, score):
    """Serve the next step as a written question and answer it, marked `score`."""
    practice = {"type": "practice", "topic_id": TOPIC, "level": 1}
    s.state = {**s.state, "queue": [dict(practice), dict(practice)], "current": None}
    sess.current(db, s)
    item = db.get(Item, s.state["current"]["item_id"])
    item.kind = "short"
    item.data = {**item.data, "rubric": ["a", "b"], "reference_answer": "r"}
    monkeypatch.setattr(grade, "grade", lambda *a, **k: _outcome(score))
    result = sess.submit(db, s, {"text": "my answer"}, 3, 20_000)
    sess.keep_reply(s, result)
    return result


def _dispute(db, monkeypatch, attempt_id, score):
    monkeypatch.setattr(grade, "regrade_disputed", lambda *a, **k: _outcome(score))
    return learn.dispute(attempt_id, learn.Dispute(reason="I covered both points"), BackgroundTasks(), db)


def test_a_won_dispute_on_screen_counts_as_a_right_answer(db, graph, fake_llm, monkeypatch):
    _two_right_so_far(db)
    s = sess.start_focus(db, TOPIC)
    result = _answer_on_screen(db, s, monkeypatch, 0.3)
    assert db.get(Mastery, (TOPIC, 1)).streak == 0
    assert any(st["type"] == "retest" for st in s.state["queue"])

    out = _dispute(db, monkeypatch, result["attempt_id"], 0.9)

    row = db.get(Mastery, (TOPIC, 1))
    assert row.streak == 3 and mastery.is_mastered(row)  # the third right in a row learns it
    assert row.produced  # a right written answer
    assert db.get(ReviewUnit, (TOPIC, 1)) is not None
    assert db.scalar(select(ProgressEvent).where(ProgressEvent.topic_id == TOPIC, ProgressEvent.kind == "learned"))
    assert not any(st["type"] == "retest" for st in s.state["queue"])
    assert s.state["history"][-1]["score"] == 0.9
    assert sess.tally(s) == {"right": 1, "learned": 1}
    assert "slip_undo" not in s.state  # a right answer has nothing to erase
    assert out["score"] == 0.9 and out["previous"] == 0.3
    assert out["reply"]["score"] == 0.9 and out["reply"]["newly_mastered"]
    assert out["reply"]["feedback"]["regraded_from"] == 0.3
    assert sess.kept_reply(s)["score"] == 0.9  # coming back to the page shows the new mark


def test_a_dispute_to_partly_right_on_screen_is_progress_not_a_miss(db, graph, fake_llm, monkeypatch):
    _two_right_so_far(db)
    s = sess.start_focus(db, TOPIC)
    row = db.get(Mastery, (TOPIC, 1))
    before = (row.alpha, row.beta, row.streak)
    result = _answer_on_screen(db, s, monkeypatch, 0.3)
    assert any(st.get("after_miss") for st in s.state["queue"])

    _dispute(db, monkeypatch, result["attempt_id"], 0.7)

    assert db.get(Mastery, (TOPIC, 1)).streak == 2  # partly right doesn't reset the streak
    assert not any(st["type"] == "retest" for st in s.state["queue"])  # nor queue a re-test
    assert not any(st.get("after_miss") for st in s.state["queue"])  # nor make the next one easier
    # Still a miss you can erase, back to how things were before you answered.
    assert s.state["slip_undo"]["attempt_id"] == result["attempt_id"]
    slip.undo(db, result["attempt_id"])
    row = db.get(Mastery, (TOPIC, 1))
    assert (row.alpha, row.beta, row.streak) == before


def _past_answer(db, score, *, hints_used=0, context="review"):
    """An answer applied earlier, its result no longer on screen (no snapshot to put back)."""
    s = StudySession(
        kind="daily", state={"queue": [], "current": None, "history": [], "requeued": [], "practice_counts": {}}
    )
    db.add(s)
    item = Item(
        topic_id="py-loops",
        level=1,
        kind="short",
        prompt="Why?",
        model="t",
        data={"rubric": ["a", "b"], "reference_answer": "r", "explanation": ""},
    )
    db.add(item)
    db.flush()
    attempt = Attempt(
        item_id=item.id,
        session_id=s.id,
        context=context,
        response={"text": "x"},
        score=score,
        confidence=3,
        feedback={},
        hints_used=hints_used,
    )
    db.add(attempt)
    db.flush()
    scheduler.ensure_unit(db, "py-loops", 1, scheduler.now_utc())
    row = mastery.get_or_create(db, "py-loops", 1)
    before = (row.alpha, row.beta)
    sess.apply_learning(
        db, s, sess.load_graph(db), {"type": context, "topic_id": "py-loops", "level": 1}, item, attempt
    )
    return attempt, before


def test_an_earlier_answer_is_corrected_by_what_it_counted_for(db, graph, monkeypatch):
    # Two hints: a right answer counts for 60% of its weight, so that's all the regrade can give.
    attempt, (alpha, beta) = _past_answer(db, 0.3, hints_used=2)

    _dispute(db, monkeypatch, attempt.id, 0.9)

    ev = mastery.attempt_evidence(0.9, confidence=3, hints_used=2, context="review", kind="short")
    row = db.get(Mastery, ("py-loops", 1))
    assert abs(row.alpha - (alpha + ev.weight * ev.score)) < 1e-9
    assert abs(row.beta - (beta + ev.weight * (1 - ev.score))) < 1e-9


def test_an_earlier_miss_disputed_to_partly_right_drops_its_retest(db, graph, monkeypatch):
    from swe_tutor.db.settings_store import get_setting

    attempt, _ = _past_answer(db, 0.3, context="practice")
    sess._keep_follow_ups(db, [attempt])
    assert get_setting(db, "follow_ups")

    _dispute(db, monkeypatch, attempt.id, 0.7)

    assert not get_setting(db, "follow_ups")  # partly right isn't a miss: nothing to re-test


def test_an_earlier_written_answer_disputed_to_right_counts_as_written(db, graph, monkeypatch):
    attempt, _ = _past_answer(db, 0.3, context="practice")
    assert not db.get(Mastery, ("py-loops", 1)).produced

    _dispute(db, monkeypatch, attempt.id, 0.9)

    assert db.get(Mastery, ("py-loops", 1)).produced
