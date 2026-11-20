"""Key terms: a design question's building blocks, checked before you're asked to piece them together.

A system design question leans on words you may not know yet: "a rate limiter for a public API"
needs token buckets, 429 responses and a counter shared across servers; Hexa's order-entry agent
needs RFQs, ERPs and review queues. The ladder (engine/ladder.py) teaches *how* to answer a
section; key terms teach *what the question is about*.

**One catalogue for every drill** (the `key_terms` table). A term is one idea with one id, a name,
a card (what it is, why it matters, a small example) and aliases (other ids for the same idea).
General terms ship with the app (`curriculum/interview/key-terms.yaml`, source `builtin`); a
profile file adds the terms only its business has (source `profile`), points at catalogue terms by
id, and can give a term a `note` about how it shows up there. So a term got in one drill is got in
all of them: getting rate limiting right in a Telemachus drill means a Hexa question that needs it
goes straight to the design.

- A check question is a role-knowledge question with `interview.term: <id>`; the import stores the
  term (resolved to its catalogue id) and the profile's note on it (`Item.data["interview"]["term"]`).
- A design question lists the terms it leans on in `interview.needs`.

In a drill, before a design unit (below the ladder's top rung), each term it needs that you haven't
got yet is checked first, its card shown above the question. A term is got once any of its checks,
in any profile, is marked right (`mastery.CORRECT_SCORE`). A missed term is checked again with
another of its questions (this profile's first, then any other's), and the design unit waits. When
a term has no check left to ask in this drill, the unit goes ahead with the cards beside it.
"""

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.engine.mastery import CORRECT_SCORE

if TYPE_CHECKING:
    from swe_tutor.db.models import Item

# At most this many terms are checked before one unit; the rest come before its next unit.
AT_ONCE = 3
# The general terms that ship with the app, in curriculum/interview/.
CATALOGUE_FILE = "key-terms.yaml"
SOURCES = ("builtin", "profile", "written", "mistakes")


# ---------------------------------------------------------------- the catalogue


@dataclass
class Catalogue:
    """The key terms by id, and every id or alias resolved to its term's id."""

    terms: dict[str, dict[str, Any]] = field(default_factory=dict)
    names: dict[str, str] = field(default_factory=dict)

    def resolve(self, term_id: str) -> str:
        """A term's catalogue id (an unknown id stands for itself)."""
        return self.names.get(term_id, term_id)

    def ids_for(self, wanted: list[str]) -> list[str]:
        """Every id and alias that names one of these terms."""
        want = {self.resolve(t) for t in wanted}
        return sorted({n for n, c in self.names.items() if c in want} | want)


def catalogue(db: Session) -> Catalogue:
    """The whole catalogue (one query; it's a few hundred rows at most)."""
    from swe_tutor.db.models import KeyTerm

    out = Catalogue()
    for row in db.scalars(select(KeyTerm)):
        out.terms[row.id] = {
            "id": row.id,
            "name": row.name,
            "card": row.card,
            "topic_id": row.topic_id,
            "source": row.source,
            "application_id": row.application_id,
        }
        for alias in row.aliases or []:
            out.names.setdefault(alias, row.id)
    for tid in out.terms:
        out.names[tid] = tid  # (an id always names itself, even if another term lists it as an alias)
    return out


@dataclass
class Added:
    """A file's key terms after adding them to the catalogue: each id it used, resolved, with the
    file's note; and what went wrong."""

    terms: dict[str, dict[str, str]] = field(default_factory=dict)
    errors: list[tuple[str, str]] = field(default_factory=list)
    warnings: list[tuple[str, str]] = field(default_factory=list)


