"""Custom sessions ("Study something specific"): you pick topics, or whole tracks, and a number of
minutes. The session checks what they build on (a quick test-out, taught only if you miss it),
teaches what's missing only as deep as your picks need, then takes the picks to their target depth
and on to the deepest level. Picks you can start come first; each other pick comes right after what
it builds on, so a big pick (a whole track) doesn't spend hours on what only its last topic needs.

The minutes set the session's goal: the levels, in order, that they're estimated to cover
(`plan`). The session runs until those are learned, or you end it; time spent never stops it. It
plans one block at a time (`refill`), since a level learned is what opens the next. No reviews:
daily sessions do those. A level that rests after a struggle (engine/pace.py), or that two blocks
in a row didn't get learned, is dropped from the goal and the session carries on with the rest. A
level right for today (mastery.confirming_today) counts as done here: only a later day can
confirm it, so the session moves on, to what builds on it too (`topic_edges(today=True)`).

An explicit pick wins over a shelved track or a parked topic for this session only: daily sessions
still leave them out."""

from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import is_drill_topic, is_repo_track
from swe_tutor.db.models import StudySession
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import hard, mastery, pace, stats
from swe_tutor.engine.frontier import missing_prereqs, path_order, path_to
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import generate

STYLES = ("mixed", "hands_on", "quick")
# Practice kinds each style keeps (of those the level offers); none left: the usual mix.
HANDS_ON = ("predict_output", "parsons", "code", "modify", "fix", "shell", "sql", "debug", "numeric", "review_diff")
QUICK = ("mcq", "short", "two_tier", "contrast")
MIN_MINUTES, MAX_MINUTES = 10, 180
BLOCKS_PER_LEVEL = 2  # blocks on one level without learning it: dropped from the goal
QUEUE_BLOCKS = 2  # ready levels queued at once: the next is written ahead while you work
RECENT_PICKS = 10  # kept across subjects; each subject lists its own latest five
SHOWN_RECENT = 5


@dataclass
class Plan:
    picks: list[str]
    path: list[dict[str, Any]]  # every level still to learn, in order: {topic_id, level, check}
    goal: list[dict[str, Any]]  # the start of `path` that the minutes cover (at least one level)
    need: dict[str, int] = field(default_factory=dict)  # prerequisites: the depth the picks need
    session_minutes: int = 0
    total_minutes: int = 0


def picks(graph: Graph, topics: list[str], tracks: list[str]) -> list[str]:
    """The topics picked, a track standing for its topics, in curriculum order. Left out: topics
    outside the subject you're in, interview technique (taught in drills) and codebase topics
    (taught from their repo's own bank). Shelved and parked ones stay: you picked them."""
    ids = set(topics) | {t.id for t in graph.topics.values() if t.track_id in set(tracks)}
    keep = [
        t for t in ids if graph.in_scope(t) and not is_drill_topic(t) and not is_repo_track(graph.topics[t].track_id)
    ]
    return sorted(
        keep, key=lambda t: (graph.tracks[graph.topics[t].track_id].order_index, graph.topics[t].order_index, t)
    )


LEVEL_QUESTIONS = 4  # practice a level usually takes: its lesson's checks show some of its key concepts, this the rest


def level_minutes(level: int, check: bool = False) -> float:
    """About how long a level takes: lesson and practice (and a question before a new
    topic's first lesson), plus the test-out when a prerequisite is checked first. At L5 the practice
    is one design: the second it needs is another day's."""
    from swe_tutor.engine.session import DESIGN_MINUTES, STEP_MINUTES, TESTOUT_QUESTIONS

    practice = DESIGN_MINUTES if level == mastery.MAX_LEVEL else LEVEL_QUESTIONS * STEP_MINUTES["practice"]
    teach = STEP_MINUTES["lesson"] + practice + (STEP_MINUTES["pretest"] if level == 1 else 0)
    return teach + (TESTOUT_QUESTIONS * STEP_MINUTES["practice"] if check else 0)


