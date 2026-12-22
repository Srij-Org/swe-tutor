"""An audit of Claude's marking of written answers, done in a Claude Code session (no API credit).

The learner's short answers are right far less often than anything else, and checklist marking
agrees with people only moderately (grade.rubric_score). Before changing the rules, look: export
recent marked answers (`export_rows`), have a Claude Code session re-judge each rubric point and
say whether the verdict was fair (the `grading-audit` skill), then `summarise` how often the stored
judgements agree and what each candidate scoring rule would make of the audit and of every
answer's stored points. `near_misses` and `mark_again` give past answers just short of right a second
mark, to compare with the first. Nothing here writes the database.
"""

from collections import Counter
from collections.abc import Callable
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item
from swe_tutor.engine.mastery import CORRECT_SCORE
from swe_tutor.llm import grade
from swe_tutor.llm.grade import MISCONCEPTION_CAP, POINT_CREDIT, is_optional

# The kinds Claude marks point by point.
AUDITED_KINDS = ("short", "scenario", "design", "review_diff", "impact", "critique", "argue")
VERDICTS = ("fair", "too_strict", "too_lenient")


def _required(points: list[dict]) -> list[str]:
    return [p["met"] for p in points if p.get("asked", True) and not is_optional(p.get("point", ""))]


def _capped(score: float, misconception: bool) -> float:
    return min(score, MISCONCEPTION_CAP) if misconception else score


def _mean(credit: dict[str, float]) -> Callable[[list[str], bool], float]:
    def rule(met: list[str], misconception: bool) -> float:
        return _capped(sum(credit[m] for m in met) / len(met), misconception) if met else 0.0

    return rule


def _one_partly(met: list[str], misconception: bool) -> float:
    """Right with every point met and at most one only partly: wording shouldn't cost a recall."""
    score = _mean(POINT_CREDIT)(met, misconception)
    if met and "no" not in met and met.count("partly") <= 1 and not misconception:
        return max(score, CORRECT_SCORE)
    return score


# Candidate rules: what a stored list of point judgements would score under each.
RULES: dict[str, Callable[[list[str], bool], float]] = {
    "current (mostly = 0.85, partly = 0.5)": _mean(POINT_CREDIT),
    "partly = 0.6": _mean({**POINT_CREDIT, "partly": 0.6}),
    "no miss, at most one partly": _one_partly,
}


def export_rows(db: Session, last: int = 40) -> list[dict[str, Any]]:
    """The `last` most recent answers Claude marked point by point, plus every disputed one; not
    interview, codebase or discounted answers. Each row leaves the session's judgement to fill in."""
    q = (
        select(Attempt, Item)
        .join(Item, Item.id == Attempt.item_id)
        .where(
            Attempt.graded_by == "claude",
            Item.kind.in_(AUDITED_KINDS),
            Attempt.context != "interview",
            Attempt.discounted.is_(False),
            Item.repo_id.is_(None),
            Item.application_id.is_(None),
        )
        .order_by(Attempt.created_at.desc(), Attempt.id.desc())
    )
    pairs = db.execute(q).all()
    chosen = pairs[:last] + [(a, i) for a, i in pairs[last:] if a.disputed]
    rows = []
    for a, i in chosen:
        fb = a.feedback or {}
        rows.append(
            {
                "attempt_id": a.id,
                "item_id": i.id,
                "topic_id": i.topic_id,
                "level": i.level,
                "kind": i.kind,
                "context": a.context,
                "prompt": i.prompt,
                "rubric": (i.data or {}).get("rubric", []),
                "reference_answer": (i.data or {}).get("reference_answer", ""),
                "answer": (a.response or {}).get("text", ""),
                "points": fb.get("points", []),
                "misconceptions": fb.get("misconceptions", []),
                "score": a.score,
                "disputed": a.disputed,
                # Filled in by the auditing session:
                "judged": False,
                "met": [],
                "rubric_fits": None,
                "verdict": "",
                "why": "",
            }
        )
    return rows