def add_terms(
    db: Session,
    raw: list[dict[str, Any]],
    source: str,
    application_id: int | None = None,
    topics: set[str] | None = None,
) -> Added:
    """Add a file's key terms to the catalogue and resolve the ids it uses. Each entry is one of:

    - a new term: `{id, name, card}` (optional `topic_id`, `aliases`);
    - a catalogue term this file has something to say about: `{id, note}` (`id` may be an alias);
    - its own name for a catalogue term: `{id, same_as: <catalogue id>}` (the id becomes an alias).

    A term this source added before is updated; a term someone else added keeps its card (the
    file's card is ignored, with a warning: put what's particular to it in `note`)."""
    from swe_tutor.db.models import KeyTerm

    out = Added()
    cat = catalogue(db)
    for i, t in enumerate(raw):
        tid = " ".join(str(t.get("id") or "").split())
        where = f"key_terms[{tid or i}]"
        if not tid:
            out.errors.append((where, "needs an id"))
            continue
        name, card = " ".join(str(t.get("name") or "").split())[:160], str(t.get("card") or "").strip()[:3000]
        note = str(t.get("note") or "").strip()[:1500]
        same_as = str(t.get("same_as") or "").strip()
        topic = t.get("topic_id") or None
        if topic and topics is not None and topic not in topics:
            out.warnings.append((where, f"unknown topic '{topic}', left out"))
            topic = None
        if same_as:
            target = cat.resolve(same_as)
            if target not in cat.terms:
                out.errors.append((where, f"same_as '{same_as}' isn't in the catalogue"))
                continue
            row = db.get(KeyTerm, target)
            if tid != target and tid not in (row.aliases or []) and tid not in cat.terms:
                row.aliases = [*(row.aliases or []), tid]
                cat.names[tid] = target
            canonical = target
        elif (canonical := cat.resolve(tid)) in cat.terms:
            row = db.get(KeyTerm, canonical)
            mine = row.source == source and row.application_id == application_id
            if mine and name and card:
                row.name, row.card = name, card
                row.topic_id = topic or row.topic_id
                new = [
                    a
                    for a in (str(x) for x in t.get("aliases") or [])
                    if a and cat.names.get(a, canonical) == canonical
                ]
                if set(new) - set(row.aliases or []):
                    row.aliases = list(dict.fromkeys([*(row.aliases or []), *new]))
                    cat.names.update({a: canonical for a in new})
            elif card and card != row.card:
                out.warnings.append(
                    (
                        where,
                        f"is already in the catalogue ({row.source}); its card there is kept. "
                        "Put what's particular to this profile in `note`",
                    )
                )
        else:
            if not name or not card:
                out.errors.append((where, "isn't in the catalogue, so it needs a name and a card"))
                continue
            aliases = [a for a in (str(x) for x in t.get("aliases") or []) if a and a not in cat.names]
            db.add(
                KeyTerm(
                    id=tid,
                    name=name,
                    card=card,
                    aliases=aliases,
                    topic_id=topic,
                    source=source,
                    application_id=application_id,
                )
            )
            db.flush()
            cat.terms[tid] = {
                "id": tid,
                "name": name,
                "card": card,
                "topic_id": topic,
                "source": source,
                "application_id": application_id,
            }
            cat.names.update({tid: tid, **{a: tid for a in aliases}})
            canonical = tid
        term = cat.terms[canonical]
        out.terms[tid] = {
            "id": canonical,
            "name": term["name"],
            "card": term["card"],
            **({"note": note} if note else {}),
        }
    # Every other catalogue term can be used by id too (needs, checks), without a note.
    for alias, canonical in cat.names.items():
        if alias not in out.terms and canonical in cat.terms:
            term = cat.terms[canonical]
            out.terms[alias] = {"id": canonical, "name": term["name"], "card": term["card"]}
    return out


