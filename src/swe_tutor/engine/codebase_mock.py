"""A timed mock interview on a codebase (docs/CODEBASES.md, Interview prep).

You choose a length (MOCK_LENGTHS) and the task types. The mock chains them as an interview
would go: **orient** (a couple of quick locate or trace questions), then **one question per
task type** you chose, at the highest level you're ready for, then a **defend** exchange, then
the **debrief**. What doesn't fit the length is left out, and the debrief says so.

- **One timer** from the start. Once it runs out you may finish the answer you're on, but no new
  question starts: the mock ends, and what's left counts as not reached.
- **Answers are held back.** Each is marked when you send it (so mastery moves as usual), but the
  reply only says it's recorded (`hold`): no marks, no tally, no looking back until the debrief.
  The interviewer's follow-ups and "Run tests" on a change task still happen, as they would.
- **The debrief** (`debrief`, in the session's summary): each question with its task type, your
  mark, the marker's feedback, and your time against its budget; the overall mark, counting a
  question not reached as 0; and your time against the length.

A mock is a codebase session (kind `codebase`) with `state["mock"]`. No model calls here.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, Repo, StudySession
from swe_tutor.engine import codebase, codebase_prep, mastery
from swe_tutor.engine.graph import Graph

MOCK_LENGTHS = (30, 45, 60)
ORIENT_KINDS = ("locate", "trace")
ORIENT_QUESTIONS = 2
# Rough minutes each step is given, for fitting the mock to its length and for the debrief.
BUDGET = {"orient": 3, "change": 25, "exchange": 8, "other": 6}


def budget(item: Item) -> int:
    if item.kind == "change":
        return int((item.data or {}).get("minutes") or BUDGET["change"])
    if item.kind in ORIENT_KINDS:
        return BUDGET["orient"]
    return BUDGET["exchange"] if codebase.is_exchange(item) else BUDGET["other"]


def _pick(
    graph: Graph,
    edges: dict[str, int],
    open_now: dict[str, int],
    latest: dict[int, float],
    pool: list[Item],
    taken: set[int],
    highest: bool,
) -> Item | None:
    """The question to ask from a pool: one you're ready for (else the lowest level there is),
    not yet answered right, at the highest level you're ready for (or the lowest, for orienting)."""

    def rank(i: Item) -> tuple:
        ready = codebase_prep._ready(graph, edges, open_now, i)
        right = latest.get(i.id, 0.0) >= mastery.CORRECT_SCORE
        level = -i.level if highest and ready else i.level
        return (not ready, right, i.id in latest, level, i.id)

    options = [i for i in pool if i.id not in taken]
    return min(options, key=rank) if options else None


def plan_mock(
    db: Session, graph: Graph, repo: Repo, minutes: int, tasks: list[str]
) -> tuple[list[dict[str, Any]], list[str]]:
    """The mock's steps, and the task types left out because they didn't fit."""
    from swe_tutor.engine.frontier import compute_frontier

    edges = mastery.topic_edges(db)
    items, latest = codebase_prep._bank(db, repo)
    # The tasks you chose decide what's asked, whichever modes are on.
    open_now = {f.topic_id: f.level for f in compute_frontier(graph, edges, track_filter=codebase.track_id(repo))}
    taken: set[int] = set()

    def pick(pool: list[Item], highest: bool = True) -> Item | None:
        found = _pick(graph, edges, open_now, latest, pool, taken, highest)
        if found is not None:
            taken.add(found.id)
        return found

    orient = []
    for n in range(ORIENT_QUESTIONS):  # a locate, then a trace (either, when one kind runs out)
        kind = ORIENT_KINDS[n % len(ORIENT_KINDS)]
        found = pick([i for i in items if i.kind == kind], highest=False) or \
            pick([i for i in items if i.kind in ORIENT_KINDS], highest=False)
        if found is not None:
            orient.append((found, "orient"))
    chosen = [t for t in codebase_prep.TASK_TYPES if t in set(tasks)]
    defend = None
    if "defend" not in chosen:
        defend = pick([i for i in items if codebase_prep.task_of(i) == "defend" and codebase.is_exchange(i)])
    middle = []
    for t in chosen:
        found = pick([i for i in items if codebase_prep.task_of(i) == t])
        if found is not None:
            middle.append((found, t))
    used = sum(budget(i) for i, _ in orient) + (budget(defend) if defend else 0)
    kept, dropped = [], []
    for item, t in middle:
        if used + budget(item) > minutes:
            dropped.append(t)
            continue
        kept.append((item, t))
        used += budget(item)
    chain = orient + kept + ([(defend, "defend")] if defend else [])
    missing = [t for t in chosen if t not in {t2 for _, t2 in middle}]
    steps = []
    for item, t in chain:
        step = {
            "type": "practice",
            "topic_id": item.topic_id,
            "level": item.level,
            "item_id": item.id,
            "repo": repo.slug,
            "prep": t,
            "mock": True,
            "budget": budget(item),
        }
        if codebase.is_exchange(item):
            step = {**codebase.as_exchange(step, item), "item_id": item.id}
        steps.append(step)
    return steps, dropped + [f"{t} (no questions)" for t in missing]


