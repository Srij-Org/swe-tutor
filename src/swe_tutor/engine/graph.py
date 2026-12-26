"""In-memory view of the knowledge graph (topics and prerequisite edges)."""

import copy
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import event, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.session import make_transient_to_detached

from swe_tutor.curriculum.subjects import SWE_ID
from swe_tutor.db.models import Prerequisite, Setting, Subject, Topic, Track
from swe_tutor.db.settings_store import DEFAULTS


@dataclass(frozen=True)
class Edge:
    prereq_id: str
    topic_id: str
    required_level: int
    weight: float


@dataclass
class Graph:
    topics: dict[str, Topic]
    tracks: dict[str, Track]
    # topic -> edges to its prerequisites / to topics that depend on it
    prereqs: dict[str, list[Edge]] = field(default_factory=dict)
    dependents: dict[str, list[Edge]] = field(default_factory=dict)
    # Tracks you've shelved (the `shelved_tracks` setting): frozen, no lessons and no reviews, until
    # taken off the shelf. Topics you've parked (`parked_topics`): off the frontier and out of the
    # open-topic limit, their reviews still coming. `park_log`: which of those a session parked for you, and
    # ones you've picked up again since (engine/pace.py quiet).
    shelved: set[str] = field(default_factory=set)
    parked: set[str] = field(default_factory=set)
    park_log: dict[str, dict] = field(default_factory=dict)
    # Tracks of subjects you aren't studying (the `active_subjects` setting): left alone like shelved
    # ones, but not listed as shelved.
    idle: set[str] = field(default_factory=set)
    # How much of your time each subject gets when you study several (the `subject_weights`
    # setting): a multiplier on its topics' priority on the frontier. 1 when not set.
    subject_weights: dict[str, float] = field(default_factory=dict)
    # The subject this graph is scoped to (scope.py: the subject a request is in): every other
    # subject's tracks are idle. None: every subject you're studying.
    subject: str | None = None
    # Each subject's starting tracks (subject.yaml `starts`), which a beginner in it is taught first
    # (engine/frontier.py).
    starts: set[str] = field(default_factory=set)

    def studying(self) -> str | None:
        """The one subject this graph is about: its scope, or the only subject you're studying.
        None when it spans several (a session started with no scope)."""
        if self.subject:
            return self.subject
        ids = {t.subject_id or SWE_ID for k, t in self.tracks.items() if k not in self.idle}
        return next(iter(ids)) if len(ids) == 1 else None

    def in_scope(self, topic_id: str) -> bool:
        """A topic in the curriculum and in a subject you're in (shelved or not): what pages list."""
        topic = self.topics.get(topic_id)
        return topic is not None and topic.track_id not in self.idle

    def scope_topics(self) -> list[str] | None:
        """The topics `in_scope`, for a query's filter; None when every topic is (nothing to filter)."""
        return [t for t in self.topics if self.in_scope(t)] if self.idle else None

    def weight_of(self, topic_id: str) -> float:
        topic = self.topics.get(topic_id)
        track = self.tracks.get(topic.track_id) if topic is not None else None
        return float(self.subject_weights.get((track.subject_id if track is not None else None) or SWE_ID, 1.0))

    def active(self, topic_id: str) -> bool:
        """A topic sessions may teach or review: in the curriculum, not on a shelved track, and in a
        subject you're studying."""
        topic = self.topics.get(topic_id)
        return topic is not None and topic.track_id not in self.shelved and topic.track_id not in self.idle

    def shown(self) -> "Graph":
        """The graph without the subjects you aren't studying: what the Map, Progress, the dashboard
        and the vault list. Idle tracks stay in the full graph, so old answers and reviews on them
        still resolve and switching a subject back on loses nothing."""
        if not self.idle:
            return self
        topics = {k: t for k, t in self.topics.items() if t.track_id not in self.idle}

        def keep(edges: list[Edge]) -> list[Edge]:
            return [e for e in edges if e.topic_id in topics and e.prereq_id in topics]

        return Graph(topics=topics, tracks={k: t for k, t in self.tracks.items() if k not in self.idle},
                     prereqs={k: keep(v) for k, v in self.prereqs.items() if k in topics},
                     dependents={k: keep(v) for k, v in self.dependents.items() if k in topics},
                     shelved=self.shelved, parked=self.parked, park_log=self.park_log, idle=self.idle,
                     subject_weights=self.subject_weights, subject=self.subject, starts=self.starts)

    def ancestors(self, topic_id: str) -> set[str]:
        """All transitive prerequisites (excluding the topic itself)."""
        seen: set[str] = set()
        stack = [e.prereq_id for e in self.prereqs.get(topic_id, [])]
        while stack:
            t = stack.pop()
            if t not in seen:
                seen.add(t)
                stack.extend(e.prereq_id for e in self.prereqs.get(t, []))
        return seen

    def descendants(self, topic_id: str) -> set[str]:
        """All topics that transitively depend on this one (excluding itself)."""
        seen: set[str] = set()
        stack = [e.topic_id for e in self.dependents.get(topic_id, [])]
        while stack:
            t = stack.pop()
            if t not in seen:
                seen.add(t)
                stack.extend(e.topic_id for e in self.dependents.get(t, []))
        return seen

    def track_topics(self, track_id: str) -> list[str]:
        return sorted(
            (t.id for t in self.topics.values() if t.track_id == track_id),
            key=lambda tid: self.topics[tid].order_index,
        )


