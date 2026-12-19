"""Socratic tutor chat, streamed.

Threads: "item:<id>" (help on the current question), "topic:<id>" (questions about a topic)
or "general". The hint ladder and the "full solution allowed" rule are enforced by passing
them as context on every turn; the system prompt tells Claude never to exceed them.
"""

import logging
from collections.abc import Iterator
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.base import session_scope
from swe_tutor.db.models import Attempt, ChatMessage, Item, Lesson, Topic
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import HelpAsked

log = logging.getLogger(__name__)

HISTORY_TURNS = 20
MAX_HINT_LEVEL = 4


def lesson_context(db: Session, lesson_id: int | None, part: int | None) -> str:
    """The lesson part on screen, so a question about it is answered about what they're reading."""
    from swe_tutor.llm.generate import part_text

    lesson = db.get(Lesson, lesson_id) if lesson_id else None
    if lesson is None:
        return ""
    parts = lesson.content.get("parts") or []
    if part is not None and not 0 <= part < len(parts):
        return ""
    return f"They are reading this lesson part (L{lesson.level}):\n{part_text(lesson.content, part)}"


def _context(db: Session, thread: str, draft: str, hint_level: int) -> str:
    if thread.startswith("item:"):
        item = db.get(Item, int(thread.split(":", 1)[1]))
        if item is None:
            return ""
        topic = db.get(Topic, item.topic_id)
        if item.application_id is not None:
            from swe_tutor.engine import interview

            answered = interview.answered_now(db, item)  # a re-solve's past answers don't count
        else:
            answered = db.scalar(select(Attempt.id).where(Attempt.item_id == item.id)) is not None
        lines = [
            f"Current question: L{item.level} {item.kind} on '{topic.name}'.",
            f"Question:\n{item.prompt}",
        ]
        if item.kind == "planted_bug":
            from swe_tutor.llm.grade import bug_code

            lines.append(f"The code shown, one line changed (never say which):\n{bug_code(item)}")
        if item.kind in ("mcq", "two_tier"):
            # Lettered as the learner sees them in the app.
            lines.append("Options: " + " | ".join(f"{chr(65 + i)}. {c}" for i, c in enumerate(item.data.get("choices", []))))
        if item.kind == "two_tier":
            lines.append("Reasons offered: " + " | ".join(f"{chr(65 + i)}. {r}" for i, r in enumerate(item.data.get("reasons", []))))
        if draft.strip():
            lines.append(f"Learner's current draft:\n{draft[:4000]}")
        lines.append(f"Allowed hint level: {hint_level} of {MAX_HINT_LEVEL}.")
        if answered:
            lines.append("The learner has already submitted an answer: full solution allowed. "
                         f"Reference answer:\n{item.data.get('reference_answer', '')}")
            if item.kind in ("mcq", "two_tier") and 0 <= item.data.get("answer_index", -1) < len(item.data.get("choices", [])):
                lines.append(f"Correct option: {chr(65 + item.data['answer_index'])}")
            if item.kind == "two_tier" and 0 <= item.data.get("reason_index", -1) < len(item.data.get("reasons", [])):
                lines.append(f"Correct reason: {item.data['reasons'][item.data['reason_index']]}")
        else:
            # A tutor that knows the worked solution guides well (Kestin et al., 2025); it's for
            # steering hints, revealed one step at a time and never beyond the allowed level.
            lines.append("Full solution NOT allowed yet. Hidden reference answer, for steering only: never quote it, "
                         "never confirm or rule out options or a final answer, reveal at most one step per reply and "
                         f"nothing beyond the allowed hint level:\n{item.data.get('reference_answer', '')}")
        return "\n".join(lines)
    if thread.startswith("interviewer:"):
        from swe_tutor.engine import interview
        from swe_tutor.llm.interview import interviewer_context

        item = db.get(Item, int(thread.split(":", 1)[1]))
        return interviewer_context(db, item, interview.answered_now(db, item)) if item else ""
    if thread.startswith("pair:"):
        from swe_tutor.llm.interview import pair_context

        item = db.get(Item, int(thread.split(":", 1)[1]))
        return pair_context(item, draft) if item else ""
    if thread.startswith("topic:"):
        topic = db.get(Topic, thread.split(":", 1)[1])
        if topic:
            return f"The learner is asking about the topic '{topic.name}': {topic.summary}"
    return "General question from the learner."


