"""A silly mistake: a missed answer you misread, erased while its result is on screen. Everything it
set off is put back as it was before you answered, and the session moves on as if it was never
asked. The answer is kept, counted, and ignored everywhere else."""

import copy

import pytest
from sqlalchemy import func, select

from swe_tutor.db.models import Attempt, Mastery, ProgressEvent, ReviewLog, ReviewUnit
from swe_tutor.engine import mastery, pace, scheduler, slip
from swe_tutor.engine import session as sess
from swe_tutor.llm import grade

TOPIC = "py-conditionals"  # builds on py-running-code, py-values-types and py-expressions
PREREQS = ("py-running-code", "py-values-types", "py-expressions")


def _rows(db, topics):
    """Every mastery row and review unit of these topics, as plain values."""
    out = {}
    for t in topics:
        for lv in range(1, mastery.MAX_LEVEL + 1):
            m = db.get(Mastery, (t, lv))
            u = db.get(ReviewUnit, (t, lv))
            out[(t, lv)] = (
                None
                if m is None
                else (
                    m.alpha,
                    m.beta,
                    m.streak,
                    m.direct_attempts,
                    m.lapsed,
                    m.inferred,
                    m.provisional_since,
                    m.produced,
                ),
                None if u is None else (u.card, scheduler._as_utc(u.due), u.reps, u.lapses, u.implicit_reps),
            )
    return out


def _counts(db):
    return db.scalar(select(func.count()).select_from(ReviewLog)), db.scalar(
        select(func.count()).select_from(ProgressEvent)
    )


def _only(s, *steps):
    s.state = {**s.state, "queue": [dict(st) for st in steps], "current": None}


def _serve_and_miss(db, s, topics):
    """Serve the next step, keep what everything looked like, then answer it wrong."""
    step = sess.current(db, s)
    assert step["type"] == "item", step
    before = copy.deepcopy(s.state), _rows(db, topics), _counts(db)
    result = sess.submit(db, s, {"choice": 1}, 3, 20_000)
    assert result["score"] < mastery.CORRECT_SCORE
    return result, before


def _prereqs_known(db):
    for t in PREREQS:
        mastery.infer_known(db, t, 3)


def test_a_practice_miss_erased_puts_everything_back_and_moves_on(db, graph, fake_llm):
    _prereqs_known(db)
    for _ in range(2):  # two right in a row (light evidence, so not learned yet): one more would learn it
        mastery.record_direct(db, TOPIC, 1, mastery.Evidence(1.0, 0.5))
    assert db.get(Mastery, (TOPIC, 1)).streak == 2 and not mastery.is_mastered(db.get(Mastery, (TOPIC, 1)))
    s = sess.start_focus(db, TOPIC)
    practice = {"type": "practice", "topic_id": TOPIC, "level": 1}
    _only(s, practice, practice)
    result, (state, rows, counts) = _serve_and_miss(db, s, (TOPIC, *PREREQS))
    assert db.get(Mastery, (TOPIC, 1)).streak == 0  # the miss did count

    undone = slip.undo(db, result["attempt_id"])

    assert _rows(db, (TOPIC, *PREREQS)) == rows
    assert _counts(db) == counts
    assert s.state["queue"] == state["queue"]  # no extra practice, no re-test
    assert s.state["current"] is None  # moved on: the next step is served next
    assert s.state.get("history", []) == state.get("history", [])
    assert s.state.get("tally") == state.get("tally")
    assert "slip_undo" not in s.state
    attempt = db.get(Attempt, result["attempt_id"])
    assert attempt.discounted and attempt.slip
    assert undone == {"slips": 1}
    nxt = sess.current(db, s)
    assert nxt["type"] == "item" and nxt["context"] == "practice"


def test_a_missed_review_erased_keeps_its_schedule_and_stays_due(db, graph, fake_llm):
    mastery.infer_known(db, "py-loops", 3)
    unit = scheduler.ensure_unit(db, "py-loops", 3)
    unit.due = scheduler.now_utc()
    s = sess.start_daily(db, new_topics=0)
    _only(s, s.state["queue"][0])
    result, (_, rows, counts) = _serve_and_miss(db, s, ("py-loops",))
    assert db.get(ReviewUnit, ("py-loops", 3)).lapses == 1

    slip.undo(db, result["attempt_id"])

    assert _rows(db, ("py-loops",)) == rows
    assert _counts(db) == counts
    assert scheduler._as_utc(db.get(ReviewUnit, ("py-loops", 3)).due) <= scheduler.now_utc()  # comes back next time
    assert s.state["queue"] == []  # no second chance queued


