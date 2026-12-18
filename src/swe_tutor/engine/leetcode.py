"""LeetCode practice: NeetCode 150 mapped to DSA topics, with spaced re-solving.

A problem opens by its difficulty and how far you've got on its pattern's topic (its *reach*,
`mastery.reach_level`: the highest level mastered once level 1 is): Easy at recall (L1), Medium
at explain (L2) or beyond, Hard at apply (L3). Daily sessions bring one in every so often
(`session.leetcode_step`), a due re-solve first. Solving one sends your code to Claude for review; the review score is evidence of applying
the pattern (L3), and the problem enters FSRS so you re-solve it from scratch later. Every
submission is kept with its review (`LeetCodeSubmission`), so you can look back at each one.
"""

from datetime import UTC, datetime
from pathlib import Path

import yaml
from fsrs import Card
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import LeetCodeProblem, LeetCodeSubmission
from swe_tutor.engine import gates, mastery, scheduler
from swe_tutor.engine.frontier import missing_prereqs, path_order, path_to
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import GradeResult

# The reach on its topic each difficulty needs before a problem opens.
UNLOCK_AT = {"Easy": 1, "Medium": 2, "Hard": 3}
ORDER = {"Easy": 0, "Medium": 1, "Hard": 2}
DIFFICULTY = {"E": "Easy", "M": "Medium", "H": "Hard"}


def load_problems(db: Session, curriculum_dir: Path) -> int:
    path = curriculum_dir / "leetcode" / "neetcode150.yaml"
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    n = 0
    for cat in data["categories"]:
        for _i, entry in enumerate(cat["problems"]):
            slug, title, diff = entry[0], entry[1], entry[2]
            premium = len(entry) > 3 and entry[3] == "premium"
            row = db.get(LeetCodeProblem, slug) or LeetCodeProblem(slug=slug)
            row.title = str(title)
            row.difficulty = DIFFICULTY[diff]
            row.pattern = cat["pattern"]
            row.topic_id = cat["topic"]
            row.premium = premium
            row.order_index = n
            db.add(row)
            n += 1
    db.flush()
    return n


def url(p: LeetCodeProblem) -> str:
    return f"https://leetcode.com/problems/{p.slug}/"


def is_unlocked(p: LeetCodeProblem, reach: dict[str, int]) -> bool:
    return reach.get(p.topic_id or "", 0) >= UNLOCK_AT[p.difficulty]


def as_dict(p: LeetCodeProblem, reach: dict[str, int]) -> dict:
    return {
        "slug": p.slug, "title": p.title, "difficulty": p.difficulty, "pattern": p.pattern, "topic_id": p.topic_id,
        "premium": p.premium, "status": p.status, "url": url(p), "review": p.review,
        "unlocked": is_unlocked(p, reach), "unlocks_at": UNLOCK_AT[p.difficulty],
        "due": scheduler._as_utc(p.due).isoformat() if p.due else None,
        "solved_at": p.solved_at.isoformat() if p.solved_at else None,
    }


def unlock_paths(graph: Graph, edges: dict[str, int], reach: dict[str, int],
                 problems: list[LeetCodeProblem]) -> dict[str, dict]:
    """What opens each locked pattern (one with no problem open yet), keyed by pattern: its topic
    to recall (L1), which opens its Easy problems, after everything still in the way of it
    (`frontier.path_to`), most fundamental first. `done` of `total` counts the topics it builds on,
    itself included, that are no longer in the way. Patterns whose topic isn't in scope are left out."""
    open_ = {p.pattern for p in problems if is_unlocked(p, reach)}
    locked: dict[str, dict] = {}
    for p in problems:
        if p.pattern in locked or p.pattern in open_ or not p.topic_id or not graph.in_scope(p.topic_id):
            continue
        need = path_to(graph, edges, p.topic_id) | {p.topic_id: UNLOCK_AT["Easy"]}
        total = len(graph.ancestors(p.topic_id)) + 1
        locked[p.pattern] = {
            "topic_id": p.topic_id, "done": total - len(need), "total": total,
            "steps": [{"id": t, "name": graph.topics[t].name, "track": graph.tracks[graph.topics[t].track_id].name,
                       "edge": edges.get(t, 0), "needed": need[t], "ready": not missing_prereqs(graph, edges, t),
                       "shelved": not graph.active(t)}
                      for t in path_order(graph, need)],
        }
    return locked


def recommended(db: Session, reach: dict[str, int], limit: int = 5) -> list[LeetCodeProblem]:
    """Unsolved problems you're ready for, easiest first within list order."""
    todo = [p for p in db.scalars(select(LeetCodeProblem).where(LeetCodeProblem.status == "todo"))
            if is_unlocked(p, reach)]
    todo.sort(key=lambda p: (ORDER[p.difficulty], p.premium, p.order_index))
    return todo[:limit]


