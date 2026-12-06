"""Clarifications: a tutor answer kept in a lesson ("Add to the lesson").

When something in a lesson part isn't obvious, the learner asks the tutor. Any reply on a lesson
can be kept: draft() turns the exchange into a clear question and a self-contained answer (one
Claude call; nothing is saved yet), the learner edits it, and create() keeps it. It shows folded
under that part from then on, keyed by topic, level and the part's skill so a rewritten lesson
keeps it, and lesson and question writers see it (for_claude).
"""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import ChatMessage, Clarification, Lesson
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import ClarificationDraft

MAX_QUESTION = 300
MAX_ANSWER = 4000


def exchange(db: Session, message_id: int) -> tuple[list[str], str]:
    """(the learner's messages that led to this reply, the reply)."""
    reply = db.get(ChatMessage, message_id)
    if reply is None or reply.role != "assistant":
        raise ValueError("That tutor reply wasn't found.")
    before = db.scalars(select(ChatMessage).where(ChatMessage.thread == reply.thread, ChatMessage.id < reply.id)
                        .order_by(ChatMessage.id.desc()).limit(10)).all()
    asked: list[str] = []
    for m in before:
        if m.role == "assistant":
            break
        asked.insert(0, m.content)
    return asked, reply.content


def draft(db: Session, message_id: int, lesson_id: int | None = None, part: int | None = None) -> dict[str, str]:
    """A clear question and answer from a tutor reply and what was asked before it."""
    from swe_tutor.llm.generate import part_text

    asked, reply = exchange(db, message_id)
    lesson = db.get(Lesson, lesson_id) if lesson_id else None
    parts = (lesson.content.get("parts") or []) if lesson else []
    context = part_text(lesson.content, part if part is not None and 0 <= part < len(parts) else None) if lesson else ""
    request = ((f"The lesson part:\n{context}\n\n" if context else "")
               + "What the learner asked:\n" + "\n\n".join(asked or ["(see the reply)"])
               + f"\n\nThe tutor's reply:\n{reply}")
    about = lesson.topic_id if lesson else None
    db.commit()  # never hold a write lock during a Claude call
    result = llm.structured("clarify", prompts.CLARIFIER, request, ClarificationDraft, max_tokens=1500, topic=about)
    return {"question": result.question.strip(), "answer": result.answer_md.strip()}


def _clean(question: str, answer: str) -> tuple[str, str]:
    q, a = " ".join(question.split())[:MAX_QUESTION], answer.strip()[:MAX_ANSWER]
    if not q or not a:
        raise ValueError("A kept answer needs both a question and an answer.")
    return q, a


def create(db: Session, topic_id: str, level: int, part: str, question: str, answer: str) -> Clarification:
    q, a = _clean(question, answer)
    c = Clarification(topic_id=topic_id, level=level, part=part.strip(), question=q, answer=a)
    db.add(c)
    db.flush()
    return c


def update(db: Session, c: Clarification, question: str | None = None, answer: str | None = None,
           archived: bool | None = None) -> Clarification:
    if question is not None or answer is not None:
        c.question, c.answer = _clean(c.question if question is None else question, c.answer if answer is None else answer)
    if archived is not None:
        c.archived = archived
    c.updated_at = datetime.now(UTC)
    db.flush()
    return c


def for_lesson(db: Session, topic_id: str, level: int | None = None) -> list[Clarification]:
    """The kept answers on a topic (at one level), oldest first, archived ones left out."""
    q = select(Clarification).where(Clarification.topic_id == topic_id, Clarification.archived.is_(False))
    if level is not None:
        q = q.where(Clarification.level == level)
    return list(db.scalars(q.order_by(Clarification.created_at, Clarification.id)))


def as_dict(c: Clarification) -> dict[str, Any]:
    return {"id": c.id, "topic_id": c.topic_id, "level": c.level, "part": c.part, "question": c.question,
            "answer": c.answer, "created_at": c.created_at.isoformat()}


def for_claude(db: Session, topic_id: str, up_to_level: int | None = None) -> str:
    """What the learner asked about and kept, for a lesson or question writer."""
    kept = [c for c in for_lesson(db, topic_id) if up_to_level is None or c.level <= up_to_level]
    if not kept:
        return ""
    lines = [f"- L{c.level}{f' ({c.part})' if c.part else ''}: {c.question} {' '.join(c.answer.split())[:300]}"
             for c in kept[:8]]
    return ("\nThings in this topic's lessons that weren't obvious to the learner, which they asked about and "
            "kept (explain these clearly rather than taking them for granted):\n" + "\n".join(lines) + "\n")
