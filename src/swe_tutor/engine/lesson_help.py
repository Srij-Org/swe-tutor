"""Help on a lesson part ("Help me get this"): when a part hasn't clicked, the learner picks the kind
of help they want and gets one card of it beside the part, without a full "New to me" catch-up.

The kinds (KINDS) come from learning research: a picture beside the words (Mayer's multimedia and
contiguity principles), a trace you step through and predict (Hundhausen et al.: engaging with a
visualisation matters more than watching it), another example with different surface details
(Gick & Holyoak), the mechanism one layer down (elaborative interrogation), another angle or an
analogy that says where it breaks (Gentner; Richland), a contrast with a near-miss (Schwartz &
Bransford) and the edge cases. Each card comes with one quick check question (a normal bank
question), since extra explanation can feel like understanding without being it.

A card is keyed like a Clarification (topic, level, the part's skill), so a rewritten lesson keeps
it. It lasts KEEP_DAYS unless kept. "Still not clear" rewrites it from another angle up to
MAX_ROUNDS times; after that a catch-up is the better tool.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Clarification, Item, Lesson, LessonHelp
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import languages
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import HelpCard

KINDS = ("picture", "trace", "chart", "example", "deeper", "differently", "compare", "breaks")
KEEP_DAYS = 30
MAX_ROUNDS = 2  # "Still not clear" rewrites of one card
MAX_FOCUS = 600
MAX_UNCLEAR = 600
MAX_TRACE_STEPS = 12
MAX_SERIES = 3
MAX_POINTS = 60


def _now() -> datetime:
    return datetime.now(UTC)


def purpose(kind: str) -> str:
    """Traces get the stronger model: every state in one must be right."""
    return "lesson_help_trace" if kind == "trace" else "lesson_help"


def _background(db: Session, graph: Graph, edges: dict[str, int]) -> str:
    """What the learner already knows well, for analogies ("Say it differently")."""
    strong = [graph.tracks[t].name for t in (get_setting(db, "strong_tracks") or []) if t in graph.tracks]
    known = [languages.name(lang) for lang in languages.known_languages(graph, edges)]
    lines = ([f"Tracks the learner is strong in: {', '.join(strong)}."] if strong else []) + (
        [f"Programming languages the learner knows well: {', '.join(known)}."] if known else []
    )
    return ("\n\nThe learner's background, for analogies:\n" + "\n".join(lines)) if lines else ""


def request(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    lesson: Lesson,
    part: int | None,
    kind: str,
    focus: str = "",
    unclear: str = "",
    previous: LessonHelp | None = None,
) -> str:
    """The prompt for one card (the system prompt is prompts.LESSON_HELPER)."""
    from swe_tutor.llm.generate import _topic_context, check_kinds, part_text

    topic = graph.topics[lesson.topic_id]
    skill = _skill(lesson, part)
    kept = db.scalars(
        select(Clarification)
        .where(
            Clarification.topic_id == lesson.topic_id,
            Clarification.level == lesson.level,
            Clarification.part == skill,
            Clarification.archived.is_(False),
        )
        .order_by(Clarification.id)
    ).all()
    text = (
        f"{_topic_context(graph, topic, lesson.level, edges)}\n\n"
        f"The lesson part (depth L{lesson.level}):\n{part_text(lesson.content, part)}\n\n"
        f"Kind of help wanted: {kind}. {prompts.HELP_KINDS[kind]}\n"
        f"Allowed kinds for the check question: {', '.join(check_kinds(topic.track_id, lesson.level))}."
    )
    if focus:
        text += f"\n\nFocus: the learner asked about this bit of the part:\n{focus}"
    if kept:
        text += "\n\nWhat the learner already asked about this part and kept:\n" + "\n".join(
            f"- {c.question} {' '.join(c.answer.split())[:300]}" for c in kept[:5]
        )
    if kind == "differently":
        text += _background(db, graph, edges)
    if previous is not None:
        card = previous.content
        text += (
            f"\n\nThe learner had this card and it still isn't clear. Write it again from a different angle, "
            f"not a rewording:\n{card.get('title', '')}\n{card.get('body_md', '')}"
        )
        if unclear:
            text += f"\n\nWhat the learner found unclear:\n{unclear}"
    return text


def _skill(lesson: Lesson, part: int | None) -> str:
    parts = lesson.content.get("parts") or []
    if part is None:
        if parts:
            raise ValueError("Say which part of the lesson you want help with.")
        return ""
    if not 0 <= part < len(parts):
        raise ValueError("That lesson has no such part.")
    return parts[part].get("skill", "")


def _tidy(kind: str, card: HelpCard) -> dict[str, Any]:
    """The card as stored: only its own kind's picture, trimmed to what the page draws."""
    from swe_tutor.llm.generate import tidy_diagrams

    content = card.model_dump(exclude={"check"})
    content["body_md"] = tidy_diagrams(card.body_md.strip())
    trace = content.get("trace") if kind == "trace" else None
    if trace:
        trace["steps"] = trace["steps"][:MAX_TRACE_STEPS]
    chart = content.get("chart") if kind == "chart" else None
    if chart:
        chart["series"] = [{**s, "points": s["points"][:MAX_POINTS]} for s in chart["series"][:MAX_SERIES]]
    content["trace"], content["chart"] = trace or None, chart or None
    return content


