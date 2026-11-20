"""Interview prep for a codebase (docs/CODEBASES.md): getting ready for a live interview on it.

You pick the **task types** the interview might ask of you (add a feature, fix a bug, refactor,
review a PR, defend the design, explain code you built with AI help, its history, finding your way
round it). Picking one switches on the mode its questions belong to (engine/codebase.py MODES);
nothing is switched off.

- **Readiness** per task type: your latest mark on each of its questions, averaged, with a
  question you haven't answered counting as 0. So it only reaches 100% once you've answered every
  one of its questions right.
- **Coverage**: every module, flow, decision and era of its breakdown, with how deep its topics
  are (a topic's `module`, or `covers` in track.yaml) and how you did on the questions about it
  (its topics', a decision's own, an era's history questions).
- **A prep session** asks the weakest task types first, a couple of questions each, never above
  where you are on its ladder: a question at L3 waits until its topic is at L2. When nothing
  picked is ready yet, it's the repo's usual session (the concepts in the way, then L1 up).
- **The skeptical interviewer** (on by default): its follow-ups push on the weakest claim, and an
  exchange is marked as an interviewer who doubts unsupported reasons would
  (prompts.FOLLOWUP_PICKER_SKEPTICAL / INTERVIEW_GRADER_SKEPTICAL).

No model calls here; the prep lives in `repo.state["prep"]`, which a re-import keeps.
"""

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, Repo, StudySession
from swe_tutor.engine import codebase, mastery
from swe_tutor.engine.graph import Graph

TASK_TYPES = ("feature", "bugfix", "refactor", "review", "defend", "authorship", "history", "navigate")
TASK_NAMES = {
    "feature": "Add a feature",
    "bugfix": "Fix a bug",
    "refactor": "Refactor",
    "review": "Review a PR",
    "defend": "Defend the design",
    "authorship": "Explain code you built with AI help",
    "history": "Its history",
    "navigate": "Find your way round",
}
TASK_BLURBS = {
    "feature": "Plan out loud, then add something to the real code, with its tests run on your change.",
    "bugfix": "Find a bug from its symptom and fix it, with its tests run on your fix.",
    "refactor": "Restructure code without changing what it does; its tests say whether you did.",
    "review": "Review diffs on its real code, up to a real merged PR.",
    "defend": "Be grilled on its design decisions and asked what you'd redesign.",
    "authorship": "Walk through code you built with AI help: why each library and pattern, and what you'd change.",
    "history": "Why a commit was made, what reverting it breaks, and how a decision evolved.",
    "navigate": "Find where a change goes, trace a request and say what a change breaks.",
}
# The mode a task type's questions belong to: picking it switches that mode on.
TASK_MODE = {
    "feature": "navigate",
    "bugfix": "navigate",
    "refactor": "navigate",
    "review": "review",
    "defend": "defend",
    "authorship": "authorship",
    "history": "history",
    "navigate": "navigate",
}
CHANGE_TASKS = ("feature", "bugfix", "refactor")
PER_TYPE = 2  # questions per task type in a prep session
PREP_MINUTES = (15, 30, 45)
FIT_SLACK = 1.1
# Rough minutes for a prep step, for fitting a session to its length.
STEP_MINUTES = {"lesson": 6, "change": 25, "interview": 8, "practice": 4}


def task_of(item: Item) -> str | None:
    """The task type a codebase question practises, or None (a Codebase mastery question: the
    groundwork every task type stands on)."""
    data = item.data or {}
    if item.kind == "change":
        return data.get("task") if data.get("task") in CHANGE_TASKS else None
    mode = data.get("mode") or "mastery"
    if mode == "critique":
        return "defend"
    return mode if mode in TASK_MODE else None


def prep_state(repo: Repo) -> dict[str, Any]:
    raw = (repo.state or {}).get("prep") or {}
    return {
        "tasks": [t for t in TASK_TYPES if t in (raw.get("tasks") or [])],
        "skeptical": bool(raw.get("skeptical", True)),
        "set": bool(raw),
    }


def set_prep(db: Session, repo: Repo, tasks: list[str] | None = None, skeptical: bool | None = None) -> dict[str, Any]:
    """Pick task types (switching on the modes they need) or the interviewer's tone."""
    state = prep_state(repo)
    if tasks is not None:
        unknown = [t for t in tasks if t not in TASK_TYPES]
        if unknown:
            raise ValueError(f"Unknown task types: {', '.join(unknown)}")
        state["tasks"] = [t for t in TASK_TYPES if t in set(tasks)]
        needed = {TASK_MODE[t] for t in state["tasks"]}
        if not needed <= set(repo.modes or []):
            codebase.set_modes(db, repo, [*(repo.modes or []), *needed])
    if skeptical is not None:
        state["skeptical"] = bool(skeptical)
    repo.state = {**(repo.state or {}), "prep": {"tasks": state["tasks"], "skeptical": state["skeptical"]}}
    db.flush()
    return prep_state(repo)