def next_on(db: Session, topic_ids: list[str], reach: dict[str, int]) -> LeetCodeProblem | None:
    """The easiest open, unsolved problem on any of these topics (free ones before Premium)."""
    if not topic_ids:
        return None
    todo = [p for p in db.scalars(select(LeetCodeProblem).where(LeetCodeProblem.status == "todo",
                                                                LeetCodeProblem.topic_id.in_(topic_ids)))
            if is_unlocked(p, reach)]
    todo.sort(key=lambda p: (p.premium, ORDER[p.difficulty], p.order_index))
    return todo[0] if todo else None


def for_topic(db: Session, topic_id: str, reach: dict[str, int]) -> dict | None:
    """The easiest open, unsolved problem on this topic's pattern: shown in the topic's lessons,
    where you'll see it, rather than only on a separate page."""
    p = next_on(db, [topic_id], reach)
    return as_dict(p, reach) if p else None


def pick(db: Session, topic_ids: list[str], reach: dict[str, int],
         when: datetime | None = None) -> tuple[LeetCodeProblem | None, bool]:
    """A session's problem, from one query: the re-solve due longest, else the easiest open,
    unsolved problem on one of `topic_ids` (free ones first), else the easiest open one anywhere.
    Returns (problem, is_a_resolve)."""
    when = when or datetime.now(UTC)
    problems = list(db.scalars(select(LeetCodeProblem).order_by(LeetCodeProblem.order_index)))
    due = [p for p in problems if p.status == "solved" and p.due and scheduler._as_utc(p.due) <= when]
    if due:
        return min(due, key=lambda p: scheduler._as_utc(p.due)), True
    todo = [p for p in problems if p.status == "todo" and is_unlocked(p, reach)]
    here = [p for p in todo if p.topic_id in topic_ids]
    if here:
        return min(here, key=lambda p: (p.premium, ORDER[p.difficulty], p.order_index)), False
    return min(todo, key=lambda p: (ORDER[p.difficulty], p.premium, p.order_index), default=None), False


def due_resolves(db: Session, when: datetime | None = None) -> list[LeetCodeProblem]:
    when = when or datetime.now(UTC)
    return list(db.scalars(select(LeetCodeProblem).where(LeetCodeProblem.status == "solved", LeetCodeProblem.due <= when)
                           .order_by(LeetCodeProblem.due)))


def submit_solution(db: Session, slug: str, code: str, minutes: int | None, used_help: bool) -> dict:
    p = db.get(LeetCodeProblem, slug)
    if p is None:
        raise ValueError(f"Unknown problem {slug}")
    prompt = (f"Problem: {p.title} ({p.difficulty}, pattern: {p.pattern}) - {url(p)}\n"
              f"Time taken: {minutes or '?'} minutes. Looked at hints or solutions: {'yes' if used_help else 'no'}.\n\n"
              f"Learner's solution:\n```\n{code[:20000]}\n```")
    review = llm.structured("code_review", prompts.LEETCODE_REVIEWER, prompt, GradeResult, max_tokens=4000)
    score = max(0.0, min(1.0, review.score))
    rating = scheduler.rating_for(score, confidence=3, hints_used=1 if used_help else 0, assisted=False, slow=False)
    card = Card.from_dict(p.card) if p.card else Card()
    card, _ = scheduler._scheduler.review_card(card, rating, datetime.now(UTC))
    p.card = card.to_dict()
    p.due = card.due
    p.status = "solved"
    p.solution = code
    p.solved_at = datetime.now(UTC)
    p.review = review.model_dump()
    sub = LeetCodeSubmission(slug=slug, code=code, minutes=minutes, used_help=used_help, review=p.review,
                             submitted_at=p.solved_at)
    db.add(sub)
    if p.topic_id:
        ev = mastery.attempt_evidence(score, hints_used=1 if used_help else 0, context="practice", kind="code")
        mastery.record_direct(db, p.topic_id, 3, ev, gates=gates.up_to(load_graph(db), p.topic_id, 3))
    db.flush()
    return {"review": p.review, "next_resolve": card.due.isoformat(), "submission_id": sub.id}


def submissions(db: Session, slug: str) -> list[dict]:
    """Every solution you've submitted for this problem, newest first, each with its review."""
    rows = db.scalars(select(LeetCodeSubmission).where(LeetCodeSubmission.slug == slug)
                      .order_by(LeetCodeSubmission.submitted_at.desc(), LeetCodeSubmission.id.desc()))
    return [{"id": r.id, "code": r.code, "minutes": r.minutes, "used_help": r.used_help, "review": r.review,
             "submitted_at": scheduler._as_utc(r.submitted_at).isoformat()} for r in rows]
