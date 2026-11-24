"""Adaptive diagnostic: binary search on the prerequisite graph.

Each question is asked about the uncertain topic that best splits the remaining uncertainty:
answering it correctly settles its ancestors (you can't do X without its prerequisites), and
answering it wrongly settles its descendants within the track. Picking the topic where
min(#uncertain ancestors, #uncertain descendants) is largest halves the problem each time,
so a 25-topic track is usually mapped in 6-12 questions.

Inferred knowledge is provisional: the first lessons and reviews confirm or overturn it.
The state is a plain dict so it can be stored as JSON on the study session.
"""

import copy
from typing import Any

from swe_tutor.engine.graph import Graph

DEFAULT_MAX_ITEMS = 25
# A topic whose split is at least this fraction as good as the best one may be asked instead,
# when its question is already written and the best one's isn't (see session.current).
READY_TOLERANCE = 0.7
READY_CANDIDATES = 5


# A diagnostic over topics from several tracks (a codebase's concepts) probes at this level.
SCOPE_PROBE_LEVEL = 2


def new_state(graph: Graph, track_id: str | None, edges: dict[str, int], max_items: int = DEFAULT_MAX_ITEMS,
              topics: list[str] | None = None) -> dict[str, Any]:
    """A diagnostic over a track, or over `topics` from any tracks (in that order)."""
    scope = [t for t in topics if t in graph.topics] if topics is not None else None
    probe_level = SCOPE_PROBE_LEVEL if scope is not None else graph.tracks[track_id].diagnostic_level
    known = [t for t in (scope if scope is not None else graph.track_topics(track_id)) if edges.get(t, 0) >= probe_level]
    return {
        "track_id": track_id,
        **({"topics": scope} if scope is not None else {}),
        "probe_level": probe_level,
        "known": known,
        "unknown": [],
        "asked": [],
        "results": [],
        "max_items": max_items,
        "current": None,
        "done": False,
    }


def scope(graph: Graph, state: dict[str, Any]) -> list[str]:
    """The topics a diagnostic maps: its own set, or its track's."""
    if state.get("topics") is not None:
        return [t for t in state["topics"] if t in graph.topics]
    return graph.track_topics(state["track_id"])


def uncertain(graph: Graph, state: dict[str, Any]) -> list[str]:
    settled = set(state["known"]) | set(state["unknown"])
    return [t for t in scope(graph, state) if t not in settled]


def ranked(graph: Graph, state: dict[str, Any]) -> list[tuple[str, int]]:
    """Uncertain topics as (topic_id, split), best probe first; [] when the diagnostic is finished.

    split = min(#uncertain ancestors, #uncertain descendants) + 1: how much of the remaining
    uncertainty one answer is guaranteed to settle.
    """
    remaining = uncertain(graph, state)
    if not remaining or len(state["asked"]) >= state["max_items"]:
        return []
    pool = set(remaining)
    scored = []
    for topic_id in remaining:
        up = len(graph.ancestors(topic_id) & pool) + 1
        down = len(graph.descendants(topic_id) & pool) + 1
        # Prefer the most balanced split; then the bigger one; then curriculum order.
        key = (min(up, down), -abs(up - down), -graph.topics[topic_id].order_index)
        scored.append((key, topic_id))
    scored.sort(reverse=True)
    return [(topic_id, key[0]) for key, topic_id in scored]


def choose_next(graph: Graph, state: dict[str, Any]) -> str | None:
    """Return the next topic to probe, or None when the diagnostic is finished."""
    candidates = ranked(graph, state)
    return candidates[0][0] if candidates else None


def acceptable(graph: Graph, state: dict[str, Any]) -> list[str]:
    """The best probe, then near-best alternatives that are almost as informative."""
    candidates = ranked(graph, state)[:READY_CANDIDATES]
    if not candidates:
        return []
    best = candidates[0][1]
    return [t for t, split in candidates if split >= READY_TOLERANCE * best]


