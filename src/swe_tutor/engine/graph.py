"""In-memory view of the knowledge graph (topics and prerequisite edges)."""

from dataclasses import dataclass, field

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Prerequisite, Topic, Track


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


def load_graph(db: Session) -> Graph:
    topics = {t.id: t for t in db.scalars(select(Topic))}
    tracks = {t.id: t for t in db.scalars(select(Track))}
    graph = Graph(topics=topics, tracks=tracks)
    for p in db.scalars(select(Prerequisite)):
        edge = Edge(p.prereq_id, p.topic_id, p.required_level, p.weight)
        graph.prereqs.setdefault(p.topic_id, []).append(edge)
        graph.dependents.setdefault(p.prereq_id, []).append(edge)
    return graph
