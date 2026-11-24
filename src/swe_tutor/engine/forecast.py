"""How long until the curriculum's targets (or the depth plan's) are reached, and a daily reminder.

Pure functions over numbers stats.progress already has: levels left per track, net levels learned
in the last RECENT_WEEKS, and minutes studied then. Two answers: at your recent pace, and at your
weekly target (minutes per level from your recent study). Watching progress toward a goal helps
reach it (Harkin et al., 2016); an honest date helps choose what to go deep on.
"""

from datetime import date

RECENT_WEEKS = 4


def _weeks(left: int, per_week: float) -> float | None:
    return round(left / per_week, 1) if per_week > 0 and left > 0 else (0.0 if left <= 0 else None)


def forecast(tracks: dict[str, int], recent: dict[str, int], minutes: int, weekly_minutes: int) -> dict:
    """tracks: levels left per track; recent: net levels learned per track in the last RECENT_WEEKS;
    minutes: minutes studied in that time; weekly_minutes: your weekly target."""
    left = sum(max(0, n) for n in tracks.values())
    learned = sum(max(0, n) for n in recent.values())
    per_week = learned / RECENT_WEEKS
    minutes_per_level = round(minutes / learned) if learned and minutes else None
    at_target = round(left * minutes_per_level / weekly_minutes, 1) if minutes_per_level and weekly_minutes else None
    rows = [
        {
            "track_id": t,
            "levels_left": n,
            "per_week": round(recent.get(t, 0) / RECENT_WEEKS, 2),
            "weeks": _weeks(n, recent.get(t, 0) / RECENT_WEEKS),
        }
        for t, n in tracks.items()
        if n > 0
    ]
    return {
        "levels_left": left,
        "per_week": round(per_week, 2),
        "weeks_at_pace": _weeks(left, per_week),
        "minutes_per_level": minutes_per_level,
        "weeks_at_target": at_target,
        "tracks": sorted(rows, key=lambda r: (r["weeks"] is None, r["weeks"] or 0)),
    }


def reminder_ics(at: str, url: str, today: date | None = None) -> str:
    """A calendar file with a daily study event at `at` ("HH:MM", your local time wherever you
    are) and an alarm, linking to the app: it reminds you even with the app closed, and a
    synced calendar takes it to your phone."""
    hour, minute = (int(x) for x in at.split(":"))
    day = (today or date.today()).strftime("%Y%m%d")
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//SWE Tutor//Reminder//EN",
        "CALSCALE:GREGORIAN",
        "BEGIN:VEVENT",
        "UID:swe-tutor-daily-study@localhost",
        f"DTSTAMP:{day}T000000Z",
        f"DTSTART:{day}T{hour:02d}{minute:02d}00",
        "DURATION:PT30M",
        "RRULE:FREQ=DAILY",
        "SUMMARY:Study (SWE Tutor)",
        f"URL:{url}",
        f"DESCRIPTION:Your reviews and today's session: {url}",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "DESCRIPTION:Time to study",
        "TRIGGER:PT0M",
        "END:VALARM",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return "\r\n".join(lines) + "\r\n"