def likely_next(graph: Graph, state: dict[str, Any], depth: int = 3, pending: str | None = None) -> list[str]:
    """Topics the next `depth` questions are likely to ask about, nearest first.

    Simulates both answers to each pick: the next topic, then the two topics that could follow
    it, then the four after those. `pending` is a question being answered right now (its
    outcome is unknown, so the tree starts from both).
    """
    layer = [copy.deepcopy(state)]
    if pending is not None:
        layer = []
        for correct in (True, False):
            branch = copy.deepcopy(state)
            record_result(graph, branch, pending, correct)
            layer.append(branch)
    out: list[str] = []
    for _ in range(depth):
        following = []
        for st in layer:
            topic_id = choose_next(graph, st)
            if topic_id is None:
                continue
            if topic_id not in out:
                out.append(topic_id)
            for correct in (True, False):
                branch = copy.deepcopy(st)
                record_result(graph, branch, topic_id, correct)
                following.append(branch)
        layer = following
    return out


# Kinds a right answer to could be a lucky guess (one in four on multiple choice): it settles only
# its own topic, not every topic under it, which stay to be asked about.
GUESSABLE_KINDS = {"mcq"}


def settles_chain(kind: str) -> bool:
    return kind not in GUESSABLE_KINDS


def record_result(graph: Graph, state: dict[str, Any], topic_id: str, correct: bool,
                  chain: bool = True) -> list[tuple[str, int]]:
    """Update the state after an answer. chain=False: a right answer settles only this topic.

    Returns the (topic_id, level) pairs that should be marked provisionally known, so the
    caller can apply them to the mastery table.
    """
    state["asked"].append(topic_id)
    state["results"].append({"topic_id": topic_id, "correct": correct})
    known = set(state["known"])
    unknown = set(state["unknown"])
    probe = state["probe_level"]
    inferred: list[tuple[str, int]] = []
    if correct:
        for t in {topic_id} | (graph.ancestors(topic_id) if chain else set()):
            unknown.discard(t)
            if t not in known:
                known.add(t)
            inferred.append((t, min(probe, graph.topics[t].target_level)))
    else:
        in_scope = set(scope(graph, state))
        for t in ({topic_id} | graph.descendants(topic_id)) & in_scope:
            if t not in known:
                unknown.add(t)
    order = {t: i for i, t in enumerate(scope(graph, state))}
    state["known"] = sorted(known, key=lambda t: order.get(t, 10_000))
    state["unknown"] = sorted(unknown, key=lambda t: order.get(t, 10_000))
    state["done"] = choose_next(graph, state) is None
    return inferred


def mark_unknown(graph: Graph, state: dict[str, Any], topic_id: str) -> None:
    """Settle an uncertain topic, and what depends on it in this track, as unknown without asking
    a question about it (the learner said its ideas are new to them)."""
    if topic_id not in uncertain(graph, state):
        return
    track_topics = scope(graph, state)
    known = set(state["known"])
    unknown = set(state["unknown"]) | {t for t in ({topic_id} | graph.descendants(topic_id)) & set(track_topics)
                                       if t not in known}
    order = {t: i for i, t in enumerate(track_topics)}
    state["unknown"] = sorted(unknown, key=lambda t: order.get(t, 10_000))
    state["done"] = choose_next(graph, state) is None


def summary(graph: Graph, state: dict[str, Any]) -> dict[str, Any]:
    track_topics = scope(graph, state)
    known = [t for t in state["known"] if t in track_topics]
    return {
        "track_id": state["track_id"],
        **({"label": state["label"]} if state.get("label") else {}),
        "questions": len(state["asked"]),
        "known": known,
        "unknown": [t for t in state["unknown"] if t in track_topics],
        "uncertain": uncertain(graph, state),
        "known_fraction": round(len(known) / max(1, len(track_topics)), 3),
    }