def plan(
    db: Session, graph: Graph, topics: list[str], tracks: list[str], minutes: int, edges: dict[str, int] | None = None
) -> Plan:
    """What studying the picks takes from where you are, and how much of it `minutes` covers.

    Picks you can start first, to their target. Then the prerequisites of the first pick (in
    curriculum order) that still waits on some, each only to the depth it needs (`path_to`) and
    checked once before it's taught, so a pick follows what it builds on. Deeper levels come last.
    Picks alternate so two ideas are spaced rather than one done in a block."""
    from swe_tutor.engine.session import FIT_SLACK

    edges = mastery.topic_edges(db, today=True) if edges is None else edges
    chosen = picks(graph, topics, tracks)
    need: dict[str, int] = {}
    need_by: dict[str, dict[str, int]] = {}
    for t in chosen:
        need_by[t] = path_to(graph, edges, t)
        for p, level in need_by[t].items():
            need[p] = max(need.get(p, 0), level)
    for t in chosen:
        need.pop(t, None)  # a pick goes all the way anyway
    order = {t: i for i, t in enumerate(path_order(graph, set(need) | set(chosen)))}
    pending = [(t, lvl, True, False) for t in need for lvl in range(edges.get(t, 0) + 1, need[t] + 1)]
    pending += [
        (t, lvl, False, lvl > graph.topics[t].target_level)
        for t in chosen
        for lvl in range(edges.get(t, 0) + 1, mastery.MAX_LEVEL + 1)
    ]
    sim, path, checked, last = dict(edges), [], set(), None
    while pending:
        ready = [e for e in pending if e[1] == sim.get(e[0], 0) + 1 and not missing_prereqs(graph, sim, e[0])]
        if not ready:
            break  # the rest waits on something outside the picks' path (it can't: path_to has it all)
        waiting = next((t for t in chosen if sim.get(t, 0) < graph.topics[t].target_level
                        and missing_prereqs(graph, sim, t)), None)
        group = (
            [e for e in ready if not e[2] and not e[3]]
            or [e for e in ready if e[2] and waiting and e[1] <= need_by[waiting].get(e[0], 0)]
            or [e for e in ready if e[2]]
            or ready
        )
        group.sort(key=lambda e: (order[e[0]], e[1]))
        nxt = next((e for e in group if e[0] != last), group[0])
        topic_id, level, prereq, _ = nxt
        path.append({"topic_id": topic_id, "level": level, "check": prereq and topic_id not in checked})
        checked |= {topic_id} if prereq else set()
        sim[topic_id], last = level, topic_id
        pending.remove(nxt)
    goal, used = [], 0.0
    for e in path:
        cost = level_minutes(e["level"], e["check"])
        if goal and used + cost > minutes * FIT_SLACK:
            break
        goal.append(e)
        used += cost
    total = sum(level_minutes(e["level"], e["check"]) for e in path)
    return Plan(chosen, path, goal, need, round(used), round(total))


def style_kinds(graph: Graph, topic_id: str, level: int, style: str) -> list[str] | None:
    """The practice kinds a style asks for on a level, or None for the usual mix (Mixed, or a style
    the level has nothing of)."""
    if style not in ("hands_on", "quick"):
        return None
    topic = graph.topics[topic_id]
    usual = generate.kinds_for_step(topic.track_id, "practice", level, lab=topic.lab)
    pool = HANDS_ON if style == "hands_on" else QUICK
    return [k for k in usual if k in pool] or None


def _check_steps(graph: Graph, topic_id: str, level: int) -> list[dict[str, Any]]:
    """A test-out on a prerequisite at the depth needed, as Test out asks it (session.start_testout)."""
    from swe_tutor.engine.session import TESTOUT_QUESTIONS, TESTOUT_SKIP_KINDS

    topic = graph.topics[topic_id]
    kinds = [k for k in generate.kinds_for(topic.track_id, level, lab=topic.lab) if k not in TESTOUT_SKIP_KINDS] or [
        "mcq",
        "short",
    ]
    return [
        {"type": "testout", "topic_id": topic_id, "level": level, "kinds": kinds, "n": i + 1}
        for i in range(TESTOUT_QUESTIONS)
    ]


