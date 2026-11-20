"""LeetCode practice: NeetCode 150 mapped to DSA topics, with spaced re-solving.

Problems for a pattern unlock once you can explain the pattern (edge >= 2 on its topic).
Solving one sends your code to Claude for review; the review score is evidence of applying
the pattern (L3), and the problem enters FSRS so you re-solve it from scratch later.
"""

from datetime import UTC, datetime
from pathlib import Path

import yaml
from fsrs import Card
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import LeetCodeProblem
from swe_tutor.engine import mastery, scheduler
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import GradeResult

UNLOCK_EDGE = 2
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


def as_dict(p: LeetCodeProblem, edges: dict[str, int]) -> dict:
    return {
        "slug": p.slug, "title": p.title, "difficulty": p.difficulty, "pattern": p.pattern, "topic_id": p.topic_id,
        "premium": p.premium, "status": p.status, "url": url(p), "review": p.review,
        "unlocked": edges.get(p.topic_id or "", 0) >= UNLOCK_EDGE,
        "due": scheduler._as_utc(p.due).isoformat() if p.due else None,
        "solved_at": p.solved_at.isoformat() if p.solved_at else None,
    }


def recommended(db: Session, edges: dict[str, int], limit: int = 5) -> list[LeetCodeProblem]:
    """Unsolved problems whose pattern you're ready for, easiest first within list order."""
    order = {"Easy": 0, "Medium": 1, "Hard": 2}
    todo = [p for p in db.scalars(select(LeetCodeProblem).where(LeetCodeProblem.status == "todo"))
            if edges.get(p.topic_id or "", 0) >= UNLOCK_EDGE]
    todo.sort(key=lambda p: (order[p.difficulty], p.premium, p.order_index))
    return todo[:limit]


def for_topic(db: Session, topic_id: str, edges: dict[str, int]) -> dict | None:
    """The easiest unsolved problem on this topic's pattern, once it's unlocked: shown in the
    topic's lessons, where you'll see it, rather than only on a separate page."""
    if edges.get(topic_id, 0) < UNLOCK_EDGE:
        return None
    order = {"Easy": 0, "Medium": 1, "Hard": 2}
    todo = list(db.scalars(select(LeetCodeProblem).where(LeetCodeProblem.status == "todo",
                                                         LeetCodeProblem.topic_id == topic_id)))
    todo.sort(key=lambda p: (p.premium, order[p.difficulty], p.order_index))
    return as_dict(todo[0], edges) if todo else None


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
    if p.topic_id:
        ev = mastery.attempt_evidence(score, hints_used=1 if used_help else 0, context="practice")
        mastery.record_direct(db, p.topic_id, 3, ev)
    db.flush()
    return {"review": p.review, "next_resolve": card.due.isoformat()}