def skeptical_for(db: Session, item: Item) -> bool:
    """Whether the interviewer is skeptical on this question: a codebase question whose repo's
    prep is set up with it on (the default)."""
    if item.repo_id is None:
        return False
    repo = db.get(Repo, item.repo_id)
    if repo is None:
        return False
    state = prep_state(repo)
    return state["set"] and state["skeptical"]


# ---------------------------------------------------------------- how ready you are


def _bank(db: Session, repo: Repo) -> tuple[list[Item], dict[int, float]]:
    """The repo's live questions, and your latest mark on each one you've answered (two queries)."""
    items = list(
        db.scalars(select(Item).where(Item.repo_id == repo.id, Item.retired.is_(False), Item.application_id.is_(None)))
    )
    latest: dict[int, float] = {}
    ids = [i.id for i in items]
    if ids:
        rows = db.execute(
            select(Attempt.item_id, Attempt.score)
            .where(Attempt.item_id.in_(ids))
            .order_by(Attempt.created_at, Attempt.id)
        )
        for item_id, score in rows:
            latest[item_id] = float(score or 0.0)
    return items, latest


def _tally(items: list[Item], latest: dict[int, float]) -> dict[str, Any]:
    answered = [latest[i.id] for i in items if i.id in latest]
    return {
        "questions": len(items),
        "answered": len(answered),
        "right": sum(1 for s in answered if s >= mastery.CORRECT_SCORE),
        "score": round(sum(answered) / len(items), 3) if items else None,
    }


def readiness(items: list[Item], latest: dict[int, float]) -> dict[str, dict[str, Any]]:
    """For each task type: its questions, how many you've answered and got right, and the score."""
    by_type: dict[str, list[Item]] = {t: [] for t in TASK_TYPES}
    for i in items:
        if (t := task_of(i)) is not None:
            by_type[t].append(i)
    return {t: _tally(by_type[t], latest) for t in TASK_TYPES}


def coverage(
    graph: Graph, repo: Repo, edges: dict[str, int], items: list[Item], latest: dict[int, float]
) -> list[dict[str, Any]]:
    """Every module, flow, decision and era: the topics that teach it (how deep they are) and how
    you did on the questions about it."""
    profile = repo.profile or {}
    topics = [t for t in profile.get("topics", []) if t.get("id") in graph.topics]
    on_topic: dict[str, list[Item]] = {}
    for i in items:
        on_topic.setdefault(i.topic_id, []).append(i)
    history = profile.get("history") or {}
    entries: list[tuple[str, str, str]] = [
        *(("module", m["id"], m["name"]) for m in profile.get("architecture", {}).get("modules", [])),
        *(("flow", f["id"], f["name"]) for f in profile.get("flows", [])),
        *(("decision", d["id"], d["title"]) for d in profile.get("decisions", [])),
        *(("era", e["id"], e["name"]) for e in history.get("eras", [])),
    ]
    eras = {e["id"]: {c["sha"] for c in e.get("commits", [])} for e in history.get("eras", [])}
    out = []
    for kind, eid, name in entries:
        mine = [
            t["id"] for t in topics if eid in (t.get("covers") or []) or (kind == "module" and t.get("module") == eid)
        ]
        questions = {i.id: i for t in mine for i in on_topic.get(t, [])}
        for i in items:
            data = i.data or {}
            if kind == "decision" and data.get("decision") == eid:
                questions[i.id] = i
            if kind == "era" and set((data.get("history") or {}).get("commits") or []) & eras.get(eid, set()):
                questions[i.id] = i
        depth = [(min(edges.get(t, 0), graph.topics[t].target_level), graph.topics[t].target_level) for t in mine]
        out.append(
            {
                "kind": kind,
                "id": eid,
                "name": name,
                "topics": [{"id": t, "name": graph.topics[t].name} for t in mine],
                "edge": min((d[0] for d in depth), default=0),
                "target": max((d[1] for d in depth), default=0),
                **_tally(list(questions.values()), latest),
            }
        )
    return out


