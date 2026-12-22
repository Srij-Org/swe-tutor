"""The knowledge frontier: what you are ready to learn next.

A topic is on the frontier when every prerequisite has reached its required level and the
topic itself hasn't reached its target level yet. The level to learn is edge + 1.

Goals (topics you've chosen to work toward, from a topic's page) pull the frontier their way:
the topics on the path to one come first.
"""

from dataclasses import dataclass

from swe_tutor.curriculum.loader import is_drill_track, is_repo_track
from swe_tutor.engine.graph import Graph


@dataclass(frozen=True)
class FrontierItem:
    topic_id: str
    level: int
    track_id: str
    priority: float
    in_progress: bool
    toward_goal: bool = False


# How much a topic on the way to one of your goals outranks the rest of the frontier.
GOAL_BOOST = 3.0


def is_unlocked(graph: Graph, edges: dict[str, int], topic_id: str) -> bool:
    return all(edges.get(e.prereq_id, 0) >= e.required_level for e in graph.prereqs.get(topic_id, []))


def holds_interview_credit(graph: Graph, edges: dict[str, int], topic_id: str) -> bool:
    """Interview work on a curriculum topic whose prerequisites aren't met counts as evidence but
    can't make a level learned (mastery.record_direct `hold`): a design drill can lean on a topic
    long before you've learned what it builds on. Drill and codebase topics follow their own rules."""
    topic = graph.topics.get(topic_id)
    if topic is None or is_drill_track(topic.track_id) or is_repo_track(topic.track_id):
        return False
    return not is_unlocked(graph, edges, topic_id)


def missing_prereqs(graph: Graph, edges: dict[str, int], topic_id: str) -> list[tuple[str, int]]:
    """Prerequisites that still block the topic, as (prereq_id, required_level)."""
    return [
        (e.prereq_id, e.required_level)
        for e in graph.prereqs.get(topic_id, [])
        if edges.get(e.prereq_id, 0) < e.required_level
    ]


def path_to(graph: Graph, edges: dict[str, int], topic_id: str) -> dict[str, int]:
    """What still stands between you and a topic: every prerequisite, direct or further back,
    that hasn't reached the depth needed, with the deepest level any step on the way needs."""
    need: dict[str, int] = {}
    stack = [topic_id]
    while stack:
        for prereq, level in missing_prereqs(graph, edges, stack.pop()):
            if prereq not in need:
                stack.append(prereq)
            need[prereq] = max(need.get(prereq, 0), level)
    return need


def on_the_way(graph: Graph, edges: dict[str, int], goals: list[str] | None) -> set[str]:
    """Your goals, and everything that still stands between you and them."""
    toward = {g for g in goals or [] if g in graph.topics}
    for goal in list(toward):
        toward |= set(path_to(graph, edges, goal))
    return toward


def path_order(graph: Graph, need: dict[str, int] | set[str]) -> list[str]:
    """Topics most fundamental first: each after everything in the set it builds on."""
    ids = set(need)
    return sorted(ids, key=lambda t: (len(graph.ancestors(t) & ids), graph.topics[t].order_index, t))


def compute_frontier(
    graph: Graph,
    edges: dict[str, int],
    in_progress: set[str] | None = None,
    track_filter: str | None = None,
    goals: list[str] | None = None,
) -> list[FrontierItem]:
    """Rank frontier topics.

    Priority favours (a) your goal-weighted tracks, (b) topics that unblock many others,
    (c) earlier topics within a track, and (d) finishing what you've started, while going
    deeper still unlocks something. Once a topic is deep enough for everything that needs it,
    its next level waits behind new topics: widening what you can learn next moves you on
    faster, and the depth still comes through reviews and the topics that use it. Topics on
    the way to one of your `goals` (topic ids) come before all of that.
    """
    in_progress = in_progress or set()
    toward = on_the_way(graph, edges, goals)
    items = []
    for topic in graph.topics.values():
        if track_filter and topic.track_id != track_filter:
            continue
        if is_drill_track(topic.track_id):
            continue  # taught only inside interview drills (engine/ladder.py)
        if not graph.active(topic.id) or topic.id in graph.parked:
            continue  # shelved or parked: set aside for now
        edge = edges.get(topic.id, 0)
        if edge >= topic.target_level or not is_unlocked(graph, edges, topic.id):
            continue
        track = graph.tracks[topic.track_id]
        unlocks = len(graph.dependents.get(topic.id, []))
        priority = track.weight * graph.weight_of(topic.id) * (1 + 0.15 * unlocks) / (1 + 0.03 * topic.order_index)
        started = topic.id in in_progress
        needed = max((e.required_level for e in graph.dependents.get(topic.id, [])), default=0)
        if started and edge < needed:
            priority *= 1.5
        if topic.id in toward:
            priority *= GOAL_BOOST
        items.append(FrontierItem(topic.id, edge + 1, topic.track_id, round(priority, 4), started, topic.id in toward))
    items.sort(key=lambda i: (-i.priority, graph.topics[i.topic_id].order_index))
    return items


def pick_spaced(graph: Graph, frontier: list[FrontierItem], n: int) -> list[FrontierItem]:
    """Pick n frontier items, avoiding two new topics that are directly related.

    Learning closely related ideas back to back causes interference, so prefer spreading new
    material across unrelated topics (Math Academy does the same).
    """
    chosen: list[FrontierItem] = []
    for item in frontier:
        if len(chosen) >= n:
            break
        related = {e.prereq_id for e in graph.prereqs.get(item.topic_id, [])} | {
            e.topic_id for e in graph.dependents.get(item.topic_id, [])
        }
        if any(c.topic_id in related for c in chosen):
            continue
        chosen.append(item)
    # Fall back to related topics if there aren't enough unrelated ones.
    for item in frontier:
        if len(chosen) >= n:
            break
        if item not in chosen:
            chosen.append(item)
    return chosen
