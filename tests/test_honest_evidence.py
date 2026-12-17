"""Evidence that shouldn't count for more than it shows: a guessable diagnostic answer, a
miss that a dispute overturned, and what each review predicted."""

from datetime import timedelta

from fastapi import BackgroundTasks
from fsrs import Rating

from swe_tutor.db.models import Attempt, Item, ReviewLog, StudySession
from swe_tutor.engine import diagnostic, scheduler
from swe_tutor.engine import session as sess
from swe_tutor.llm.grade import Outcome


def test_a_right_multiple_choice_answer_settles_only_its_own_topic(graph):
    state = diagnostic.new_state(graph, "python", {})
    inferred = diagnostic.record_result(graph, state, "py-functions", True, chain=False)
    assert {t for t, _ in inferred} == {"py-functions"}
    assert "py-loops" not in state["known"]  # still to be asked about
    # A written answer can't be guessed: it settles the topic and everything under it.
    state = diagnostic.new_state(graph, "python", {})
    inferred = diagnostic.record_result(graph, state, "py-functions", True)
    assert {"py-functions", "py-loops"} <= {t for t, _ in inferred}


def test_only_answers_that_cant_be_guessed_settle_a_chain():
    assert not diagnostic.settles_chain("mcq")
    for kind in ("two_tier", "short", "numeric", "code", "predict_output"):
        assert diagnostic.settles_chain(kind)


def test_an_inferred_level_is_reviewed_within_days(db):
    from swe_tutor.engine import mastery

    now = scheduler.now_utc()
    mastery.infer_known(db, "py-loops", 1)
    unit = scheduler.ensure_unit(db, "py-loops", 1, now)
    assert scheduler._as_utc(unit.due) <= now + timedelta(days=4)


def _review_answer(db, score):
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
        context="review",
        response={"text": "x"},
        score=score,
        confidence=3,
        feedback={},
    )
    db.add(attempt)
    db.flush()
    return s, item, attempt


def test_a_won_dispute_undoes_the_missed_review(db, graph, monkeypatch):
    from swe_tutor.api import learn

    now = scheduler.now_utc()
    unit = scheduler.ensure_unit(db, "py-loops", 1, now - timedelta(days=3))
    s, item, attempt = _review_answer(db, 0.3)
    sess.apply_learning(db, s, graph, {"type": "review", "topic_id": "py-loops", "level": 1}, item, attempt)
    assert unit.lapses == 1
    monkeypatch.setattr(
        learn.grade, "regrade_disputed", lambda item, response, reason: Outcome(0.9, "claude", {"verdict": "correct"})
    )
    learn.dispute(attempt.id, learn.Dispute(reason="I covered both points"), BackgroundTasks(), db)
    assert unit.lapses == 0
    log = (
        db.query(ReviewLog)
        .filter_by(topic_id="py-loops", level=1, implicit=False)
        .order_by(ReviewLog.id.desc())
        .first()
    )
    assert log.rating != int(Rating.Again)


def test_a_review_records_the_recall_it_predicted(db, graph):
    now = scheduler.now_utc()
    scheduler.ensure_unit(db, "py-loops", 1, now - timedelta(days=3))
    s, item, attempt = _review_answer(db, 1.0)
    sess.apply_learning(db, s, graph, {"type": "review", "topic_id": "py-loops", "level": 1}, item, attempt)
    assert 0 < attempt.feedback["predicted_recall"] <= 1