def test_a_second_miss_erased_does_not_lose_the_level(db, graph, fake_llm):
    mastery.infer_known(db, "py-loops", 3)
    unit = scheduler.ensure_unit(db, "py-loops", 3)
    unit.due = scheduler.now_utc()
    mastery.record_direct(db, "py-loops", 3, mastery.Evidence(0.0, mastery.DIRECT_WEIGHT))  # one slip forgiven
    assert db.get(Mastery, ("py-loops", 3)).lapsed
    s = sess.start_daily(db, new_topics=0)
    _only(s, s.state["queue"][0])
    result, _ = _serve_and_miss(db, s, ("py-loops",))
    assert db.get(ReviewUnit, ("py-loops", 3)) is None  # the second miss lost it

    slip.undo(db, result["attempt_id"])

    assert mastery.is_mastered(db.get(Mastery, ("py-loops", 3)))
    assert db.get(ReviewUnit, ("py-loops", 3)) is not None
    assert not db.scalars(select(ProgressEvent).where(ProgressEvent.kind == "lost")).all()


def test_partly_right_credit_to_lower_levels_and_prerequisites_is_taken_back(db, graph, fake_llm, monkeypatch):
    _prereqs_known(db)
    mastery.infer_known(db, TOPIC, 2)
    monkeypatch.setattr(
        sess.grade, "grade", lambda *a, **k: grade.Outcome(0.7, "claude", {"verdict": "partially_correct"})
    )
    s = sess.start_focus(db, TOPIC)
    _only(s, {"type": "practice", "topic_id": TOPIC, "level": 3})
    result, (_, rows, _) = _serve_and_miss(db, s, (TOPIC, *PREREQS))
    assert _rows(db, (TOPIC, *PREREQS)) != rows  # L1, L2 and the prerequisites were credited

    slip.undo(db, result["attempt_id"])

    assert _rows(db, (TOPIC, *PREREQS)) == rows


def _missed_practice(db):
    _prereqs_known(db)
    s = sess.start_focus(db, TOPIC)
    _only(s, {"type": "practice", "topic_id": TOPIC, "level": 1}, {"type": "practice", "topic_id": TOPIC, "level": 1})
    result, _ = _serve_and_miss(db, s, (TOPIC,))
    return s, result


def test_only_a_miss_still_on_screen_can_be_erased(db, graph, fake_llm):
    s, result = _missed_practice(db)
    sess.advance(db, s)  # moved past it
    with pytest.raises(ValueError):
        slip.undo(db, result["attempt_id"])
    assert not db.get(Attempt, result["attempt_id"]).slip


def test_an_answer_is_erased_once(db, graph, fake_llm):
    s, result = _missed_practice(db)
    slip.undo(db, result["attempt_id"])
    with pytest.raises(ValueError):
        slip.undo(db, result["attempt_id"])


def test_a_right_answer_or_i_dont_know_cannot_be_erased(db, graph, fake_llm):
    _prereqs_known(db)
    s = sess.start_focus(db, TOPIC)
    _only(s, *[{"type": "practice", "topic_id": TOPIC, "level": 1}] * 3)
    sess.current(db, s)
    right = sess.submit(db, s, {"choice": 0}, 3, 20_000)
    with pytest.raises(ValueError):
        slip.undo(db, right["attempt_id"])
    sess.advance(db, s)
    sess.current(db, s)
    unsure = sess.submit(db, s, {}, None, 5_000, dont_know=True)
    with pytest.raises(ValueError):
        slip.undo(db, unsure["attempt_id"])


def test_a_diagnostic_answer_cannot_be_erased(db, graph, fake_llm):
    s = sess.start_diagnostic(db, "python")
    sess.current(db, s)
    result = sess.submit(db, s, {"choice": 1}, 3, 20_000)
    with pytest.raises(ValueError):
        slip.undo(db, result["attempt_id"])


def test_an_erased_miss_is_ignored_afterwards(db, graph, fake_llm):
    _prereqs_known(db)
    s = sess.start_focus(db, TOPIC)
    _only(s, {"type": "practice", "topic_id": TOPIC, "level": 3})
    result, _ = _serve_and_miss(db, s, (TOPIC,))
    slip.undo(db, result["attempt_id"])
    sess.end(db, s)
    from swe_tutor.db.settings_store import get_setting

    assert not get_setting(db, "follow_ups")  # not re-tested next session
    assert sess.relearn_level(db, TOPIC) == 1  # not a recent miss at L3
    resting, reteach = pace.levels(db, {TOPIC: 0})
    assert (TOPIC, 3) not in resting and (TOPIC, 3) not in reteach
    assert slip.count(db, TOPIC) == 1