def history(db: Session, thread: str) -> list[ChatMessage]:
    rows = db.scalars(
        select(ChatMessage).where(ChatMessage.thread == thread).order_by(ChatMessage.created_at.desc()).limit(HISTORY_TURNS)
    ).all()
    return list(reversed(rows))


def chat(thread: str, message: str, draft: str = "", hint_level: int = 0, lesson_id: int | None = None,
         part: int | None = None, saved: dict[str, Any] | None = None) -> Iterator[str]:
    """Stream the tutor's reply and store both turns. On a lesson (`lesson_id`, `part`) the
    tutor sees the part being read. `saved` gets the stored reply's `message_id`."""
    with session_scope() as db:
        context = _context(db, thread, draft, hint_level)
        if thread.startswith("topic:"):
            context = "\n\n".join(c for c in (context, lesson_context(db, lesson_id, part)) if c)
        past = [{"role": m.role, "content": m.content} for m in history(db, thread)]
        about = _topic_for_thread(db, thread)
        db.add(ChatMessage(thread=thread, role="user", content=message, hint_level=hint_level or None))
    turn = f"[Context]\n{context}\n[/Context]\n\n{message}" if context else message
    messages = past + [{"role": "user", "content": turn}]
    reply: list[str] = []
    # The interviewer answers clarifying questions in character (and never counts as a hint:
    # session.tutor_questions counts only "item:" threads).
    purpose, system = (("interviewer", prompts.INTERVIEWER) if thread.startswith("interviewer:")
                       else ("interview_pair", prompts.INTERVIEW_PAIR) if thread.startswith("pair:")
                       else ("tutor", prompts.TUTOR))
    try:
        for chunk in llm.stream(purpose, system, messages, topic=about):
            reply.append(chunk)
            yield chunk
    finally:
        if reply:
            with session_scope() as db:
                row = ChatMessage(thread=thread, role="assistant", content="".join(reply))
                db.add(row)
                db.flush()
                if saved is not None:
                    saved["message_id"] = row.id
            _save_to_vault(thread)


def help_asked(item: Item, asked: list[str]) -> int:
    """How many of your messages about a question asked for help with its answer, rather than what it or
    a word in it means (a question that isn't clear shouldn't cost you). One, if it can't be judged."""
    if not asked:
        return 0
    text = f"Question:\n{item.prompt}\n\nTheir messages:\n" + "\n".join(f"{n}. {m}" for n, m in enumerate(asked, 1))
    try:
        got = llm.structured("tutor_help_kind", prompts.HELP_SORTER, text, HelpAsked, max_tokens=1000, topic=item.topic_id)
    except LLMError as e:
        log.warning("couldn't tell what %d tutor messages asked for (%s): counted as one hint", len(asked), e)
        return 1
    return len({n for n in got.help if 1 <= n <= len(asked)})


def _topic_for_thread(db: Session, thread: str) -> str | None:
    if thread.startswith(("interviewer:", "pair:")):
        return None  # kept in the app: the interview note has the exchange
    if thread.startswith("item:"):
        item = db.get(Item, int(thread.split(":", 1)[1]))
        return item.topic_id if item else None
    if thread.startswith("topic:"):
        return thread.split(":", 1)[1]
    return None


def _save_to_vault(thread: str) -> None:
    """Keep the tutor conversation in the topic's Obsidian note."""
    try:
        from swe_tutor.engine.graph import load_graph
        from swe_tutor.vault.notes import write_topic_note

        with session_scope() as db:
            topic_id = _topic_for_thread(db, thread)
            graph = load_graph(db)
            if topic_id in graph.topics:
                write_topic_note(db, graph, topic_id)
    except OSError:
        pass
