"""The pace forecast, the overdue backlog and the calendar reminder."""

from datetime import UTC, date, datetime, timedelta

from swe_tutor.db.models import Attempt, Item, ProgressEvent, StudySession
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


def test_the_track_shown_first_is_the_one_you_learned_most_in_lately():
    f = forecast.forecast(
        tracks={"python": 30, "ai-eng": 12, "systems": 5},
        recent={"python": 2, "ai-eng": 5},
        minutes=700,
        weekly_minutes=420,
        minutes_today=35,
    )
    assert f["default_track"] == "ai-eng"
    assert f["minutes_today"] == 35 and f["weekly_minutes"] == 420
    assert {t["track_id"]: t["recent"] for t in f["tracks"]} == {"python": 2, "ai-eng": 5, "systems": 0}


def test_with_nothing_learned_lately_the_soonest_track_comes_first():
    f = forecast.forecast(tracks={"python": 30, "systems": 5}, recent={}, minutes=0, weekly_minutes=420)
    assert f["default_track"] == "python"  # every row unknown: the first one listed
    assert f["minutes_today"] == 0
    assert forecast.forecast(tracks={}, recent={}, minutes=0, weekly_minutes=420)["default_track"] is None


def test_the_longest_run_of_study_days():
    d = date(2026, 11, 1)
    days = {d, d + timedelta(days=1), d + timedelta(days=2), d + timedelta(days=5), d + timedelta(days=6)}
    assert stats.longest_run(days) == 3
    assert stats.longest_run(set()) == 0


def _first_tries(db, at: datetime, scores: list[float]):
    for s in scores:
        item = Item(topic_id="py-loops", level=1, kind="mcq", prompt="q", model="t", data={})
        db.add(item)
        db.flush()
        db.add(Attempt(item_id=item.id, context="practice", response={}, score=s, feedback={}, created_at=at))
    db.flush()


def test_progress_carries_fun_facts(db, graph):
    now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    # Three days in a row a week ago, then today: longest run 3, current 1.
    for back in (9, 8, 7):
        _first_tries(db, now - timedelta(days=back), [1.0])
    session = StudySession(kind="daily", state={}, started_at=now, ended_at=now + timedelta(minutes=10))
    db.add(session)
    db.flush()
    _first_tries(db, now, [1.0] * 15 + [0.0] * 5)  # 23 first tries at this hour of day: enough to name it
    db.add(Attempt(item_id=db.query(Item).first().id, context="practice", response={}, score=1.0, feedback={},
                   session_id=session.id, created_at=now + timedelta(minutes=10)))
    db.flush()
    facts = stats.progress(db, graph)["facts"]
    assert facts["questions"] == 24
    assert facts["first_right"] == round(18 / 23, 3)  # first tries only: 23 questions, 18 right
    assert facts["longest_streak"] == 3 and facts["current_streak"] == 1
    assert facts["best_hour"]["hour"] == now.astimezone().hour and facts["best_hour"]["right"] == round(18 / 23, 3)
    assert facts["study_days"] == 4 and facts["total_minutes"] >= 0


def test_too_few_answers_name_no_best_hour(db, graph):
    _first_tries(db, datetime.now(UTC), [1.0] * 5)
    facts = stats.progress(db, graph)["facts"]
    assert facts["best_hour"] is None and facts["questions"] == 5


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


def test_the_forecast_leaves_out_shelved_tracks(db, graph):
    everything = stats.progress(db, graph)["forecast"]
    shelved = everything["tracks"][0]
    graph.shelved = {shelved["track_id"]}
    rest = stats.progress(db, graph)["forecast"]
    assert shelved["track_id"] not in {t["track_id"] for t in rest["tracks"]}  # frozen: nothing's taught there now
    assert rest["levels_left"] == everything["levels_left"] - shelved["levels_left"]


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
        changed = client.get("/api/reminder.ics?at=21:15")  # changed on the page a moment ago, and not saved yet
        assert client.get("/api/reminder.ics?at=9pm").status_code == 422
    assert "T211500" in changed.text
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    assert "T074500" in r.text and "attachment" in r.headers["content-disposition"]
