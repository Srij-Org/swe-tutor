"""Notes in your own words on a topic and level, usually written right after a mistake.

Explaining an error in your own words beats rereading the correction (self-explanation,
Bisra et al., 2018; Metcalfe, 2017), and notes help most when they're retrieved rather than
reread, so a note is: prompted by the points you missed, checked for accuracy by Claude (a wrong
point in your own words sticks too), kept out of sight while you answer (opening it counts as a
hint) and shown back right after you answer a question on that topic and level.
"""

import re
from datetime import UTC, datetime
from functools import partial
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.base import session_scope
from swe_tutor.db.models import Attempt, Item, LearnerNote

PROMPTS = 3  # at most this many "in your words" prompts after a mistake


def notes_for(db: Session, topic_id: str, up_to_level: int | None = None, archived: bool = False) -> list[LearnerNote]:
    """Your notes on a topic (up to a level), lowest level first, newest first within a level."""
    q = select(LearnerNote).where(LearnerNote.topic_id == topic_id, LearnerNote.archived.is_(archived))
    if up_to_level is not None:
        q = q.where(LearnerNote.level <= up_to_level)
    return list(db.scalars(q.order_by(LearnerNote.level, LearnerNote.created_at.desc())))


def latest_for(db: Session, topic_id: str, level: int) -> LearnerNote | None:
    """Your newest note at (topic, level), else below it."""
    notes = notes_for(db, topic_id, level)
    return max(notes, key=lambda n: (n.level, n.created_at), default=None)


_STOP = {"a", "an", "the", "of", "and", "or", "in", "on", "to", "for", "vs", "versus", "with"}


def _idea_words(item: Item) -> list[set[str]]:
    words = []
    for c in item.data.get("concepts", []):
        ws = {w.rstrip("s") for w in re.findall(r"[a-z0-9]+", c.get("name", "").lower())} - _STOP
        if ws:
            words.append(ws)
    return words


def same_idea(a: Item, b: Item) -> bool:
    """Whether two questions test the same idea: a concept of one is named (nearly) like a concept
    of the other ("Workspace search" and "Workspace-wide search")."""
    return any(len(x & y) / len(x | y) >= 0.5 for x in _idea_words(a) for y in _idea_words(b))


def for_question(db: Session, item: Item, part: str = "") -> tuple[LearnerNote | None, str]:
    """The note to show after answering `item`, and why it was picked: one written on this
    question ("question"), on the lesson part it checks ("part") or on the same idea ("idea"),
    else your newest at the level ("latest"). An unrelated note shown as "your note on this"
    teaches you to skip the card."""
    notes = notes_for(db, item.topic_id, item.level)
    if not notes:
        return None, ""
    newest_first = sorted(notes, key=lambda n: (n.level, n.created_at), reverse=True)
    for n in newest_first:
        if n.item_id == item.id:
            return n, "question"
    if part:
        for n in newest_first:
            if n.part == part:
                return n, "part"
    for n in newest_first:
        source = db.get(Item, n.item_id) if n.item_id else None
        if source is not None and same_idea(source, item):
            return n, "idea"
    return newest_first[0], "latest"


def _first_sentence(text: str) -> str:
    text = " ".join(text.split())
    return re.split(r"(?<=[.!?])\s", text, maxsplit=1)[0][:200] if text else ""


def note_prompts(attempt: Attempt) -> list[str]:
    """What to put in your own words after this answer: the rubric points you missed (or only
    partly made), else the key idea of the explanation."""
    f = attempt.feedback or {}
    missed = [p["point"] for p in f.get("points", []) if p.get("met") != "yes"]
    if missed:
        return missed[:PROMPTS]
    key = _first_sentence(f.get("explanation") or attempt.item.data.get("explanation", ""))
    return [key] if key else []


def as_dict(db: Session, note: LearnerNote, checking: bool | None = None) -> dict[str, Any]:
    """`checking` is whether its check is on its way, for a caller that asked before reading the note
    (`being_checked`): asked after, a check that has just landed looks like one that never ran."""
    if checking is None:
        checking = being_checked(note.id)
    item = db.get(Item, note.item_id) if note.item_id else None
    return {"id": note.id, "topic_id": note.topic_id, "level": note.level, "text": note.text, "part": note.part,
            "attempt_id": note.attempt_id, "item_id": note.item_id, "question": item.prompt[:300] if item else "",
            "check": note.check, "checking": note.check is None and checking,
            "archived": note.archived, "created_at": note.created_at.isoformat(),
            "updated_at": note.updated_at.isoformat()}