def write(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    lesson: Lesson,
    part: int | None,
    kind: str,
    focus: str = "",
    unclear: str = "",
    previous: LessonHelp | None = None,
) -> LessonHelp:
    """Write one card of help on a lesson part, with its check question, and keep it for KEEP_DAYS.
    previous: the card that was still not clear (same part and kind); this one takes another angle."""
    from swe_tutor.llm.generate import _to_row, check_kinds, validate_item

    if kind not in KINDS:
        raise ValueError(f"Unknown kind of help: {kind}")
    skill = _skill(lesson, part)
    focus, unclear = focus.strip()[:MAX_FOCUS], unclear.strip()[:MAX_UNCLEAR]
    if previous is not None:
        if (previous.kind, previous.topic_id, previous.level, previous.part) != (
            kind,
            lesson.topic_id,
            lesson.level,
            skill,
        ):
            raise ValueError("A rewrite is of the same kind of help on the same part.")
        if previous.round >= MAX_ROUNDS:
            raise ValueError(
                "This has been explained three ways already: a catch-up on the ideas underneath will help more."
            )
        focus = focus or previous.focus
    prompt = request(db, graph, edges, lesson, part, kind, focus, unclear, previous)
    db.commit()  # never hold a write lock during a Claude call
    card = llm.structured(purpose(kind), prompts.LESSON_HELPER, prompt, HelpCard, max_tokens=6000)

    now = _now()
    row = LessonHelp(
        topic_id=lesson.topic_id,
        level=lesson.level,
        part=skill,
        kind=kind,
        focus=focus,
        content=_tidy(kind, card),
        round=previous.round + 1 if previous is not None else 0,
        expires_at=now + timedelta(days=KEEP_DAYS),
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    db.flush()
    g = card.check
    topic = graph.topics[lesson.topic_id]
    if card.fits and g is not None and g.kind in check_kinds(topic.track_id, lesson.level):
        language = languages.in_db(db, lesson.topic_id) or "python"
        valid = validate_item(g, language=language)
        if valid is not None:
            item = _to_row(lesson.topic_id, lesson.level, valid, llm._config(purpose(kind))[0], language)
            item.data = {**item.data, "lesson_help": row.id, "skill": skill}
            db.add(item)
            db.flush()
            row.item_id = item.id
    db.flush()
    return row


def for_lesson(db: Session, topic_id: str, level: int) -> list[LessonHelp]:
    """The live cards on a topic level (not archived, not expired), oldest first."""
    return list(
        db.scalars(
            select(LessonHelp)
            .where(
                LessonHelp.topic_id == topic_id,
                LessonHelp.level == level,
                LessonHelp.archived.is_(False),
                or_(LessonHelp.expires_at.is_(None), LessonHelp.expires_at > _now()),
            )
            .order_by(LessonHelp.created_at, LessonHelp.id)
        )
    )


def update(db: Session, h: LessonHelp, kept: bool | None = None, archived: bool | None = None) -> LessonHelp:
    """Keep a card for good (or let it lapse again, KEEP_DAYS from now), or archive it."""
    now = _now()
    if kept is not None:
        h.kept = kept
        h.expires_at = None if kept else now + timedelta(days=KEEP_DAYS)
    if archived is not None:
        h.archived = archived
    h.updated_at = now
    db.flush()
    return h


def prune_expired(db: Session) -> int:
    """Delete cards past their 30 days (their check questions stay in the bank)."""
    gone = db.execute(delete(LessonHelp).where(LessonHelp.expires_at.is_not(None), LessonHelp.expires_at <= _now()))
    db.flush()
    return gone.rowcount or 0


def as_dict(h: LessonHelp) -> dict[str, Any]:
    return {
        **h.content,
        "id": h.id,
        "topic_id": h.topic_id,
        "level": h.level,
        "part": h.part,
        "kind": h.kind,
        "focus": h.focus,
        "round": h.round,
        "item_id": h.item_id,
        "kept": h.kept,
        "expires_at": h.expires_at.isoformat() if h.expires_at else None,
        "created_at": h.created_at.isoformat(),
    }


def as_dicts(db: Session, rows: list[LessonHelp]) -> list[dict[str, Any]]:
    """Cards as the page shows them, each with its check question (never its answer) and your latest
    answer to it, if any. Two queries however many cards (on the phone's Postgres each is a round trip)."""
    from swe_tutor.engine.session import item_payload

    ids = [h.item_id for h in rows if h.item_id is not None]
    items = {i.id: i for i in db.scalars(select(Item).where(Item.id.in_(ids)))} if ids else {}
    latest: dict[int, Attempt] = {}
    if ids:
        for a in db.scalars(
            select(Attempt).where(Attempt.item_id.in_(ids), Attempt.context == CHECK_CONTEXT).order_by(Attempt.id)
        ):
            latest[a.item_id] = a
    out = []
    for h in rows:
        item, a = items.get(h.item_id), latest.get(h.item_id)
        out.append(
            {
                **as_dict(h),
                "check": item_payload(item) if item is not None else None,
                "checked": _result(a) if a is not None else None,
            }
        )
    return out


# Answers to a card's check question: graded and kept like any answer, but not evidence for mastery
# (asking for help doesn't touch mastery, and an answer given straight after an explanation shows
# little about what you'll remember; rescore._replay_events leaves them out too).
CHECK_CONTEXT = "lesson_help"


def _result(a: Attempt) -> dict[str, Any]:
    return {
        "attempt_id": a.id,
        "item_id": a.item_id,
        "score": a.score,
        "feedback": a.feedback,
        "mastery": None,
        "newly_mastered": False,
        "knocked_out": [],
    }


def check(
    db: Session,
    h: LessonHelp,
    response: dict[str, Any],
    dont_know: bool = False,
    session_id: int | None = None,
    duration_ms: int | None = None,
) -> dict[str, Any]:
    """Grade an answer to a card's check question through the usual grader, and record it."""
    from swe_tutor.llm import grade

    item = db.get(Item, h.item_id) if h.item_id is not None else None
    if item is None:
        raise ValueError("This card has no check question.")
    db.commit()  # a written answer is marked by Claude: hold no write lock meanwhile
    outcome = grade.grade(item, response, dont_know=dont_know)
    a = Attempt(
        item_id=item.id,
        session_id=session_id,
        context=CHECK_CONTEXT,
        response=response,
        dont_know=dont_know,
        duration_ms=duration_ms,
        score=outcome.score,
        feedback=outcome.feedback,
        graded_by=outcome.graded_by,
    )
    db.add(a)
    db.flush()
    return _result(a)
