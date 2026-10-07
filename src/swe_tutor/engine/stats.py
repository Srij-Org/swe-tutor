"""Aggregates for the Today and Stats pages."""

import itertools
from collections import defaultdict
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, LLMCall, ReviewUnit, StudySession
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine.graph import Graph


def _local_day(dt: datetime) -> date:
    return scheduler._as_utc(dt).astimezone().date()


def streak(db: Session) -> int:
    days = {_local_day(a.created_at) for a in db.scalars(select(Attempt).where(
        Attempt.created_at >= datetime.now(UTC) - timedelta(days=400)))}
    today = datetime.now().astimezone().date()
    start = today if today in days else today - timedelta(days=1)
    n = 0
    while start - timedelta(days=n) in days:
        n += 1
    return n


# A gap between two answers longer than this is a break, not study time.
BREAK_AFTER = timedelta(minutes=15)


def session_minutes(db: Session, s: StudySession, attempts: list[Attempt] | None = None) -> int:
    """Active study time in a session: the time between its start, answers and end, with each
    gap capped at BREAK_AFTER (a session left open overnight counts its study, not the night)."""
    if attempts is None:
        attempts = list(db.scalars(select(Attempt).where(Attempt.session_id == s.id)))
    times = [scheduler._as_utc(s.started_at)] + [scheduler._as_utc(a.created_at) for a in attempts]
    if s.ended_at is not None:
        times.append(scheduler._as_utc(s.ended_at))
    times.sort()
    active = sum((min(b - a, BREAK_AFTER) for a, b in itertools.pairwise(times)), timedelta())
    return round(active.total_seconds() / 60)


def minutes_on(db: Session, day: date) -> int:
    """Active study time on a local day, across the sessions started that day."""
    since = datetime.now(UTC) - timedelta(days=2)
    return sum(session_minutes(db, s) for s in db.scalars(select(StudySession).where(StudySession.started_at >= since))
               if _local_day(s.started_at) == day)


def calibration(db: Session) -> list[dict]:
    """Accuracy at each confidence level: well calibrated means confidence tracks accuracy."""
    buckets: dict[int, list[float]] = defaultdict(list)
    for a in db.scalars(select(Attempt).where(Attempt.confidence.is_not(None), Attempt.dont_know.is_(False),
                                              Attempt.context != "pretest")):  # before learning it
        buckets[a.confidence].append(a.score)
    labels = {1: "Guessing", 2: "Unsure", 3: "Fairly sure", 4: "Certain"}
    expected = {1: 0.25, 2: 0.5, 3: 0.75, 4: 0.95}
    return [{"confidence": c, "label": labels[c], "count": len(buckets[c]),
             "accuracy": round(sum(buckets[c]) / len(buckets[c]), 3) if buckets[c] else None,
             "expected": expected[c]} for c in range(1, 5)]


def activity(db: Session, days: int = 30) -> list[dict]:
    since = datetime.now(UTC) - timedelta(days=days)
    by_day: dict[date, dict] = defaultdict(lambda: {"questions": 0, "correct": 0, "reviews": 0})
    for a in db.scalars(select(Attempt).where(Attempt.created_at >= since)):
        d = by_day[_local_day(a.created_at)]
        d["questions"] += 1
        d["correct"] += a.score >= mastery.CORRECT_SCORE
        d["reviews"] += a.context == "review"
    today = datetime.now().astimezone().date()
    return [{"day": (today - timedelta(days=i)).isoformat(), **by_day[today - timedelta(days=i)]}
            for i in range(days - 1, -1, -1)]


def retention(db: Session) -> dict:
    since = datetime.now(UTC) - timedelta(days=30)
    reviews = list(db.scalars(select(Attempt).where(Attempt.context == "review", Attempt.created_at >= since)))
    units = list(db.scalars(select(ReviewUnit)))
    return {
        "reviews_30d": len(reviews),
        "review_success": round(sum(a.score >= mastery.FORGOTTEN_BELOW for a in reviews) / len(reviews), 3) if reviews else None,
        "units": len(units),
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
        out.append({"track_id": track.id, "name": track.name, "done": done, "total": len(tids),
                    "depth_fraction": round(levels / target, 3) if target else 0})
    return out


def weak_spots(db: Session, graph: Graph, limit: int = 8) -> list[dict]:
    """Topics with the most recent errors, especially confident ones."""
    since = datetime.now(UTC) - timedelta(days=30)
    score: dict[str, float] = defaultdict(float)
    for a in db.scalars(select(Attempt).join(Item).where(Attempt.created_at >= since, Attempt.score < mastery.CORRECT_SCORE,
                                                         Attempt.context != "pretest")):
        score[a.item.topic_id] += 2.0 if (a.confidence or 0) >= 3 else 1.0
    ranked = sorted(score.items(), key=lambda kv: -kv[1])[:limit]
    return [{"topic_id": t, "name": graph.topics[t].name, "weight": w} for t, w in ranked]


def spend(db: Session, days: int = 30) -> dict:
    since = datetime.now(UTC) - timedelta(days=days)
    by_day: dict[date, float] = defaultdict(float)
    by_purpose: dict[str, float] = defaultdict(float)
    month_start = datetime.now(UTC).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    for c in db.scalars(select(LLMCall).where(LLMCall.created_at >= min(since, month_start))):
        if scheduler._as_utc(c.created_at) >= since:
            by_day[_local_day(c.created_at)] += c.cost_usd
        if scheduler._as_utc(c.created_at) >= month_start:
            by_purpose[c.purpose] += c.cost_usd
    today = datetime.now().astimezone().date()
    return {
        "by_day": [{"day": (today - timedelta(days=i)).isoformat(), "usd": round(by_day[today - timedelta(days=i)], 4)}
                   for i in range(days - 1, -1, -1)],
        "by_purpose": {k: round(v, 4) for k, v in sorted(by_purpose.items(), key=lambda kv: -kv[1])},
        "month_total": round(sum(by_purpose.values()), 4),
    }


def studied_lessons(db: Session) -> set[tuple[str, int]]:
    """(topic, level) of lessons you've opened in a session. A lesson isn't shown again once
    studied, and lessons written ahead of time get no vault note until then."""
    seen = set()
    for s in db.scalars(select(StudySession)):
        for step in [*s.state.get("history", []), s.state.get("current") or {}]:
            if step.get("type") == "lesson":
                seen.add((step["topic_id"], step["level"]))
    return seen
