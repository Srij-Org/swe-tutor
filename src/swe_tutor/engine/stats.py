"""Aggregates for the Today and Stats pages."""

import itertools
import statistics
import weakref
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, load_only

from swe_tutor import scope
from swe_tutor.curriculum.loader import is_drill_track, is_repo_track
from swe_tutor.db.models import Attempt, Item, LLMCall, ReviewUnit, StudySession, Topic, Track
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import difficulty, forecast, gates, hard, mastery, scheduler
from swe_tutor.engine.graph import Graph


def _local_day(dt: datetime) -> date:
    return scheduler._as_utc(dt).astimezone().date()


def subject_topics(db: Session) -> Any:
    """The ids of the topics in the subject the request is in (scope.py), as a subquery; None with
    no subject. Each subject is its own space: its streak, time, accuracy and memory are its own."""
    sid = scope.current(db)
    if not sid:
        return None
    return select(Topic.id).join(Track, Topic.track_id == Track.id).where(Track.subject_id == sid)


def in_subject(db: Session, stmt: Any, topic: Any) -> Any:
    """`stmt` narrowed to rows whose `topic` (the column) is in the subject the request is in."""
    topics = subject_topics(db)
    return stmt if topics is None else stmt.where(topic.in_(topics))


def _answers(db: Session, stmt: Any) -> Any:
    """`stmt` (a select over Attempt) narrowed to answers in the subject the request is in."""
    topics = subject_topics(db)
    return stmt if topics is None else stmt.where(Attempt.item_id.in_(select(Item.id).where(Item.topic_id.in_(topics))))


def light_answers(db: Session, *where: Any) -> list[Any]:
    """Answers (oldest first) in the subject the request is in, as plain values: their scores, times
    and topics, without the answer, feedback or question, which are megabytes over a history and come
    from the shared database (Supabase meters it)."""
    unfamiliar = Attempt.feedback["unfamiliar"].as_boolean()
    stmt = select(Attempt.id, Attempt.item_id, Attempt.session_id, Attempt.context, Attempt.dont_know, Attempt.confidence,
                  Attempt.duration_ms, Attempt.score, Attempt.discounted, Attempt.created_at, unfamiliar,
                  Attempt.response["private"].as_string(), Item.topic_id, Item.level, Item.kind,
                  ).join(Item, Item.id == Attempt.item_id).where(*where).order_by(Attempt.id)
    out = []
    for r in db.execute(_answers(db, stmt)):
        new = bool(r[10])
        if r[11] is not None:  # a private codebase's: its feedback is on this Mac only
            a = db.get(Attempt, r[0])
            new = bool(a and (a.feedback or {}).get("unfamiliar"))
        out.append(SimpleNamespace(
            id=r[0], item_id=r[1], session_id=r[2], context=r[3], dont_know=r[4], confidence=r[5], duration_ms=r[6],
            score=r[7], discounted=r[8], created_at=r[9], feedback={"unfamiliar": True} if new else {},
            item=SimpleNamespace(topic_id=r[12], level=r[13], kind=r[14])))
    return out


# The days you studied, up to a couple of days ago, by database and subject: past days don't change,
# and every page and the menu ask for the streak, so a history's worth of answer times is read once.
_STUDY_DAYS: "weakref.WeakKeyDictionary[Engine, dict[Any, tuple[datetime, frozenset[date]]]]" = weakref.WeakKeyDictionary()
_SETTLED = timedelta(days=2)


def _study_days(db: Session) -> set[date]:
    """Local days with an answer, over the last 400 days (times only: a whole Attempt row brings its
    answer, feedback and question)."""
    def read(since: datetime, until: datetime | None = None) -> set[date]:
        stmt = select(Attempt.created_at).where(Attempt.created_at >= since)
        if until is not None:
            stmt = stmt.where(Attempt.created_at < until)
        return {_local_day(at) for at in db.scalars(_answers(db, stmt))}

    now = datetime.now(UTC)
    kept = _STUDY_DAYS.setdefault(db.get_bind(), {})
    key = (scope.current(db), datetime.now().astimezone().utcoffset())
    until, days = kept.get(key, (None, frozenset()))
    if until is None or now - until > 2 * _SETTLED:
        until = now - _SETTLED
        days = frozenset(read(now - timedelta(days=400), until))
        kept[key] = (until, days)
    return days | read(until)