def load_builtin(db: Session, path: Path, topics: set[str] | None = None) -> Added:
    """The general terms that ship with the app (curriculum/interview/key-terms.yaml)."""
    if not path.is_file():
        return Added()
    try:
        raw = (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("key_terms") or []
    except yaml.YAMLError as e:
        return Added(errors=[("file", f"isn't valid YAML: {e}")])
    if not isinstance(raw, list):
        return Added(errors=[("file", "needs a top-level 'key_terms' list")])
    return add_terms(db, [t for t in raw if isinstance(t, dict)], "builtin", topics=topics)


def resolver(db: Session) -> dict[str, dict[str, str]]:
    """Every id and alias in the catalogue, resolved to its term: {id, name, card}."""
    cat = catalogue(db)
    return {
        n: {"id": c, "name": cat.terms[c]["name"], "card": cat.terms[c]["card"]}
        for n, c in cat.names.items()
        if c in cat.terms
    }


def checked_ids(db: Session) -> set[str]:
    """The catalogue ids that have a check question somewhere: any profile, or the app's own (a
    builtin term always has: its checks ship in curriculum/interview/practice/key-terms.yaml)."""
    from swe_tutor.db.models import Item

    cat = catalogue(db)
    rows = db.scalars(
        select(Item.data[("interview", "term", "id")].as_string())
        .where(Item.retired.is_(False), Item.data[("interview", "term", "id")].as_string().is_not(None))
        .distinct()
    )
    return {cat.resolve(t) for t in rows if t} | {t for t, v in cat.terms.items() if v["source"] == "builtin"}


_NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")


def _numbers(text: str) -> set[str]:
    """The numbers of two or more digits in a text, written alike (3,400 and 3400); single digits
    are too common to tell anything."""
    found = (m.replace(",", "") for m in _NUMBER.findall(text or ""))
    return {n for n in found if len(n.replace(".", "")) >= 2}


def giveaway(shown: str, question: dict[str, Any]) -> list[str]:
    """The numbers in a check question's answer that its card (and note) already shows: the
    question repeats the card's worked example, so it's answered by copying. A check uses other
    numbers than the card's example. Recalling a fact the card taught (429 for "too many
    requests") is what a check is for, so one number with none of the card's in the question is
    fine."""
    if question.get("kind") == "mcq":
        choices, i = question.get("choices") or [], question.get("answer_index", -1)
        answer = str(choices[i]) if isinstance(i, int) and 0 <= i < len(choices) else ""
    else:
        points = (question.get("interview") or {}).get("points") or []
        answer = " ".join(str(p.get("point") if isinstance(p, dict) else p) for p in points)
    card, asked = _numbers(shown), _numbers(str(question.get("prompt") or ""))
    given = (_numbers(answer) & card) - asked
    return sorted(given) if given and (asked & card or len(given) > 1) else []


# ---------------------------------------------------------------- questions


def needs(item: "Item") -> list[str]:
    """The key terms a question leans on (ids as written, in order)."""
    return [str(t) for t in (item.data.get("interview") or {}).get("needs") or [] if t]


def term_of(item: "Item") -> dict[str, str] | None:
    """The key term a check question checks: {id, name, card, note?}, or None."""
    term = (item.data.get("interview") or {}).get("term")
    return term if isinstance(term, dict) and term.get("id") else None


def checks(db: Session, wanted: list[str], cat: Catalogue | None = None) -> dict[str, list["Item"]]:
    """Every check question, in any profile, for these terms, by catalogue id, oldest first."""
    from swe_tutor.db.models import Item

    cat = cat or catalogue(db)
    names = cat.ids_for(wanted)
    out: dict[str, list[Item]] = {}
    if not names:
        return out
    rows = db.scalars(
        select(Item)
        .where(
            Item.retired.is_(False),
            Item.application_id.is_not(None),
            Item.data[("interview", "term", "id")].as_string().in_(names),
        )
        .order_by(Item.id)
    )
    for item in rows:
        if (term := term_of(item)) is not None:
            out.setdefault(cat.resolve(term["id"]), []).append(item)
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
    """The checks to ask before `items` (one design unit of `owner_id`'s), for terms not got yet in
    any drill. `exclude`: questions this drill has used or queued; `held`: those still waiting to be
    answered in it."""
    wanted = list(dict.fromkeys(t for i in items for t in needs(i)))
    if not wanted:
        return Gate()
    cat = catalogue(db)
    wanted = list(dict.fromkeys(cat.resolve(t) for t in wanted))
    by_term = checks(db, wanted, cat)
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
            # This profile's own question first, then one you haven't tried, then the oldest.
            out.ask.append(min(fresh, key=lambda i: (i.application_id != owner_id, i.id in marks, i.id)))
    if out.ask:
        out.hold = False
    return out


def _card(cat: Catalogue, term_id: str, fallback: dict[str, str] | None = None) -> dict[str, str]:
    term = cat.terms.get(cat.resolve(term_id)) or fallback or {}
    return {"id": cat.resolve(term_id), "name": term.get("name") or term_id, "card": term.get("card") or ""}


def cards(db: Session, item: "Item") -> list[dict[str, Any]]:
    """The cards for a design question's key terms (with this profile's notes), and whether you've
    got each: shown beside it."""
    wanted = needs(item)
    if not wanted:
        return []
    cat = catalogue(db)
    wanted = list(dict.fromkeys(cat.resolve(t) for t in wanted))
    by_term = checks(db, wanted, cat)
    marks = _marks(db, [i.id for t in wanted for i in by_term.get(t, [])])
    out = []
    for t in wanted:
        qs = by_term.get(t) or []
        if not qs and t not in cat.terms:
            continue
        # This profile's note on the term: on the question, else on one of its own checks.
        notes = (item.data.get("interview") or {}).get("term_notes") or {}
        mine = next((term_of(i) for i in qs if i.application_id == item.application_id), None) or {}
        out.append(
            {
                **_card(cat, t, term_of(qs[0]) if qs else None),
                "note": notes.get(t) or mine.get("note") or "",
                "got": any(marks.get(i.id, 0.0) >= CORRECT_SCORE for i in qs),
            }
        )
    return out


def card_for(db: Session, item: "Item") -> dict[str, Any] | None:
    """The card above a check question: its term, the profile's note, and whether you'd got it (in
    any drill) before this question."""
    term = term_of(item)
    if term is None:
        return None
    cat = catalogue(db)
    tid = cat.resolve(term["id"])
    qs = checks(db, [tid], cat).get(tid) or [item]
    marks = _marks(db, [i.id for i in qs])
    return {
        **_card(cat, tid, term),
        "note": term.get("note") or "",
        "got": any(s >= CORRECT_SCORE for s in marks.values()),
    }