def near_misses(db: Session, since: datetime | None = None) -> list[Attempt]:
    """Past answers marked once and just short of right, in the kinds and contexts marked twice now
    (a disputed one has had its second mark)."""
    q = select(Attempt).join(Item, Item.id == Attempt.item_id).where(
        Attempt.graded_by == "claude", Attempt.context.not_in(("pretest", "interview", "lesson_help")),
        Attempt.disputed.is_(False), Attempt.discounted.is_(False), Item.kind.not_in(grade.IN_PARTS))
    if since:
        q = q.where(Attempt.created_at >= since)
    return [a for a in db.scalars(q.order_by(Attempt.id)) if grade.near_miss(a.score) and "marks" not in (a.feedback or {})]


def mark_again(a: Attempt) -> dict[str, Any]:
    """A past answer's second mark: a fresh reading that isn't told what the first one gave."""
    second = grade.grade_with_claude(a.item, a.response, deep=True)
    return {"id": a.id, "first": a.score, "second": second.score, "feedback": second.feedback}


def history_points(db: Session) -> list[tuple[list[str], bool]]:
    """Every stored point-by-point judgement (required points, any misconception), for simulating rules."""
    out = []
    for a in db.scalars(
        select(Attempt)
        .join(Item, Item.id == Attempt.item_id)
        .where(Attempt.graded_by == "claude", Item.kind.in_(AUDITED_KINDS), Attempt.discounted.is_(False))
    ):
        met = _required((a.feedback or {}).get("points", []))
        if met:
            out.append((met, bool((a.feedback or {}).get("misconceptions"))))
    return out


def summarise(report: list[dict[str, Any]], history: list[tuple[list[str], bool]]) -> str:
    """The audit as Markdown: verdicts, point agreement, and each rule on the audit and on history."""
    done = [r for r in report if r.get("judged")]
    lines = [f"# Grading audit: {len(done)} of {len(report)} answers judged", ""]
    if not done:
        return "\n".join(lines + ["Nothing judged yet."]) + "\n"
    verdicts = Counter(r["verdict"] for r in done)
    lines += ["| Verdict | Answers |", "|---|---|"] + [f"| {v} | {verdicts[v]} |" for v in VERDICTS] + [""]
    stored = [p["met"] for r in done for p in r["points"] if not is_optional(p.get("point", ""))]
    judged = [m for r in done for m in r["met"]]
    pairs = list(zip(stored, judged, strict=False))
    same = sum(s == j for s, j in pairs)
    lines += [
        f"Point judgements agreeing with the session's: {same} of {len(pairs)}.",
        f"Rubrics that didn't ask what the question asked: {sum(r.get('rubric_fits') is False for r in done)}.",
        "",
    ]
    lines += [
        "| Rule | Right on the audit (session's judgements) | Agrees with the session's verdict | Right in history |",
        "|---|---|---|---|",
    ]
    for name, rule in RULES.items():
        right = [rule(r["met"], bool(r["misconceptions"])) >= CORRECT_SCORE for r in done]
        # What the session says the answer deserved: right if marked too strictly, wrong if too
        # leniently, as marked if fair.
        deserved = [r["verdict"] == "too_strict" or (r["verdict"] == "fair" and r["score"] >= CORRECT_SCORE)
                    for r in done]
        agree = sum(a == b for a, b in zip(right, deserved, strict=True))
        hist = sum(rule(m, c) >= CORRECT_SCORE for m, c in history)
        lines.append(f"| {name} | {sum(right)} of {len(done)} | {agree} of {len(done)} | {hist} of {len(history)} |")
    lines += ["", "## Too strict", ""] + [
        f"- #{r['attempt_id']} {r['topic_id']} L{r['level']} {r['kind']}: {r['why']}"
        for r in done
        if r["verdict"] == "too_strict"
    ]
    lines += ["", "## Too lenient", ""] + [
        f"- #{r['attempt_id']} {r['topic_id']} L{r['level']} {r['kind']}: {r['why']}"
        for r in done
        if r["verdict"] == "too_lenient"
    ]
    return "\n".join(lines) + "\n"