def streak(db: Session) -> int:
    days = _study_days(db)
    today = datetime.now().astimezone().date()
    start = today if today in days else today - timedelta(days=1)
    n = 0
    while start - timedelta(days=n) in days:
        n += 1
    return n


# A gap between two answers longer than this is a break, not study time.
BREAK_AFTER = timedelta(minutes=15)


def session_minutes(db: Session, s: StudySession, attempts: list[Attempt] | None = None) -> int:
    """Active study time in a session: the time its page reported you were there and in use
    (`active_seconds`, so a tab left open doesn't count). Sessions without it (from before, or a
    page that doesn't report) count the time between their start, answers and end, with each gap
    capped at BREAK_AFTER (a session left open overnight counts its study, not the night)."""
    if s.active_seconds is not None:
        return round(s.active_seconds / 60)
    if attempts is None:
        attempts = list(db.scalars(select(Attempt).where(Attempt.session_id == s.id)))
    times = [scheduler._as_utc(s.started_at)] + [scheduler._as_utc(a.created_at) for a in attempts]
    if s.ended_at is not None:
        times.append(scheduler._as_utc(s.ended_at))
    times.sort()
    active = sum((min(b - a, BREAK_AFTER) for a, b in itertools.pairwise(times)), timedelta())
    return round(active.total_seconds() / 60)


def minutes_by_session(db: Session, sessions: list[StudySession]) -> dict[int, int]:
    """session_minutes for many sessions, with one query for all their answer times (not one
    per session: on the shared database each query is a round trip)."""
    times: dict[int, list] = defaultdict(list)
    if sessions:
        for session_id, at in db.execute(select(Attempt.session_id, Attempt.created_at)
                                         .where(Attempt.session_id.in_([s.id for s in sessions]))):
            times[session_id].append(at)
    return {s.id: session_minutes(db, s, [SimpleNamespace(created_at=t) for t in times[s.id]]) for s in sessions}


def _sessions_since(db: Session, since: datetime) -> list[StudySession]:
    """Sessions started since then (in the subject the request is in), with their times only (a
    session's saved state is large)."""
    stmt = select(StudySession).where(StudySession.started_at >= since)
    if sid := scope.current(db):
        stmt = stmt.where(StudySession.subject_id == sid)
    return list(db.scalars(stmt.options(load_only(StudySession.id, StudySession.started_at, StudySession.ended_at,
                                                StudySession.active_seconds))))


def minutes_on(db: Session, day: date) -> int:
    """Active study time on a local day, across the sessions started that day."""
    sessions = [s for s in _sessions_since(db, datetime.now(UTC) - timedelta(days=2)) if _local_day(s.started_at) == day]
    return sum(minutes_by_session(db, sessions).values())


def minutes_this_week(db: Session) -> int:
    """Active study time since Monday (local time)."""
    monday = _monday(datetime.now().astimezone().date())
    sessions = [s for s in _sessions_since(db, datetime.now(UTC) - timedelta(days=8))
                if _local_day(s.started_at) >= monday]
    return sum(minutes_by_session(db, sessions).values())


def calibration(db: Session) -> list[dict]:
    """Accuracy at each confidence level: well calibrated means confidence tracks accuracy. The database
    counts it, as it's about every answer you've given."""
    stmt = select(Attempt.confidence, func.count(), func.avg(Attempt.score)).where(
        Attempt.confidence.is_not(None), Attempt.dont_know.is_(False), Attempt.discounted.is_(False),
        Attempt.context != "pretest").group_by(Attempt.confidence)  # (a pretest is before learning it)
    rated = {confidence: (count, round(accuracy, 3)) for confidence, count, accuracy in db.execute(_answers(db, stmt))}
    labels = {1: "Guessing", 2: "Unsure", 3: "Fairly sure", 4: "Certain"}
    expected = {1: 0.25, 2: 0.5, 3: 0.75, 4: 0.95}
    return [{"confidence": c, "label": labels[c], "count": rated.get(c, (0, None))[0],
             "accuracy": rated.get(c, (0, None))[1], "expected": expected[c]} for c in range(1, 5)]


