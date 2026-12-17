"""Study time counts the time you were at the session page (the page reports it), not a tab left open.
The endpoint the page reports to is tested in test_api.py."""

from datetime import timedelta

from swe_tutor.capabilities import cloud_allows
from swe_tutor.db.models import Attempt, Item, StudySession
from swe_tutor.engine import stats
from swe_tutor.engine.scheduler import now_utc


def _session_with_answers(db, active_seconds=None):
    start = now_utc() - timedelta(hours=2)
    s = StudySession(
        kind="daily", state={}, started_at=start, ended_at=start + timedelta(hours=1), active_seconds=active_seconds
    )
    item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="Q", data={})
    db.add_all([s, item])
    db.flush()
    db.add_all(
        [
            Attempt(
                item_id=item.id,
                session_id=s.id,
                context="practice",
                response={},
                score=1.0,
                feedback={},
                created_at=start + timedelta(minutes=m),
            )
            for m in (5, 18)
        ]
    )
    db.flush()
    return s


def test_reported_active_time_is_the_study_time(db):
    # The tab sat open between answers and after the last one: only the time reported counts.
    s = _session_with_answers(db, active_seconds=7 * 60 + 20)
    assert stats.session_minutes(db, s) == 7
    assert stats.minutes_by_session(db, [s]) == {s.id: 7}


def test_sessions_from_before_keep_the_gap_rule(db):
    s = _session_with_answers(db)  # nothing reported: from before, or an app that hasn't been rebuilt
    assert stats.session_minutes(db, s) == 5 + 13 + 15


def test_the_phone_reports_its_active_time_too():
    assert cloud_allows("POST", "/api/sessions/12/active")
