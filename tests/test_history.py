"""The history of levels (progress_events) ends at the levels really held, however each was learned, and
confirmed levels are always among the learned ones."""

from datetime import UTC, datetime, timedelta

from fsrs import Rating
from sqlalchemy import select

from swe_tutor.db.models import Mastery, ProgressEvent
from swe_tutor.engine import history, mastery, scheduler, stats

RIGHT = mastery.Evidence(1.0, mastery.DIRECT_WEIGHT)
WRONG = mastery.Evidence(0.0, mastery.DIRECT_WEIGHT)


def _events(db):
    return [(e.topic_id, e.level, e.kind) for e in db.scalars(select(ProgressEvent).order_by(ProgressEvent.id))]


def _learned(db):
    return {(m.topic_id, m.level) for m in db.scalars(select(Mastery)) if mastery.is_mastered(m)}


def _hero(db, graph):
    db.flush()
    hero = stats.progress(db, graph)["hero"]
    return hero["learned"], hero["confirmed"]


def _row(db, topic, level, alpha=9.0, beta=1.0, **kw):
    db.add(Mastery(**{"topic_id": topic, "level": level, "alpha": alpha, "beta": beta, "direct_attempts": 3,
                      "streak": 3, "inferred": False, "lapsed": False, **kw}))
    db.flush()


def test_a_level_learned_by_credit_is_recorded(db, graph):
    """Right answers at L3 teach L1 and L2 too, and work on a topic credits its prerequisites."""
    for _ in range(4):
        mastery.record_direct(db, "py-loops", 3, RIGHT)
    _row(db, "py-functions", 1, alpha=4.6, beta=2.0)
    while not mastery.is_mastered(db.get(Mastery, ("py-functions", 1))):
        mastery.credit_prerequisite(db, "py-functions", 1, RIGHT, 1.0)
    assert sorted(_events(db)) == [("py-functions", 1, "learned"), *(("py-loops", lv, "learned") for lv in (1, 2, 3))]
    assert history.reconcile(db) == [] and _hero(db, graph) == (4, 0)


def test_what_the_diagnostic_found_is_held_until_given_up(db, graph):
    mastery.infer_known(db, "py-loops", 2)
    assert _events(db) == [("py-loops", 1, "inferred"), ("py-loops", 2, "inferred")]
    assert _hero(db, graph) == (2, 0)
    mastery.forget_inferred(db, "py-loops")
    assert _hero(db, graph) == (0, 0) and history.reconcile(db) == []


def test_losing_a_level_takes_its_confirmation_and_relearning_counts_once(db, graph):
    for _ in range(4):
        mastery.record_direct(db, "py-loops", 1, RIGHT)
    unit = scheduler.ensure_unit(db, "py-loops", 1)
    scheduler.review(db, unit, Rating.Good)
    assert _hero(db, graph) == (1, 1)
    while mastery.is_mastered(db.get(Mastery, ("py-loops", 1))):
        mastery.record_direct(db, "py-loops", 1, WRONG)
    scheduler.drop_unit(db, "py-loops", 1)
    assert _hero(db, graph) == (0, 0)
    while not mastery.is_mastered(db.get(Mastery, ("py-loops", 1))):
        mastery.record_direct(db, "py-loops", 1, RIGHT)
    scheduler.review(db, scheduler.ensure_unit(db, "py-loops", 1), Rating.Good)
    assert _hero(db, graph) == (1, 1) and history.reconcile(db) == []


def test_a_history_with_gaps_is_filled_in_from_the_review_log(db, graph):
    """What older versions left: levels learned with no event (one later confirmed), one lost and one
    confirmed without a record. Each is added once, dated by its reviews."""
    then = datetime.now(UTC) - timedelta(days=20)
    _row(db, "py-loops", 1)
    scheduler.review(db, scheduler.ensure_unit(db, "py-loops", 1, when=then), Rating.Good, then + timedelta(days=3))
    _row(db, "py-functions", 1)
    scheduler.review(db, scheduler.ensure_unit(db, "py-functions", 1, when=then), Rating.Good, then + timedelta(days=3))
    for e in db.scalars(select(ProgressEvent).where(ProgressEvent.topic_id == "py-functions")):
        db.delete(e)
    db.add(ProgressEvent(topic_id="py-functions", level=1, kind="learned", at=then))
    _row(db, "py-lists", 1, inferred=True, direct_attempts=0)  # from the diagnostic, no reviews
    _row(db, "tool-shell", 1, alpha=2.0, beta=5.0)
    db.add(ProgressEvent(topic_id="tool-shell", level=1, kind="learned", at=then))
    db.flush()

    assert sorted(history.reconcile(db)) == [
        ("py-functions", 1, "confirmed"), ("py-lists", 1, "inferred"), ("py-loops", 1, "learned"), ("tool-shell", 1, "lost")]
    added = {(e.topic_id, e.kind): e for e in db.scalars(select(ProgressEvent).where(ProgressEvent.estimated.is_(True)))}
    assert scheduler._as_utc(added["py-loops", "learned"].at) == then
    assert scheduler._as_utc(added["py-functions", "confirmed"].at) == then + timedelta(days=3)
    assert _hero(db, graph) == (len(_learned(db)), 2) == (3, 2)
    assert history.reconcile(db) == []  # nothing left to add
    assert all(g["confirmed"] <= g["learned"] for g in stats.progress(db, graph)["growth"])


def test_a_level_confirmed_then_lost_with_no_learned_event_never_passes_learned(db, graph):
    now = datetime.now(UTC)
    for days, kind in ((3, "confirmed"), (1, "lost")):
        db.add(ProgressEvent(topic_id="py-loops", level=1, kind=kind, at=now - timedelta(days=days)))
    db.flush()
    growth = stats.progress(db, graph)["growth"]
    assert [(g["learned"], g["confirmed"]) for g in growth] == [(1, 1), (1, 1), (0, 0), (0, 0)]
