"""In-memory view of the knowledge graph (topics and prerequisite edges)."""

from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.subjects import SWE_ID
from swe_tutor.db.models import Prerequisite, Setting, Topic, Track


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
    # open-topic limit, their reviews still coming.
    shelved: set[str] = field(default_factory=set)
    parked: set[str] = field(default_factory=set)
    # Tracks of subjects you aren't studying (the `active_subjects` setting): left alone like shelved
    # ones, but not listed as shelved.
    idle: set[str] = field(default_factory=set)
    # How much of your time each subject gets when you study several (the `subject_weights`
    # setting): a multiplier on its topics' priority on the frontier. 1 when not set.
    subject_weights: dict[str, float] = field(default_factory=dict)
    # The subject this graph is scoped to (scope.py: the subject a request is in): every other
    # subject's tracks are idle. None: every subject you're studying.
    subject: str | None = None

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
                     shelved=self.shelved, parked=self.parked, idle=self.idle, subject_weights=self.subject_weights,
                     subject=self.subject)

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


def load_graph(db: Session, subject: str | None = None) -> Graph:
    """The knowledge graph, scoped to `subject` (default: the subject the request is in, scope.py)
    when that's one you're studying: the other subjects' tracks are idle, as if switched off."""
    from swe_tutor import scope

    topics = {t.id: t for t in db.scalars(select(Topic))}
    tracks = {t.id: t for t in db.scalars(select(Track))}
    keys = ("shelved_tracks", "parked_topics", "active_subjects", "subject_weights")
    chosen = {s.key: s.value for s in db.scalars(select(Setting).where(Setting.key.in_(keys)))}
    studying = set(chosen.get("active_subjects") or [SWE_ID])
    subject = subject or scope.requested()
    if subject in studying:
        studying = {subject}
    else:
        subject = None
    graph = Graph(topics=topics, tracks=tracks, shelved=set(chosen.get("shelved_tracks") or []),
                  parked=set(chosen.get("parked_topics") or []),
                  idle={t.id for t in tracks.values() if (t.subject_id or SWE_ID) not in studying},
                  subject_weights=dict(chosen.get("subject_weights") or {}), subject=subject)
    for p in db.scalars(select(Prerequisite)):
        edge = Edge(p.prereq_id, p.topic_id, p.required_level, p.weight)
        graph.prereqs.setdefault(p.topic_id, []).append(edge)
        graph.dependents.setdefault(p.prereq_id, []).append(edge)
    return graph