def curriculum_graph(db: Session) -> Graph:
    """Every topic and what it builds on, with none of your choices (what's idle, shelved or parked)."""
    topics, tracks, prerequisites, starts = _curriculum(db)
    graph = Graph(topics=topics, tracks=tracks, starts=set(starts))
    for p in prerequisites:
        edge = Edge(p["prereq_id"], p["topic_id"], p["required_level"], p["weight"])
        graph.prereqs.setdefault(edge.topic_id, []).append(edge)
        graph.dependents.setdefault(edge.prereq_id, []).append(edge)
    return graph


def load_graph(db: Session, subject: str | None = None) -> Graph:
    """The knowledge graph, scoped to `subject` (default: the subject the request is in, scope.py)
    when that's one you're studying: the other subjects' tracks are idle, as if switched off."""
    from swe_tutor import scope

    graph = curriculum_graph(db)
    keys = ("shelved_tracks", "parked_topics", "park_log", "active_subjects", "subject_weights")
    chosen = {s.key: s.value for s in db.scalars(select(Setting).where(Setting.key.in_(keys)))}
    studying = set(chosen.get("active_subjects", DEFAULTS["active_subjects"]) or [])
    scope.check(studying)  # just read, so `scope.current` needn't
    subject = subject or scope.requested()
    if subject in studying:
        studying = {subject}
    else:
        subject = None
    graph.shelved = set(chosen.get("shelved_tracks") or [])
    graph.parked = set(chosen.get("parked_topics") or [])
    graph.park_log = dict(chosen.get("park_log") or {})
    graph.idle = {t.id for t in graph.tracks.values() if (t.subject_id or SWE_ID) not in studying}
    graph.subject_weights = dict(chosen.get("subject_weights") or {})
    graph.subject = subject
    return graph


# ---------------------------------------------------------------- the curriculum's rows, kept

# Every request and job loads the graph, and its topics, tracks and prerequisites are about a
# third of a megabyte from the shared database (Supabase meters it): a study session read them
# hundreds of times. They change only when the curriculum syncs (loader.sync_to_db) or a topic is
# added, always through the ORM, so they're kept here as plain values (never another session's
# objects) and put into each session as objects without a query. Any flush that touches them
# forgets them; so does CURRICULUM_FRESH_S passing (for a change made by another machine).
CURRICULUM_FRESH_S = 600
_KEPT = (Topic, Track, Prerequisite, Subject)
_lock = threading.Lock()
_kept: dict[str, Any] = {}
_generation = 0


def forget_curriculum() -> None:
    """Read the curriculum's rows from the database next time (a new engine, a sync, a test)."""
    global _generation
    with _lock:
        _generation += 1
        _kept.clear()


def _columns(obj: Any) -> dict[str, Any]:
    return {c.key: getattr(obj, c.key) for c in type(obj).__mapper__.column_attrs}


def _rebuilt(db: Session, model: type, rows: list[dict[str, Any]]) -> list[Any]:
    out = []
    for cols in rows:
        # Its JSON values are its own copies: an edit never reaches the kept values.
        obj = model(**{k: copy.deepcopy(v) if isinstance(v, (list, dict)) else v for k, v in cols.items()})
        make_transient_to_detached(obj)
        out.append(db.merge(obj, load=False))
    return out


def _curriculum(db: Session) -> tuple[dict[str, Topic], dict[str, Track], list[dict[str, Any]], list[str]]:
    """The topics and tracks (as this session's objects), the prerequisites (as values: the
    graph keeps only its edges) and every subject's starting tracks."""
    # A session with changes of its own (saved or not) reads the database: the kept rows are the
    # committed ones, and would overwrite them.
    own = db.info.get("curriculum_changed") or _touches_curriculum(db)
    with _lock:
        fresh = _kept and time.monotonic() - _kept["at"] < CURRICULUM_FRESH_S
        kept = dict(_kept) if fresh and not own else None
        generation = _generation
    if kept is not None:
        topics = {t.id: t for t in _rebuilt(db, Topic, kept["topics"])}
        tracks = {t.id: t for t in _rebuilt(db, Track, kept["tracks"])}
        return topics, tracks, kept["prerequisites"], kept["starts"]
    topics = {t.id: t for t in db.scalars(select(Topic))}
    tracks = {t.id: t for t in db.scalars(select(Track))}
    prerequisites = [dict(r._mapping) for r in db.execute(select(
        Prerequisite.prereq_id, Prerequisite.topic_id, Prerequisite.required_level, Prerequisite.weight))]
    starts = [t for tracks_ in db.scalars(select(Subject.data["starts"])) for t in tracks_ or []]
    if not db.info.get("curriculum_changed"):  # never keep what this session hasn't committed
        rows = {"at": time.monotonic(), "topics": [_columns(t) for t in topics.values()],
                "tracks": [_columns(t) for t in tracks.values()],
                "prerequisites": prerequisites, "starts": starts}
        with _lock:
            if generation == _generation:  # nothing changed while these were read
                _kept.update(rows)
    return topics, tracks, prerequisites, starts


def _touches_curriculum(session: Session) -> bool:
    return any(isinstance(o, _KEPT) for o in (*session.new, *session.dirty, *session.deleted))


@event.listens_for(Session, "before_flush")
def _on_flush(session: Session, _ctx, _instances) -> None:
    if _touches_curriculum(session):
        session.info["curriculum_changed"] = True
        forget_curriculum()


@event.listens_for(Session, "after_commit")
@event.listens_for(Session, "after_soft_rollback")
def _on_end(session: Session, *_args) -> None:
    if session.info.pop("curriculum_changed", False):
        forget_curriculum()  # committed or undone: either way, read them afresh