def start_mock(db: Session, repo: Repo, minutes: int, tasks: list[str]) -> StudySession:
    from swe_tutor.engine import session as sess
    from swe_tutor.engine.graph import load_graph

    if minutes not in MOCK_LENGTHS:
        raise ValueError(f"A mock is {', '.join(map(str, MOCK_LENGTHS))} minutes long")
    unknown = [t for t in tasks if t not in codebase_prep.TASK_TYPES]
    if unknown:
        raise ValueError(f"Unknown task types: {', '.join(unknown)}")
    sess.end_stale(db)
    for open_one in db.scalars(
        select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind.not_in(("pocket", "interview")))
    ):
        sess.end(db, open_one)
    graph = load_graph(db)
    steps, dropped = plan_mock(db, graph, repo, minutes, tasks)
    now = datetime.now(UTC)
    s = StudySession(
        kind="codebase",
        state={
            "queue": steps,
            "current": None,
            "history": [],
            "requeued": [],
            "practice_counts": {},
            "repo": repo.slug,
            "prep": True,
            "mock": {
                "minutes": minutes,
                "tasks": [t for t in codebase_prep.TASK_TYPES if t in set(tasks)],
                "dropped": dropped,
                "started_at": now.isoformat(),
                "deadline": (now + timedelta(minutes=minutes)).isoformat(),
                "planned": len(steps),
            },
        },
    )
    db.add(s)
    db.flush()
    return s


def is_mock(s: StudySession) -> bool:
    return bool((s.state or {}).get("mock"))


def running(s: StudySession) -> bool:
    """A mock still under way: its answers are held back."""
    return is_mock(s) and s.ended_at is None


def over(s: StudySession, now: datetime | None = None) -> bool:
    """Its time has run out (no new question starts)."""
    mock = (s.state or {}).get("mock")
    if not mock:
        return False
    return (now or datetime.now(UTC)) >= datetime.fromisoformat(mock["deadline"])


def clock(s: StudySession) -> dict[str, Any] | None:
    """What the session page's timer shows."""
    mock = (s.state or {}).get("mock")
    if not mock:
        return None
    return {"minutes": mock["minutes"], "deadline": mock["deadline"], "started_at": mock["started_at"]}


def hold(s: StudySession, result: dict[str, Any]) -> dict[str, Any]:
    """An answer's reply during a mock: recorded, nothing about how it went. A follow-up from the
    interviewer still comes through (it's the interview going on)."""
    if not running(s) or not result.get("attempt_id") or result.get("followup"):
        return result
    return {
        "attempt_id": result["attempt_id"],
        "item_id": result.get("item_id"),
        "held": True,
        "score": None,
        "feedback": {},
        "mastery": None,
        "newly_mastered": False,
        "knocked_out": [],
        "high_confidence_error": False,
        "tutor_help": 0,
    }


def debrief(db: Session, s: StudySession) -> dict[str, Any]:
    """The mock's debrief: every question planned (answered or not), its mark, feedback and time."""
    mock = s.state["mock"]
    history = [h for h in s.state.get("history", []) if h.get("mock") and h.get("attempt_id")]
    attempts = {a.id: a for a in db.scalars(select(Attempt).where(Attempt.session_id == s.id))}
    left = [
        st
        for st in [s.state.get("current"), *s.state.get("queue", [])]
        if st and st.get("mock") and not st.get("attempt_id") and not st.get("answered")
    ]
    ids = [h["item_id"] for h in history] + [st["item_id"] for st in left]
    items = {i.id: i for i in db.scalars(select(Item).where(Item.id.in_(ids)))} if ids else {}
    rows = []
    for h in history:
        a, item = attempts.get(h["attempt_id"]), items.get(h["item_id"])
        if a is None or item is None:
            continue
        f = a.feedback or {}
        rows.append(
            {
                "task": h.get("prep"),
                "item_id": item.id,
                "kind": item.kind,
                "prompt": item.prompt[:280],
                "score": a.score,
                "verdict": f.get("verdict"),
                "feedback": f.get("feedback") or "",
                "missing": f.get("missing") or [],
                "minutes": round((a.duration_ms or 0) / 60000, 1),
                "budget": h.get("budget"),
                "reached": True,
                "tests": (f.get("repo_tests") or {}).get("passed") if f.get("repo_tests", {}).get("ran") else None,
            }
        )
    for st in left:
        item = items.get(st["item_id"])
        if item is not None:
            rows.append(
                {
                    "task": st.get("prep"),
                    "item_id": item.id,
                    "kind": item.kind,
                    "prompt": item.prompt[:280],
                    "score": 0.0,
                    "verdict": None,
                    "feedback": "",
                    "missing": [],
                    "minutes": 0,
                    "budget": st.get("budget"),
                    "reached": False,
                    "tests": None,
                }
            )
    started = datetime.fromisoformat(mock["started_at"])
    ended = s.ended_at or datetime.now(UTC)
    if ended.tzinfo is None:
        ended = ended.replace(tzinfo=UTC)
    return {
        "minutes": mock["minutes"],
        "took": round((ended - started).total_seconds() / 60, 1),
        "out_of_time": over(s, ended),
        "score": round(sum(r["score"] for r in rows) / len(rows), 3) if rows else None,
        "right": sum(1 for r in rows if r["score"] >= mastery.CORRECT_SCORE),
        "questions": rows,
        "dropped": mock.get("dropped", []),
    }
