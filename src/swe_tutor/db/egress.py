"""A day of the app's reads from the shared database, replayed and weighed (Supabase egress).

Supabase's free plan allows 5 GB of egress a month, counting every byte the database sends the Mac
and the phone. This replays what they do in a day (start-up, the polls while the window is in view,
the background jobs while the app is open, page visits, a study session, a phone session and the
phone's scheduled tick) against whatever database the app is on, and weighs each with the byte
counts of db/metrics.py. scripts/egress_profile.py runs it on a copy of a snapshot;
tests/test_egress_budget.py runs it on a small history and a bigger one, so that a change that
reads too much fails the tests.

Run it only against SQLite with TUTOR_COUNT_BYTES set (the profile and the test do both).
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from swe_tutor.db import metrics
from swe_tutor.db.meter import QUOTA_BYTES

# How long the Mac app runs in a day, and how long its window is in view (the page polls only then).
OPEN_HOURS = 12
VIEW_HOURS = 3

PAGES = [
    "/api/today",
    "/api/progress",
    "/api/stats",
    "/api/brain",
    "/api/brain/history",
    "/api/labs",
    "/api/progression",
    "/api/subjects",
    "/api/interviews",
    "/api/codebases",
    "/api/leetcode",
    "/api/settings",
]


@dataclass
class Reading:
    what: str
    bytes: int  # one time
    per_day: float

    @property
    def daily(self) -> float:
        return self.bytes * self.per_day


def _read() -> int:
    return sum(metrics.tally().values())


def weigh(what: str, per_day: float, fn: Callable[[], Any], warm: bool = False) -> Reading:
    """What `fn` reads, by the process-wide tally (so requests' background tasks count too)."""
    if warm:
        fn()  # the first run settles state (watermarks, caches); the steady state is the second
    before = _read()
    fn()
    return Reading(what, _read() - before, per_day)


def study_session(client, answers: int) -> tuple[int, int]:
    """A daily session: multiple choice answered (marked here, no model call), the rest skipped.
    Returns (bytes, answers given)."""
    before, given = _read(), 0
    r = client.post("/api/sessions/daily", json={})
    if r.status_code >= 400:
        return 0, 0
    sid = r.json()["session_id"]
    for _ in range(answers * 5):
        r = client.get(f"/api/sessions/{sid}/current")
        step = r.json()
        if step.get("type") == "complete":
            break
        if r.status_code >= 400:  # it needs a question or lesson written (no model calls here)
            client.post(f"/api/sessions/{sid}/skip")
            continue
        client.get(f"/api/prepare/status?session_id={sid}")
        item = step.get("item") or {}
        if item.get("kind") == "mcq":
            client.post(f"/api/sessions/{sid}/answer", json={"response": {"choice": 0}, "confidence": 3})
            client.post(f"/api/sessions/{sid}/next")
            given += 1
            if given >= answers:
                break
        else:
            client.post(f"/api/sessions/{sid}/skip")
    client.post(f"/api/sessions/{sid}/end")
    return _read() - before, given


def replay_day(
    client,
    open_hours: float = OPEN_HOURS,
    view_hours: float = VIEW_HOURS,
    answers: int = 30,
    snapshot: Callable[[], Any] | None = None,
) -> list[Reading]:
    """One day of the Mac (started, studied on, left open) and the phone, biggest first. `client`
    is a started TestClient of the app; `snapshot` makes the daily backup (left out without one)."""
    from swe_tutor.api import cloud
    from swe_tutor.llm import batch
    from swe_tutor.vault import catchup_sync

    open_s, view_s = open_hours * 3600, view_hours * 3600
    rows = [
        weigh("GET /api/status (every 60 s in view)", view_s / 60, lambda: client.get("/api/status")),
        weigh("GET /api/pulse (every 5 min in view)", view_s / 300, lambda: client.get("/api/pulse")),
        weigh("GET /api/prepare/status (a poll)", 20, lambda: client.get("/api/prepare/status"), warm=True),
        *(weigh(f"GET {page} (a visit)", 2, lambda page=page: client.get(page)) for page in PAGES),
        weigh("POST /api/prepare (Today, open)", 2, lambda: client.post("/api/prepare", json={})),
        weigh("job: vault catch-up (every 10 min open)", open_s / 600, catchup_sync.run_now, warm=True),
        weigh("job: collect batches (every 10 min open)", open_s / 600, batch.collect_batches, warm=True),
        weigh("phone: cron tick, nothing changed", 144, cloud.cron_tick, warm=True),
        weigh("phone: cron daily", 1, cloud.cron_daily),
    ]
    if snapshot is not None:
        rows.append(weigh("job: snapshot (every 3 days)", 1 / 3, snapshot))
    n, given = study_session(client, answers)
    rows.append(Reading(f"a study session ({given} answers, notes, preparing)", n, 1))
    return sorted(rows, key=lambda r: r.daily, reverse=True)


def report(rows: list[Reading], startup: int, header: str = "") -> str:
    total = sum(r.daily for r in rows) + startup
    lines = [header, f"{'what':<56} {'once':>10} {'×/day':>7} {'a day':>9}"] if header else []
    lines += [f"{r.what:<56} {r.bytes / 1e3:>8.1f}kB {r.per_day:>7.0f} {r.daily / 1e6:>7.1f}MB" for r in rows]
    lines += [
        f"{'Mac start-up':<56} {startup / 1e3:>8.1f}kB {1:>7} {startup / 1e6:>7.1f}MB",
        "",
        f"{'a day':<56} {total / 1e6:>26.1f}MB",
        f"{'a month (30 days)':<56} {total * 30 / 1e9:>26.2f}GB of {QUOTA_BYTES / 1e9:g} GB",
    ]
    return "\n".join(lines)