def _extend_goal(db: Session, graph: Graph, c: dict[str, Any], edges: dict[str, int]) -> None:
    """Minutes a passed check saved go back into the goal. The goal was sized as if every check
    were missed and its levels taught: with them known, the next levels on the path are added while
    the minutes taught and checked so far, plus those still planned, leave room. Slow going adds
    nothing (every block taught counts, learned or not)."""
    from swe_tutor.engine.session import FIT_SLACK

    def key(t: str, level: int) -> str:
        return f"{t}:{level}"

    dropped = {key(d["topic_id"], d["level"]) for d in c["dropped"]}
    spent = sum(n * level_minutes(int(k.rsplit(":", 1)[1])) for k, n in c["blocks"].items())
    spent += len(c["checked"]) * (level_minutes(2, check=True) - level_minutes(2))
    pending = sum(level_minutes(g["level"], g["check"] and g["topic_id"] not in c["checked"]) for g in c["goal"]
                  if edges.get(g["topic_id"], 0) < g["level"] and key(g["topic_id"], g["level"]) not in dropped
                  and key(g["topic_id"], g["level"]) not in c["blocks"])
    free = c["minutes"] * FIT_SLACK - spent - pending
    if free <= 0:
        return
    whole = plan(db, graph, c["picks"]["topics"], c["picks"]["tracks"], c["minutes"], edges)
    have = {key(g["topic_id"], g["level"]) for g in c["goal"]} | dropped
    for e in whole.path:
        if key(e["topic_id"], e["level"]) in have:
            continue
        check = e["check"] and e["topic_id"] not in c["checked"]
        cost = level_minutes(e["level"], check)
        if cost > free:
            break
        c["goal"].append({**e, "check": check})
        free -= cost
    c["need"] = {**whole.need, **c["need"]}


def remaining(c: dict[str, Any], edges: dict[str, int]) -> list[dict[str, Any]]:
    """The goal's levels neither learned nor dropped, in order."""
    dropped = {(d["topic_id"], d["level"]) for d in c["dropped"]}
    return [
        g for g in c["goal"] if edges.get(g["topic_id"], 0) < g["level"] and (g["topic_id"], g["level"]) not in dropped
    ]


def ahead(s: StudySession, edges: dict[str, int]) -> list[dict[str, Any]]:
    """The goal's levels still to come after what's queued (`refill` queues only the next one or
    two), for showing the whole session. `check`: its topic is checked first, if it hasn't been."""
    c = s.state["custom"]
    current = s.state.get("current")
    # A check is on a topic before any of its levels is queued: those are still to come.
    queued = {(st.get("topic_id"), st.get("level")) for st in [*s.state.get("queue", []), *([current] if current else [])]
              if st["type"] != "testout"}
    seen = set(c["checked"])
    out = []
    for g in remaining(c, edges):
        topic_id, level = g["topic_id"], g["level"]
        if (topic_id, level) in queued or c["blocks"].get(f"{topic_id}:{level}", 0) >= BLOCKS_PER_LEVEL:
            continue
        out.append({"topic_id": topic_id, "level": level, "check": topic_id in c["need"] and topic_id not in seen})
        seen.add(topic_id)
    return out


