"""Key terms: a design question's building blocks, checked before you're asked to piece them together.

A system design question leans on words you may not know yet: "a rate limiter for a public API"
needs token buckets, 429 responses and a counter shared across servers; Hexa's order-entry agent
needs RFQs, ERPs and three-way matches. The ladder (engine/ladder.py) teaches *how* to answer a
section; key terms teach *what the question is about*.

They're written with the questions, outside the app (docs/INTERVIEWS.md, "Key terms"):

- a profile file (or a practice file in curriculum/interview/practice/) lists `key_terms`, each an
  id, a name and a short card (what it is, why it matters here, a small example);
- a check question is a role-knowledge question with `interview.term: <id>`; the import stores the
  term's name and card on it (`Item.data["interview"]["term"]`);
- a design question lists the terms it leans on in `interview.needs`.

In a drill, before a design unit (below the ladder's top rung), each term it needs that you haven't
got right yet is checked first, its card shown above the question. A term is got once any of its
checks is marked right (`mastery.CORRECT_SCORE`). A missed term is checked again with another of
its questions, and the design unit waits. When a term has no check left to ask in this drill, the
unit goes ahead with the cards shown beside it.

Everything belongs to the questions' owner (an application, a past-work entry or the built-in
practice entry), so the same term in two profiles is two terms.
"""

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.engine.mastery import CORRECT_SCORE

if TYPE_CHECKING:
    from swe_tutor.db.models import Item

# At most this many terms are checked before one unit; the rest come before its next unit.
AT_ONCE = 3


def needs(item: "Item") -> list[str]:
    """The key terms a question leans on (ids, in order)."""
    return [str(t) for t in (item.data.get("interview") or {}).get("needs") or [] if t]


def term_of(item: "Item") -> dict[str, str] | None:
    """The key term a check question checks: {id, name, card}, or None."""
    term = (item.data.get("interview") or {}).get("term")
    return term if isinstance(term, dict) and term.get("id") else None


def checks(db: Session, owner_id: int) -> dict[str, list["Item"]]:
    """Each key term's check questions for an owner, oldest first."""
    from swe_tutor.db.models import Item

    out: dict[str, list[Item]] = {}
    rows = db.scalars(
        select(Item)
        .where(
            Item.application_id == owner_id,
            Item.retired.is_(False),
            Item.data[("interview", "term", "id")].as_string().is_not(None),
        )
        .order_by(Item.id)
    )
    for item in rows:
        if (term := term_of(item)) is not None:
            out.setdefault(term["id"], []).append(item)
    return out


def _marks(db: Session, ids: list[int]) -> dict[int, float]:
    """Each check's best mark so far (answered ones only)."""
    from swe_tutor.db.models import Attempt

    best: dict[int, float] = {}
    for item_id, score in db.execute(select(Attempt.item_id, Attempt.score).where(Attempt.item_id.in_(ids or [-1]))):
        best[item_id] = max(best.get(item_id, 0.0), float(score))
    return best


@dataclass
class Gate:
    """What comes before a design unit: `ask` these checks first, `hold` it (checks for its terms
    are already waiting in the drill), or go ahead (neither)."""

    ask: list["Item"] = field(default_factory=list)
    hold: bool = False


def gate(db: Session, owner_id: int, items: list["Item"], exclude: set[int], held: set[int]) -> Gate:
    """The checks to ask before `items` (one design unit), for terms not got yet. `exclude`: questions
    this drill has used or queued; `held`: those still waiting to be answered in it."""
    wanted = list(dict.fromkeys(t for i in items for t in needs(i)))
    if not wanted:
        return Gate()
    by_term = checks(db, owner_id)
    marks = _marks(db, [i.id for qs in by_term.values() for i in qs])
    out = Gate()
    for term in wanted:
        qs = by_term.get(term) or []
        if not qs or any(marks.get(i.id, 0.0) >= CORRECT_SCORE for i in qs):
            continue
        if any(i.id in held for i in qs):
            out.hold = True
            continue
        fresh = [i for i in qs if i.id not in exclude]
        if fresh and len(out.ask) < AT_ONCE:
            # A question you haven't tried before one you have.
            out.ask.append(min(fresh, key=lambda i: (i.id in marks, i.id)))
    if out.ask:
        out.hold = False
    return out


def cards(db: Session, item: "Item") -> list[dict[str, Any]]:
    """The cards for a design question's key terms, and whether you've got each: shown beside it."""
    wanted = needs(item)
    if not wanted or item.application_id is None:
        return []
    by_term = checks(db, item.application_id)
    marks = _marks(db, [i.id for t in wanted for i in by_term.get(t, [])])
    out = []
    for t in wanted:
        qs = by_term.get(t) or []
        if not qs:
            continue
        term = term_of(qs[0]) or {}
        out.append(
            {
                "id": t,
                "name": term.get("name") or t,
                "card": term.get("card") or "",
                "got": any(marks.get(i.id, 0.0) >= CORRECT_SCORE for i in qs),
            }
        )
    return out


def card_for(db: Session, item: "Item") -> dict[str, Any] | None:
    """The card above a check question: its term, and whether you'd got it before this question."""
    term = term_of(item)
    if term is None or item.application_id is None:
        return None
    qs = checks(db, item.application_id).get(term["id"]) or [item]
    marks = _marks(db, [i.id for i in qs])
    return {
        "id": term["id"],
        "name": term.get("name") or term["id"],
        "card": term.get("card") or "",
        "got": any(s >= CORRECT_SCORE for s in marks.values()),
    }