def activity(db: Session, days: int = 30) -> list[dict]:
    since = datetime.now(UTC) - timedelta(days=days)
    by_day: dict[date, dict] = defaultdict(lambda: {"questions": 0, "correct": 0, "reviews": 0})
    stmt = select(Attempt.created_at, Attempt.score, Attempt.context).where(Attempt.created_at >= since,
                                                                            Attempt.discounted.is_(False))
    for at, score, context in db.execute(_answers(db, stmt)):
        d = by_day[_local_day(at)]
        d["questions"] += 1
        d["correct"] += score >= mastery.CORRECT_SCORE
        d["reviews"] += context == "review"
    today = datetime.now().astimezone().date()
    return [{"day": (today - timedelta(days=i)).isoformat(), **by_day[today - timedelta(days=i)]}
            for i in range(days - 1, -1, -1)]


def retention(db: Session) -> dict:
    since = datetime.now(UTC) - timedelta(days=30)
    reviews = light_answers(db, Attempt.context == "review", Attempt.created_at >= since, Attempt.discounted.is_(False))
    topics = subject_topics(db)
    units = list(db.scalars(select(ReviewUnit) if topics is None else select(ReviewUnit).where(ReviewUnit.topic_id.in_(topics))))
    return {
        "reviews_30d": len(reviews),
        "review_success": round(sum(a.score >= mastery.FORGOTTEN_BELOW for a in reviews) / len(reviews), 3) if reviews else None,
        "units": len(units),
        # The review backlog: due now, and how long the oldest has waited.
        "overdue": len(late := [u for u in units if scheduler._as_utc(u.due) <= datetime.now(UTC)]),
        "oldest_overdue_days": max(((datetime.now(UTC) - scheduler._as_utc(u.due)).days for u in late), default=0),
        "avg_retrievability": round(sum(scheduler.retrievability(u) for u in units) / len(units), 3) if units else None,
    }


def track_progress(db: Session, graph: Graph) -> list[dict]:
    edges = mastery.topic_edges(db)
    out = []
    for track in sorted(graph.tracks.values(), key=lambda t: t.order_index):
        tids = graph.track_topics(track.id)
        done = sum(edges.get(t, 0) >= graph.topics[t].target_level for t in tids)
        levels = sum(min(edges.get(t, 0), graph.topics[t].target_level) for t in tids)
        target = sum(graph.topics[t].target_level for t in tids)
        out.append({"track_id": track.id, "name": track.name, "subject_id": track.subject_id, "done": done, "total": len(tids),
                    "depth_fraction": round(levels / target, 3) if target else 0, "levels_left": target - levels})
    return out


def weak_spots(db: Session, graph: Graph, limit: int = 8) -> list[dict]:
    """Topics with the most recent errors, especially confident ones."""
    since = datetime.now(UTC) - timedelta(days=30)
    score: dict[str, float] = defaultdict(float)
    for a in light_answers(db, Attempt.created_at >= since, Attempt.score < mastery.CORRECT_SCORE,
                           Attempt.context != "pretest", Attempt.discounted.is_(False)):
        if a.item.topic_id in graph.topics:  # not one of a subject that's off now
            score[a.item.topic_id] += 2.0 if (a.confidence or 0) >= 3 else 1.0
    ranked = sorted(score.items(), key=lambda kv: -kv[1])[:limit]
    return [{"topic_id": t, "name": graph.topics[t].name, "weight": w} for t, w in ranked]


