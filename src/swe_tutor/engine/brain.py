"""The ember brain: every topic with how hot it is, for the brain drawn behind the Mac's pages.

Heat is recall scaled by depth. A topic glows as far as you've learned it (its edge) and as well as
the review scheduler reckons you still remember those levels, so it cools as its reviews fall due
and a review lights it again. A topic you've started without mastering a level is kindling; one
you haven't started is ash (drawn as a dark speck).
"""

from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Mastery, ProgressEvent, ReviewUnit
from swe_tutor.engine import mastery, scheduler, stats
from swe_tutor.engine.frontier import compute_frontier, missing_prereqs
from swe_tutor.engine.graph import Graph, load_graph

KINDLING = 0.12
DEPTH_FLOOR = 0.3  # a topic at L1 that you remember perfectly still glows at this much


def heat(edge: int, recall: float, started: bool) -> float:
    """0..1: (DEPTH_FLOOR + the rest by depth) x recall; below level 1, kindling once you've
    started the topic (answered on it), ash before."""
    if edge > 0:
        return round((DEPTH_FLOOR + (1 - DEPTH_FLOOR) * edge / mastery.MAX_LEVEL) * recall, 3)
    return KINDLING if started else 0.0


def started_topics(db: Session) -> set[str]:
    """Topics you've answered on directly."""
    return {m.topic_id for m in db.scalars(select(Mastery).where(Mastery.direct_attempts > 0))}


def topic_states(db: Session, g: Graph, edges: dict[str, int], started: set[str] | None = None) -> dict[str, str]:
    """done, frontier, learning, ready or locked for every topic (the Map's states)."""
    frontier = {f.topic_id for f in compute_frontier(g, edges)}
    started = started_topics(db) if started is None else started
    out = {}
    for t in g.topics.values():
        e = edges.get(t.id, 0)
        out[t.id] = ("done" if e >= t.target_level else "frontier" if t.id in frontier
                     else "learning" if t.id in started or e > 0
                     else "locked" if missing_prereqs(g, edges, t.id) else "ready")
    return out


def brain(db: Session, now: datetime | None = None) -> dict[str, Any]:
    """Tracks with how many topics are lit, topics with their heat, and the prerequisite edges.
    A fixed handful of queries, however much history there is."""
    now = now or scheduler.now_utc()
    g = load_graph(db).shown()
    edges = mastery.topic_edges(db)
    started = started_topics(db)
    states = topic_states(db, g, edges, started)
    units: dict[str, list[ReviewUnit]] = {}
    for u in db.scalars(select(ReviewUnit)):
        units.setdefault(u.topic_id, []).append(u)

    topics = []
    for t in sorted(g.topics.values(), key=lambda t: (t.track_id, t.order_index)):
        e = edges.get(t.id, 0)
        held = [u for u in units.get(t.id, []) if u.level <= e]  # the levels it's lit by
        recall = sum(scheduler.retrievability(u, now) for u in held) / len(held) if held else 1.0
        due = min((scheduler._as_utc(u.due) for u in held), default=None)
        # Kindling goes by whether you've started it, not by its state on the Map: a started topic
        # whose prerequisites are met shows there as frontier, and it still smoulders.
        topics.append({
            "id": t.id, "name": t.name, "track_id": t.track_id, "edge": e, "target": t.target_level,
            "state": states[t.id], "heat": heat(e, recall, t.id in started), "recall": round(recall if e else 0.0, 3),
            "cooling": due is not None and due <= now, "added_on": t.added_on,
            "next_review": due.isoformat() if due else None,
        })

    tracks = []
    for tr in sorted(g.tracks.values(), key=lambda t: t.order_index):
        mine = [x for x in topics if x["track_id"] == tr.id]
        tracks.append({"id": tr.id, "name": tr.name, "order": tr.order_index, "subject_id": tr.subject_id,
                       "lit": sum(1 for x in mine if x["edge"] > 0), "total": len(mine)})
    return {
        "tracks": tracks,
        "topics": topics,
        "edges": [{"from": e.prereq_id, "to": e.topic_id, "level": e.required_level}
                  for es in g.prereqs.values() for e in es],
        "summary": {
            "lit": sum(1 for x in topics if x["edge"] > 0),
            "total": len(topics),
            "cooling": sum(1 for x in topics if x["cooling"]),
        },
    }


def history(db: Session) -> dict[str, Any]:
    """Every level learned, confirmed (or unconfirmed: scheduler.reconcile_confirmed), lost or
    forgotten (inferred, then given up), on your own calendar's days, oldest first. The Map's "since
    last week" (and the Progress replay) rebuild the brain on a past day from today's by undoing
    what came after it. Depth only: past recall isn't stored. A level forgotten with no "inferred" event
    (from before those were recorded) counts as held from the start until then. Only the subject the
    request is in: the replay starts at its first level."""
    events = db.scalars(stats.in_subject(db, select(ProgressEvent), ProgressEvent.topic_id)
                        .order_by(ProgressEvent.at, ProgressEvent.id))
    return {
        "today": datetime.now().astimezone().date().isoformat(),
        "events": [{"topic": e.topic_id, "level": e.level, "kind": e.kind,
                    "day": scheduler._as_utc(e.at).astimezone().date().isoformat()} for e in events],
    }