def refill(db: Session, graph: Graph, s: StudySession) -> None:
    """With the queue empty: queue the next goal levels you can start (up to QUEUE_BLOCKS, on
    different topics, alternating from the last). Nothing queued ends the session."""
    from swe_tutor.engine import session as study

    state = study._state(s)
    c = state["custom"]
    edges = mastery.topic_edges(db, today=True)
    resting, reteach = pace.levels(db, edges, hard=set(hard.levels(db)))
    built = c.get("built")  # a session on a built lesson (engine/lesson_build.py): its goal is fixed
    pinned = (built["topic_id"], built["level"]) if built else None
    if not built:
        _extend_goal(db, graph, c, edges)
    for g in remaining(c, edges):
        key = (g["topic_id"], g["level"])
        why = (
            "resting"
            if key in resting and key != pinned  # you asked for this one
            else "stuck"
            if c["blocks"].get(f"{key[0]}:{key[1]}", 0) >= BLOCKS_PER_LEVEL
            else None
        )
        if why:
            c["dropped"].append({"topic_id": key[0], "level": key[1], "why": why})
    left = remaining(c, edges)
    c["left"] = len(left)
    ready = [
        g
        for g in left
        if g["level"] == edges.get(g["topic_id"], 0) + 1 and not missing_prereqs(graph, edges, g["topic_id"])
    ]
    chosen: list[dict[str, Any]] = []
    for _ in range(QUEUE_BLOCKS):
        avoid = {g["topic_id"] for g in chosen} | ({c["last"]} if c.get("last") and not chosen else set())
        options = [g for g in ready if g["topic_id"] not in {x["topic_id"] for x in chosen}]
        nxt = next((g for g in options if g["topic_id"] not in avoid), options[0] if options else None)
        if nxt is None:
            break
        chosen.append(nxt)
    studied = stats.studied_lessons(db)
    steps: list[dict[str, Any]] = []
    for g in chosen:
        topic_id, level = g["topic_id"], g["level"]
        if topic_id in c["need"] and topic_id not in c["checked"]:
            c["checked"].append(topic_id)
            steps += _check_steps(graph, topic_id, c["need"][topic_id])
            continue
        if (topic_id, level) == pinned and f"{topic_id}:{level}" not in c["blocks"]:
            # The lesson that was built, even if you've had another on this level.
            block = study.topic_block(db, topic_id, level, studied - {pinned})
            block = [{**st, "lesson_id": built["lesson_id"]} if st["type"] == "lesson" else st for st in block]
        else:
            block = study.topic_block(db, topic_id, level, studied, reteach.get((topic_id, level)))
        if kinds := style_kinds(graph, topic_id, level, c["style"]):
            block = [{**st, "kinds": kinds} if st["type"] == "practice" else st for st in block]
        c["blocks"][f"{topic_id}:{level}"] = c["blocks"].get(f"{topic_id}:{level}", 0) + 1
        steps += block
    if chosen:
        c["last"] = chosen[-1]["topic_id"]
    state["queue"] = list(state.get("queue", [])) + steps
    study._save(s, state)
    db.flush()


def title(graph: Graph, chosen: dict[str, list[str]]) -> str:
    """What was picked, in words: its tracks' and topics' names."""
    names = [graph.tracks[t].name for t in chosen.get("tracks", []) if t in graph.tracks]
    names += [graph.topics[t].name for t in chosen.get("topics", []) if t in graph.topics]
    if len(names) > 2:
        return f"{names[0]}, {names[1]} and {len(names) - 2} more"
    return " and ".join(names)


def _goal_leaves(graph: Graph, chosen: list[str]) -> list[str]:
    """The picks no other pick builds on: as goals, their paths take in the rest."""
    return [t for t in chosen if not any(t in graph.ancestors(o) for o in chosen if o != t)]


def _same(a: dict[str, Any], b: dict[str, Any]) -> bool:
    return sorted(a.get("topics", [])) == sorted(b.get("topics", [])) and sorted(a.get("tracks", [])) == sorted(
        b.get("tracks", [])
    )


def remember(db: Session, entry: dict[str, Any], save_as: str | None = None) -> None:
    """Keep a pick: first among the recent ones, and under a name when `save_as` is given."""
    kept = list(get_setting(db, "custom_picks") or [])
    saved = [p for p in kept if p.get("name") and p.get("name") != save_as]
    if save_as:
        saved.append({**entry, "name": save_as})
    recent = [entry] + [p for p in kept if not p.get("name") and not _same(p, entry)]
    set_setting(db, "custom_picks", saved + recent[:RECENT_PICKS])


def forget_pick(db: Session, name: str) -> None:
    set_setting(db, "custom_picks", [p for p in get_setting(db, "custom_picks") or [] if p.get("name") != name])


def saved_picks(db: Session, graph: Graph) -> dict[str, list[dict[str, Any]]]:
    """Your recent and saved picks in this subject, each with how much is left of it."""
    edges = mastery.topic_edges(db, today=True)

    def row(p: dict[str, Any]) -> dict[str, Any] | None:
        tracks = [t for t in p.get("tracks", []) if t in graph.tracks and t not in graph.idle]
        topics = [t for t in p.get("topics", []) if graph.in_scope(t)]
        if not tracks and not topics:
            return None  # another subject's
        whole = plan(db, graph, topics, tracks, p.get("minutes", 30), edges)
        return {
            "name": p.get("name"),
            "topics": topics,
            "tracks": tracks,
            "minutes": p.get("minutes", 30),
            "style": p.get("style", "mixed"),
            "title": title(graph, {"topics": topics, "tracks": tracks}),
            "levels_left": len(whole.path),
            "minutes_left": whole.total_minutes,
        }

    rows = [(p, row(p)) for p in get_setting(db, "custom_picks") or []]
    return {
        "saved": [r for p, r in rows if r and p.get("name")],
        "recent": [r for p, r in rows if r and not p.get("name")][:SHOWN_RECENT],
    }