def spend(db: Session, days: int = 30) -> dict:
    since = datetime.now(UTC) - timedelta(days=days)
    by_day: dict[date, float] = defaultdict(float)
    by_purpose: dict[str, float] = defaultdict(float)
    month_start = datetime.now(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    for at, cost, purpose in db.execute(select(LLMCall.created_at, LLMCall.cost_usd, LLMCall.purpose)
                                        .where(LLMCall.created_at >= min(since, month_start))):
        if scheduler._as_utc(at) >= since:
            by_day[_local_day(at)] += cost
        if scheduler._as_utc(at) >= month_start:
            by_purpose[purpose] += cost
    today = datetime.now().astimezone().date()
    return {
        "by_day": [{"day": (today - timedelta(days=i)).isoformat(), "usd": round(by_day[today - timedelta(days=i)], 4)}
                   for i in range(days - 1, -1, -1)],
        "by_purpose": {k: round(v, 4) for k, v in sorted(by_purpose.items(), key=lambda kv: -kv[1])},
        "month_total": round(sum(by_purpose.values()), 4),
    }


# Lessons in each finished session, by database: a finished session's steps don't change, so the
# Mac fetches its state once, not on every daily plan, note and page (each a trip to the shared one).
_LESSONS_IN: "weakref.WeakKeyDictionary[Engine, dict[tuple[int, datetime | None], frozenset]]" = (
    weakref.WeakKeyDictionary())


def _lessons_in(state: dict) -> frozenset[tuple[str, int]]:
    steps = [*state.get("history", []), state.get("current") or {}]
    return frozenset((step["topic_id"], step["level"]) for step in steps if step.get("type") == "lesson")


def studied_lessons(db: Session) -> set[tuple[str, int]]:
    """(topic, level) of lessons you've opened in a session. A lesson isn't shown again once
    studied, and lessons written ahead of time get no vault note until then. Only sessions not
    seen finished before are fetched whole (an open one each time: it may move on)."""
    known = _LESSONS_IN.setdefault(db.get_bind().engine, {})
    sessions = db.execute(select(StudySession.id, StudySession.ended_at)).all()
    fetch = [sid for sid, ended in sessions if ended is None or (sid, ended) not in known]
    if fetch:
        for sid, ended, state in db.execute(select(StudySession.id, StudySession.ended_at, StudySession.state)
                                            .where(StudySession.id.in_(fetch))):
            known[(sid, ended)] = _lessons_in(state or {})
    seen: set[tuple[str, int]] = set()
    for sid, ended in sessions:
        seen |= known.get((sid, ended), frozenset())
    return seen


# ---------------------------------------------------------------- the Progress tab
#
# Seeing small wins is the strongest day-to-day motivator (the progress principle, Amabile &
# Kramer, 2011), effort rises as a goal visibly nears (goal gradient, Kivetz et al., 2006) and
# monitoring progress helps people reach goals (Harkin et al., 2016). So: growth that only
# climbs when you learn, comparisons with your own past only, and consistency per week rather
# than a streak one missed day breaks (habits survive missed days: Lally et al., 2010).

PROGRESS_WEEKS = 12
MILESTONE_COUNTS = (10, 25, 50, 100, 200)
# Answers that measure what you know: not pretests (before learning), diagnostics or "New to me".
_SCORED_OUT = ("pretest", "diagnostic")


# Hours of the day with fewer first tries than this aren't named as your best: too few to tell.
BEST_HOUR_MIN = 20


def longest_run(days: set[date]) -> int:
    """The most days in a row in the set."""
    return max((next(n for n in itertools.count() if d + timedelta(days=n) not in days)
                for d in days if d - timedelta(days=1) not in days), default=0)


def _facts(attempts: list[Attempt], scored: list[Attempt], first: list[Attempt], minutes: dict[date, int],
           today: date) -> dict:
    """A few all-time numbers for the Progress page: time studied, questions answered, streaks and
    the hour of day your first tries go best (once an hour has BEST_HOUR_MIN of them)."""
    days = {_local_day(a.created_at) for a in attempts}
    current = 0
    start = today if today in days else today - timedelta(days=1)
    while start - timedelta(days=current) in days:
        current += 1
    by_hour: dict[int, list[Attempt]] = defaultdict(list)
    for a in first:
        by_hour[scheduler._as_utc(a.created_at).astimezone().hour].append(a)
    hours = [(h, ats) for h, ats in by_hour.items() if len(ats) >= BEST_HOUR_MIN]
    best = max(hours, key=lambda h: (_pct_right(h[1]), len(h[1])), default=None)
    return {
        "total_minutes": sum(minutes.values()),
        "study_days": len(days),
        "questions": len(scored),
        "first_right": _pct_right(first),
        "longest_streak": longest_run(days),
        "current_streak": current,
        "best_hour": {"hour": best[0], "right": _pct_right(best[1]), "answers": len(best[1])} if best else None,
    }


def _monday(d: date) -> date:
    return d - timedelta(days=d.weekday())


def _scored(attempts: list[Attempt]) -> list[Attempt]:
    return [a for a in attempts if a.context not in _SCORED_OUT and not a.discounted
            and not (a.feedback or {}).get("unfamiliar")]


def _pct_right(attempts: list[Attempt]) -> float | None:
    return round(sum(a.score >= mastery.CORRECT_SCORE for a in attempts) / len(attempts), 3) if attempts else None


def time_by_kind(attempts: list[Attempt], days: int = 30) -> list[dict]:
    """Typical minutes per answer for each question kind lately, with how often it was right,
    slowest first: a format that takes long and scores low costs more than it teaches."""
    since = datetime.now(UTC) - timedelta(days=days)
    by_kind: dict[str, list[Attempt]] = defaultdict(list)
    for a in attempts:
        if a.duration_ms and scheduler._as_utc(a.created_at) >= since and not a.dont_know:
            by_kind[a.item.kind].append(a)
    rows = [{"kind": kind, "answers": len(ats), "median_minutes": round(statistics.median(a.duration_ms for a in ats) / 60000, 1),
             "right": _pct_right(ats)} for kind, ats in by_kind.items()]
    return sorted(rows, key=lambda r: -r["median_minutes"])


# Do your levels last? How many of their first written reviews should be right, and how many reviews (of levels
# learned since gates.SINCE) it takes to judge the rules by. If it's fewer then, ask for more right answers before a
# level counts: up to December 2026, levels with five or more behind them held up 78% of the time, the rest 49%.
LASTING_AIM = 0.7
LASTING_ENOUGH = 40


def lasting(graph: Graph, events: list[Any], attempts: list[Any]) -> dict:
    """How often a level you've learned holds up at its first written review, for levels learned before and since
    the rules for learning one got stricter. Written reviews only: a right option can be picked without
    remembering. A level counts once, from when you first learned it until you first lost it."""
    held: dict[tuple[str, int], list[datetime | None]] = {}
    for e in events:
        span = held.get((e.topic_id, e.level))
        if e.kind == "learned" and span is None and not gates._own_rules(graph, e.topic_id):
            held[e.topic_id, e.level] = [scheduler._as_utc(e.at), None]
        elif e.kind in ("lost", "forgotten") and span is not None and span[1] is None:
            span[1] = scheduler._as_utc(e.at)
    first: dict[tuple[str, int], Any] = {}
    for a in attempts:
        key = (a.item.topic_id, a.item.level)
        if (key not in held or key in first or a.context != "review" or a.discounted
                or a.item.kind not in mastery.PRODUCED_KINDS):
            continue
        learned, lost = held[key]
        if learned < scheduler._as_utc(a.created_at) and (lost is None or scheduler._as_utc(a.created_at) <= lost):
            first[key] = a

    def split(level: int | None = None) -> dict:
        groups: dict[bool, list[Any]] = {False: [], True: []}
        for key, a in first.items():
            if level in (None, key[1]):
                groups[held[key][0] >= gates.SINCE].append(a)
        return {name: {"right": _pct_right(groups[new]), "count": len(groups[new])}
                for name, new in (("before", False), ("after", True))}

    return {"aim": LASTING_AIM, "enough": LASTING_ENOUGH, "since": gates.SINCE.date().isoformat(), **split(),
            "levels": [{"level": n, **split(n)} for n in range(1, mastery.MAX_LEVEL + 1)]}


def progress(db: Session, graph: Graph) -> dict:
    """The Progress page. All of it is about the subject the request is in (with none, every subject): what
    it reads either goes through `graph` or is narrowed here (`light_answers`, `in_subject`, `_sessions_since`)."""
    from swe_tutor.db.models import LearnerNote, ProgressEvent
    from swe_tutor.engine.history import Held

    today = datetime.now().astimezone().date()
    week_start = _monday(today)
    attempts = light_answers(db)
    scored = _scored(attempts)

    # Growth: the levels held at the end of each day, and those of them a spaced review has confirmed.
    events = list(db.scalars(in_subject(db, select(ProgressEvent), ProgressEvent.topic_id)
                             .order_by(ProgressEvent.at, ProgressEvent.id)))
    start = min([_local_day(e.at) for e in events] + [_local_day(a.created_at) for a in attempts[:1]] + [today])
    held = Held()
    by_day: dict[date, list[ProgressEvent]] = defaultdict(list)
    for e in events:
        by_day[_local_day(e.at)].append(e)
    growth = []
    d = start
    while d <= today:
        for e in by_day.get(d, []):
            held.apply(e)
        growth.append({"day": d.isoformat(), "learned": len(held.learned), "confirmed": len(held.confirmed)})
        d += timedelta(days=1)
    estimated = [e for e in events if e.estimated]

    # Accuracy per week, on first tries (a question's later attempts follow its feedback).
    first: dict[int, Attempt] = {}
    for a in scored:
        first.setdefault(a.item_id, a)
    weekly: dict[date, list[Attempt]] = defaultdict(list)
    for a in first.values():
        weekly[_monday(_local_day(a.created_at))].append(a)
    weeks = [week_start - timedelta(weeks=i) for i in range(PROGRESS_WEEKS - 1, -1, -1)]
    # From your first week with answers (at least 4 weeks shown), so the chart isn't mostly empty.
    first_week = next((w for w in weeks if weekly.get(w)), week_start)
    shown = [w for w in weeks if w >= min(first_week, week_start - timedelta(weeks=3))]
    accuracy = [{"week": w.isoformat(), "right": _pct_right(weekly.get(w, [])), "count": len(weekly.get(w, []))}
                for w in shown]

    # Study minutes per day, all time (for the fun facts; the calendar shows the last PROGRESS_WEEKS).
    minutes: dict[date, int] = defaultdict(int)
    sessions = _sessions_since(db, datetime(1970, 1, 1, tzinfo=UTC))
    by_session = minutes_by_session(db, sessions)
    for s in sessions:
        minutes[_local_day(s.started_at)] += by_session[s.id]
    calendar_start = weeks[0]
    daily = [{"day": (calendar_start + timedelta(days=i)).isoformat(),
              "minutes": minutes.get(calendar_start + timedelta(days=i), 0)}
             for i in range((today - calendar_start).days + 1)]

    def week_numbers(monday: date) -> dict:
        days = [monday + timedelta(days=i) for i in range(7)]
        week_attempts = [a for a in scored if monday <= _local_day(a.created_at) < monday + timedelta(days=7)]
        return {"minutes": sum(minutes.get(x, 0) for x in days), "days": sum(minutes.get(x, 0) > 0 for x in days),
                "right": _pct_right(week_attempts), "questions": len(week_attempts)}

    best_week = max(({"week": w.isoformat(), **week_numbers(w)} for w in weeks), key=lambda w: w["minutes"])

    # The pace forecast: levels left in the tracks the daily plan teaches (not interview drills, codebases
    # or shelved ones), against net levels learned and minutes studied in the last few weeks.
    tracks = track_progress(db, graph)
    since = today - timedelta(weeks=forecast.RECENT_WEEKS)
    recent: dict[str, int] = defaultdict(int)
    for e in events:
        if _local_day(e.at) > since and e.topic_id in graph.topics:
            recent[graph.topics[e.topic_id].track_id] += {"learned": 1, "lost": -1}.get(e.kind, 0)
    taught = {t["track_id"]: t["levels_left"] for t in tracks if t["track_id"] not in graph.shelved
              and not is_drill_track(t["track_id"]) and not is_repo_track(t["track_id"])}
    ahead = forecast.forecast(taught, {k: v for k, v in recent.items() if k in taught},
                              sum(m for d, m in minutes.items() if d > since),
                              get_setting(db, "weekly_target_minutes") or 0, minutes.get(today, 0))
    practice = [a for a in scored if a.context == "practice"][-difficulty.WINDOW * 2:]

    # Best and worst topics.
    units = {(u.topic_id, u.level): u for u in db.scalars(select(ReviewUnit))}
    levels: dict[str, list[mastery.Mastery]] = defaultdict(list)
    for m in db.scalars(select(mastery.Mastery)):
        if m.topic_id in graph.topics and m.direct_attempts > 0 and mastery.is_mastered(m):
            levels[m.topic_id].append(m)
    recent_since = datetime.now(UTC) - timedelta(days=30)
    recent: dict[str, list[Attempt]] = defaultdict(list)
    for a in scored:
        if scheduler._as_utc(a.created_at) >= recent_since and a.item.topic_id in graph.topics:
            recent[a.item.topic_id].append(a)
    noted = set(db.scalars(select(LearnerNote.topic_id).where(LearnerNote.archived.is_(False))))

    def topic_row(tid: str) -> dict:
        t = graph.topics[tid]
        ats = recent.get(tid, [])
        return {"topic_id": tid, "name": t.name, "track": graph.tracks[t.track_id].name,
                "learned": max((m.level for m in levels.get(tid, [])), default=0),
                "confirmed": max((m.level for m in levels.get(tid, []) if scheduler.confirmed(units.get((tid, m.level)))),
                                 default=0),
                "target": t.target_level, "right": _pct_right(ats), "answers": len(ats), "has_notes": tid in noted}

    worst_scores = {}
    for tid, ats in recent.items():
        if len(ats) >= 3:
            misses = sum(a.score < mastery.CORRECT_SCORE for a in ats)
            confident = sum(a.score < mastery.CORRECT_SCORE and (a.confidence or 0) >= 3 for a in ats)
            if misses:
                worst_scores[tid] = (misses + confident) / len(ats)
    worst = [{**topic_row(t), "misses": sum(a.score < mastery.CORRECT_SCORE for a in recent[t])}
             for t in sorted(worst_scores, key=lambda t: -worst_scores[t])[:5]]
    # Levels ramping more slowly (engine/hard.py), with why, most answered first.
    hard_levels = [{"topic_id": h.topic_id, "name": graph.topics[h.topic_id].name, "level": h.level,
                    "track": graph.tracks[graph.topics[h.topic_id].track_id].name, "reason": h.reason,
                    "answers": h.answers, "lapses": h.lapses}
                   for h in sorted(hard.levels(db).values(), key=lambda h: (-h.answers, -h.lapses, h.topic_id))
                   if h.topic_id in graph.topics]
    # A topic you're missing a lot lately isn't "going best", however deep it goes.
    struggling = {r["topic_id"] for r in worst}
    best = sorted((topic_row(t) for t in levels if t not in struggling),
                  key=lambda r: (-r["confirmed"], -r["learned"], -(r["right"] or 0)))[:5]

    # Milestones: real achievements, dated.
    milestones = []
    first_learned = next((e for e in events if e.kind == "learned"), None)
    if first_learned:
        milestones.append({"label": "First level learned", "day": _local_day(first_learned.at).isoformat()})
    first_confirmed = next((e for e in events if e.kind == "confirmed"), None)
    if first_confirmed:
        milestones.append({"label": "First level confirmed by a review", "day": _local_day(first_confirmed.at).isoformat()})
    for n in MILESTONE_COUNTS:
        reached = next((g for g in growth if g["learned"] >= n), None)
        if reached:
            milestones.append({"label": f"{n} levels learned", "day": reached["day"]})
    full_week = next((w for w in weeks if week_numbers(w)["days"] == 7), None)
    if full_week:
        milestones.append({"label": "Studied every day of a week", "day": full_week.isoformat()})
    build = next((a for a in attempts if a.context == "build" and a.score >= mastery.CORRECT_SCORE), None)
    if build:
        milestones.append({"label": "First build task working", "day": _local_day(build.created_at).isoformat()})
    noted_at = db.scalar(in_subject(db, select(func.min(LearnerNote.created_at)), LearnerNote.topic_id))
    if noted_at:
        milestones.append({"label": "First note in your own words", "day": _local_day(noted_at).isoformat()})
    milestones.sort(key=lambda m: m["day"])

    this_week, last_week = week_numbers(week_start), week_numbers(week_start - timedelta(weeks=1))

    def learned_by(day: date) -> int:
        return next((g["learned"] for g in reversed(growth) if g["day"] < day.isoformat()), 0)

    now_learned = growth[-1]["learned"] if growth else 0
    this_week["learned"] = max(0, now_learned - learned_by(week_start))
    last_week["learned"] = max(0, learned_by(week_start) - learned_by(week_start - timedelta(weeks=1)))
    last7 = [a for a in scored if (today - _local_day(a.created_at)).days < 7]
    prev7 = [a for a in scored if 7 <= (today - _local_day(a.created_at)).days < 14]
    return {
        "hero": {"learned": growth[-1]["learned"] if growth else 0, "confirmed": growth[-1]["confirmed"] if growth else 0,
                 "this_week": this_week, "last_week": last_week,
                 "right_7d": _pct_right(last7), "right_prev_7d": _pct_right(prev7), "answers_7d": len(last7)},
        "growth": growth,
        "estimated_until": max(_local_day(e.at) for e in estimated).isoformat() if estimated else None,
        "accuracy_weekly": accuracy,
        "lasting": lasting(graph, events, attempts),
        "daily_minutes": daily,
        "best_week": best_week,
        "best": best,
        "worst": worst,
        "hard": hard_levels,
        "tracks": tracks,
        "forecast": ahead,
        "facts": _facts(attempts, scored, list(first.values()), minutes, today),
        # How often first-go practice has been right lately, against the aim (engine/difficulty.py).
        "practice_accuracy": {"recent": round(_pct_right(practice), 3) if len(practice) >= difficulty.MIN_ANSWERS
                              else None, "aim": difficulty.TARGET},
        "milestones": milestones,
        "time_by_kind": time_by_kind(scored),
        "correct_score": mastery.CORRECT_SCORE,
    }