def overview(db: Session, graph: Graph, repo: Repo, edges: dict[str, int] | None = None) -> dict[str, Any]:
    """What the Interview prep tab shows."""
    edges = mastery.topic_edges(db) if edges is None else edges
    items, latest = _bank(db, repo)
    ready = readiness(items, latest)
    return {
        **prep_state(repo),
        "task_types": [
            {"id": t, "name": TASK_NAMES[t], "blurb": TASK_BLURBS[t], "mode": TASK_MODE[t], **ready[t]}
            for t in TASK_TYPES
        ],
        "coverage": coverage(graph, repo, edges, items, latest),
        "lengths": list(PREP_MINUTES),
        "mock_lengths": [30, 45, 60],  # codebase_mock.MOCK_LENGTHS
    }


# ---------------------------------------------------------------- the session


def _ready(graph: Graph, edges: dict[str, int], open_now: dict[str, int], item: Item) -> bool:
    """A question you're ready for: at a level you've reached on its topic, or the next one up when
    that topic is open to learn."""
    topic = graph.topics.get(item.topic_id)
    if topic is None or item.level > topic.target_level:
        return False
    return item.level <= edges.get(item.topic_id, 0) or open_now.get(item.topic_id) == item.level


def _minutes(step: dict[str, Any], items: dict[int, Item]) -> float:
    item = items.get(step.get("item_id") or 0)
    if item is not None and item.kind == "change":
        return STEP_MINUTES["change"]
    return STEP_MINUTES.get(step["type"], 4)


def plan_prep(db: Session, graph: Graph, repo: Repo, minutes: int | None = None) -> list[dict[str, Any]]:
    """A prep session: the picked task types (all of them if none are picked), weakest first,
    PER_TYPE questions each that you're ready for and haven't got right yet, each after its lesson
    if you haven't studied it. With nothing ready, the repo's usual session (its groundwork)."""
    from swe_tutor.engine import stats
    from swe_tutor.engine.frontier import compute_frontier

    edges = mastery.topic_edges(db)
    items, latest = _bank(db, repo)
    picked = prep_state(repo)["tasks"] or list(TASK_TYPES)
    ready = readiness(items, latest)
    order = sorted(
        picked, key=lambda t: (ready[t]["score"] if ready[t]["score"] is not None else 2, TASK_TYPES.index(t))
    )
    open_now = {f.topic_id: f.level for f in compute_frontier(graph, edges, track_filter=codebase.track_id(repo))}
    reading = {t: n for n, t in enumerate(codebase.repo_topics(graph, repo))}
    studied = stats.studied_lessons(db)
    by_id = {i.id: i for i in items}
    steps: list[dict[str, Any]] = []
    taught: set[tuple[str, int]] = set()
    for t in order:
        pool = [
            i
            for i in items
            if task_of(i) == t
            and codebase.eligible(i, repo)
            and _ready(graph, edges, open_now, i)
            and latest.get(i.id, 0.0) < mastery.CORRECT_SCORE
        ]
        # Unanswered first, then the ones you got wrong; lower levels first, in reading order.
        pool.sort(key=lambda i: (i.id in latest, i.level, reading.get(i.topic_id, 99), i.id))
        for item in pool[:PER_TYPE]:
            key = (item.topic_id, item.level)
            base = {"topic_id": item.topic_id, "level": item.level, "repo": repo.slug, "prep": t}
            if key not in studied and key not in taught:
                steps.append({"type": "lesson", **base})
                taught.add(key)
            step = {"type": "practice", **base, "item_id": item.id}
            if codebase.is_exchange(item):
                step = {**codebase.as_exchange(step, item), "item_id": item.id}
            steps.append(step)
    if not steps:
        return [{**st, "prep": "groundwork"} for st in codebase.plan_session(db, graph, repo, minutes)]
    if not minutes:
        return steps
    kept, used = [], 0.0
    for st in steps:
        cost = _minutes(st, by_id)
        if kept and used + cost > minutes * FIT_SLACK:
            break
        kept.append(st)
        used += cost
    if kept and kept[-1]["type"] == "lesson":
        kept.pop()  # never end on a lesson with no question after it
    return kept or steps[:2]


def start_prep(db: Session, repo: Repo, minutes: int | None = None) -> StudySession:
    from swe_tutor.engine import session as sess
    from swe_tutor.engine.graph import load_graph

    sess.end_stale(db)
    for open_one in db.scalars(
        select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind.not_in(("pocket", "interview")))
    ):
        sess.end(db, open_one)
    graph = load_graph(db)
    s = StudySession(
        kind="codebase",
        state={
            "queue": plan_prep(db, graph, repo, minutes),
            "current": None,
            "history": [],
            "requeued": [],
            "practice_counts": {},
            "repo": repo.slug,
            "prep": True,
        },
    )
    db.add(s)
    db.flush()
    return s