def preview(db: Session, graph: Graph, topics: list[str], tracks: list[str], minutes: int) -> dict[str, Any]:
    """What a custom session would do, for the picker: the path in order, what this session's
    minutes cover, and how long the whole path takes."""
    edges = mastery.topic_edges(db, today=True)
    p = plan(db, graph, topics, tracks, minutes, edges)
    in_session = len(p.goal)
    return {
        "title": title(graph, {"topics": topics, "tracks": tracks}),
        "picks": [
            {"id": t, "name": graph.topics[t].name, "edge": edges.get(t, 0), "target": graph.topics[t].target_level}
            for t in p.picks
        ],
        "path": [
            {
                "topic_id": e["topic_id"],
                "name": graph.topics[e["topic_id"]].name,
                "track": graph.tracks[graph.topics[e["topic_id"]].track_id].name,
                "level": e["level"],
                "check": e["check"],
                "prereq": e["topic_id"] in p.need,
                "in_session": i < in_session,
            }
            for i, e in enumerate(p.path)
        ],
        "session_minutes": p.session_minutes,
        "total_minutes": p.total_minutes,
    }


def start(
    db: Session,
    topics: list[str],
    tracks: list[str],
    minutes: int,
    style: str = "mixed",
    make_goals: bool = False,
    save_as: str | None = None,
) -> StudySession:
    """Start a custom session (see the module's docstring). ValueError when there's nothing to do."""
    from swe_tutor.engine import session as study

    graph = load_graph(db)
    minutes = max(MIN_MINUTES, min(MAX_MINUTES, minutes))
    style = style if style in STYLES else "mixed"
    p = plan(db, graph, topics, tracks, minutes)
    if not p.picks:
        raise ValueError(
            "Nothing to study there in this subject: interview technique is practised in "
            "interview drills, and a codebase's own topics from its page."
        )
    if not p.goal:
        raise ValueError("You already know all of that to the deepest level.")
    study.end_open(db, graph)
    study._remember_subject(db, graph)
    chosen = {"topics": [t for t in topics if t in p.picks], "tracks": [t for t in tracks if t in graph.tracks]}
    s = StudySession(
        kind="custom",
        subject_id=graph.studying(),
        state={
            "queue": [],
            "current": None,
            "history": [],
            "requeued": [],
            "practice_counts": {},
            "custom": {
                "picks": chosen,
                "topics": p.picks,
                "minutes": minutes,
                "style": style,
                "goal": p.goal,
                "need": p.need,
                "checked": [],
                "dropped": [],
                "blocks": {},
                "last": None,
                "left": len(p.goal),
            },
        },
    )
    db.add(s)
    db.flush()
    refill(db, graph, s)
    if make_goals:
        goals = list(get_setting(db, "goals") or [])
        set_setting(db, "goals", goals + [t for t in _goal_leaves(graph, p.picks) if t not in goals])
    remember(db, {**chosen, "minutes": minutes, "style": style}, save_as)
    return s


def recap(db: Session, graph: Graph, s: StudySession) -> dict[str, Any]:
    """For the end screen: how much of the goal was done, and what's left of the whole path."""
    c = s.state["custom"]
    edges = mastery.topic_edges(db, today=True)
    whole = plan(db, graph, c["picks"]["topics"], c["picks"]["tracks"], c["minutes"], edges)
    nxt = whole.path[0] if whole.path else None
    return {
        "title": title(graph, c["picks"]),
        "picks": c["picks"],
        "minutes": c["minutes"],
        "style": c["style"],
        "goal_done": sum(edges.get(g["topic_id"], 0) >= g["level"] for g in c["goal"]),
        "goal_total": len(c["goal"]),
        "dropped": [{**d, "name": graph.topics[d["topic_id"]].name} for d in c["dropped"]],
        "path_left": len(whole.path),
        "minutes_left": whole.total_minutes,
        "next": {"topic_id": nxt["topic_id"], "name": graph.topics[nxt["topic_id"]].name, "level": nxt["level"]}
        if nxt
        else None,
    }
