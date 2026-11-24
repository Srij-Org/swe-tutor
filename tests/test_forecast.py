"""The pace forecast, the overdue backlog and the calendar reminder."""

from datetime import UTC, datetime, timedelta

from swe_tutor.db.models import ProgressEvent
from swe_tutor.engine import forecast, scheduler, stats


def test_weeks_to_go_at_recent_pace_and_at_your_weekly_target():
    f = forecast.forecast(
        tracks={"python": 30, "ai-eng": 12},
        recent={"python": 8, "ai-eng": 0},  # net levels learned in the last four weeks
        minutes=1200,
        weekly_minutes=840,
    )
    assert f["levels_left"] == 42
    assert f["per_week"] == 2.0  # 8 levels in 4 weeks
    assert f["weeks_at_pace"] == 21  # 42 / 2
    assert f["minutes_per_level"] == 150  # 1200 minutes for 8 levels
    assert f["weeks_at_target"] == 7.5  # 42 levels x 150 minutes / 840 a week
    py, ai = f["tracks"]
    assert (py["track_id"], py["weeks"]) == ("python", 15)
    assert (ai["track_id"], ai["weeks"]) == ("ai-eng", None)  # nothing learned there lately


def test_no_recent_progress_gives_no_estimate():
    f = forecast.forecast(tracks={"python": 30}, recent={}, minutes=0, weekly_minutes=840)
    assert f["weeks_at_pace"] is None and f["weeks_at_target"] is None


def test_progress_carries_the_forecast_and_practice_accuracy(db, graph):
    now = datetime.now(UTC)
    for days in (3, 10):
        db.add(
            ProgressEvent(
                topic_id="py-loops", level=1 if days == 10 else 2, kind="learned", at=now - timedelta(days=days)
            )
        )
    db.flush()
    p = stats.progress(db, graph)
    f = p["forecast"]
    assert f["levels_left"] > 0 and f["per_week"] == 0.5
    assert "interviewing" not in {t["track_id"] for t in f["tracks"]}  # taught only in drills
    assert p["practice_accuracy"] == {"recent": None, "aim": 0.85}


def test_retention_counts_the_overdue_backlog(db):
    now = scheduler.now_utc()
    scheduler.ensure_unit(db, "py-loops", 1, now).due = now - timedelta(days=5)
    scheduler.ensure_unit(db, "tool-shell", 1, now).due = now - timedelta(hours=2)
    scheduler.ensure_unit(db, "py-functions", 1, now).due = now + timedelta(days=2)
    r = stats.retention(db)
    assert r["overdue"] == 2 and r["oldest_overdue_days"] == 5


def test_a_daily_calendar_reminder(db):
    ics = forecast.reminder_ics("19:30", "http://localhost:8765/")
    assert ics.startswith("BEGIN:VCALENDAR") and ics.rstrip().endswith("END:VCALENDAR")
    assert "RRULE:FREQ=DAILY" in ics and "DTSTART:" in ics and "T193000" in ics
    assert "BEGIN:VALARM" in ics and "URL:http://localhost:8765/" in ics
    assert "\r\n" in ics  # iCalendar lines end CRLF


def test_the_reminder_is_served_as_a_calendar_file_at_your_chosen_time(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from swe_tutor.api.app import create_app
    from swe_tutor.config import get_settings

    monkeypatch.setenv("TUTOR_FRONTEND_DIST", str(tmp_path / "no-dist"))
    monkeypatch.setenv("TUTOR_VAULT_SYNC_ON_START", "false")
    monkeypatch.setenv("TUTOR_BACKGROUND_WORKERS", "false")
    get_settings.cache_clear()
    with TestClient(create_app()) as client:
        assert client.put("/api/settings", json={"settings": {"reminder_time": "7pm"}}).status_code >= 400
        client.put("/api/settings", json={"settings": {"reminder_time": "07:45"}})
        r = client.get("/api/reminder.ics")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    assert "T074500" in r.text and "attachment" in r.headers["content-disposition"]