def create(db: Session, topic_id: str, level: int, text: str, attempt_id: int | None = None,
           part: str = "") -> LearnerNote:
    attempt = db.get(Attempt, attempt_id) if attempt_id else None
    note = LearnerNote(topic_id=topic_id, level=level, text=text.strip(), attempt_id=attempt_id,
                       item_id=attempt.item_id if attempt else None, part=part.strip())
    db.add(note)
    db.flush()
    return note


def update(db: Session, note: LearnerNote, text: str | None = None, archived: bool | None = None) -> bool:
    """Returns whether the text changed (so it needs checking again)."""
    changed = text is not None and text.strip() != note.text
    if changed:
        note.text, note.check = text.strip(), None
    if archived is not None:
        note.archived = archived
    note.updated_at = datetime.now(UTC)
    db.flush()
    return changed


def _check_key(note_id: int) -> tuple[str, int]:
    return ("note-check", note_id)


def check_later(note_id: int) -> None:
    """Queue Claude's accuracy check (written ahead by the preparation workers)."""
    from swe_tutor.engine import prepare

    prepare.preparer.submit(_check_key(note_id), partial(check, note_id), prepare.PRIORITY_SESSION)


def being_checked(note_id: int) -> bool:
    """Whether a check is queued or running. Without an API key or credits none is, and a check that
    failed isn't tried again by itself: the page offers it (`check_now`)."""
    from swe_tutor.engine import prepare

    return prepare.preparer.pending(_check_key(note_id))


def check_now(db: Session, note: LearnerNote) -> None:
    """Check it in this request, so why it can't be checked (no credits, say) reaches the page. Takes
    over a check that's queued and waits for one that's running, so it's never paid for twice."""
    from swe_tutor.engine import prepare

    note_id = note.id
    db.commit()  # nothing held open during a Claude call
    prepare.preparer.wait_for(_check_key(note_id))
    db.refresh(note)
    if note.check is None:
        db.commit()
        check(note_id)
        db.refresh(note)


def check(note_id: int) -> None:
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import prompts
    from swe_tutor.llm.client import llm
    from swe_tutor.llm.schemas import NoteCheck

    with session_scope() as db:
        note = db.get(LearnerNote, note_id)
        graph = load_graph(db)
        if note is None or note.topic_id not in graph.topics:
            return
        topic = graph.topics[note.topic_id]
        item = db.get(Item, note.item_id) if note.item_id else None
        context = (f"Topic: {topic.name} (L{note.level}): {topic.summary}\n"
                   + (f"\nThe question it was written after:\n{item.prompt}\n"
                      f"Reference answer: {item.data.get('reference_answer', '')}\n"
                      f"Explanation: {item.data.get('explanation', '')}\n" if item else "")
                   + (f"\nLesson part: {note.part}\n" if note.part else ""))
        text = note.text
        db.commit()  # never hold a write lock during a Claude call
        result = llm.structured("note_check", prompts.NOTE_CHECKER, f"{context}\nThe learner's note:\n{text}",
                                NoteCheck, max_tokens=1500, topic=topic.id)
        note = db.get(LearnerNote, note_id, populate_existing=True)  # as it is now, not as read above
        if note is None:
            return
        if note.text == text:
            note.check = {"ok": result.ok, "comment": result.comment.strip(),
                          "checked_at": datetime.now(UTC).isoformat()}
            return
    check(note_id)  # edited meanwhile: check what it says now (its own check wasn't queued beside this one)


def for_claude(db: Session, topic_id: str, up_to_level: int | None = None) -> str:
    """Your notes, and the tutor answers you kept in its lessons, for a lesson or question writer
    to build on."""
    from swe_tutor.engine import clarifications, lesson_help

    kept = clarifications.for_claude(db, topic_id, up_to_level) + lesson_help.for_claude(db, topic_id, up_to_level)

    notes = notes_for(db, topic_id, up_to_level)
    if not notes:
        return kept
    lines = [f"- L{n.level}: {' '.join(n.text.split())[:400]}" for n in notes[:12]]
    return ("\nThe learner's own notes on this topic, in their words (often written after a mistake: build on "
            "them, and target what they show the learner mixes up):\n" + "\n".join(lines) + "\n") + kept
