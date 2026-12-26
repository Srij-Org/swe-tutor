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

The same writer makes a session's re-teach cards (`reteach`): after two misses in a row on one idea,
asking it again doesn't close the gap, so it's explained afresh and re-tested on a later day.
"""

import re
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import REPO_TOPIC_PREFIX, is_repo_track
from swe_tutor.db.models import Attempt, Clarification, Item, Lesson, LessonHelp, Topic
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import languages
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts, quality
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import HelpCard, PartRewrite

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
    card = llm.structured(purpose(kind), prompts.LESSON_HELPER, prompt, HelpCard, max_tokens=6000, topic=lesson.topic_id)

    return _store(db, graph, card, lesson.topic_id, lesson.level, skill, kind, focus=focus,
                  round=previous.round + 1 if previous is not None else 0)


def _store(db: Session, graph: Graph, card: HelpCard, topic_id: str, level: int, part: str, kind: str,
           focus: str = "", round: int = 0, **extra: Any) -> LessonHelp:
    """Keep a card and its check question. extra: kept in its content beside the card."""
    from swe_tutor.llm.generate import _to_row, check_kinds, validate_item

    g, topic = card.check, graph.topics[topic_id]
    language = languages.in_db(db, topic_id) or "python"
    # Checked before the card is saved: the check can call Claude, and a write held open over it locks the
    # database its cost is logged to.
    asks = card.fits and g is not None and g.kind in check_kinds(topic.track_id, level)
    valid = validate_item(g, language=language, topic=topic_id) if asks else None
    now = _now()
    row = LessonHelp(
        topic_id=topic_id,
        level=level,
        part=part,
        kind=kind,
        focus=focus,
        content={**_tidy(kind, card), **extra},
        round=round,
        expires_at=now + timedelta(days=KEEP_DAYS),
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    db.flush()
    if valid is not None:
        item = _to_row(topic_id, level, valid, llm._config(purpose(kind))[0], language)
        item.data = {**item.data, "lesson_help": row.id, "skill": part}
        quality.normalise([item], topic)  # still blank: the background check tags it
        db.add(item)
        db.flush()
        row.item_id = item.id
    db.flush()
    return row


def reteach_card(db: Session, topic_id: str, level: int, attempt_id: int) -> LessonHelp | None:
    """The re-teach card written after this miss, if there is one."""
    return db.scalar(
        select(LessonHelp)
        .where(LessonHelp.topic_id == topic_id, LessonHelp.level == level,
               LessonHelp.content["reteach_of"].as_integer() == attempt_id)
        .order_by(LessonHelp.id.desc()).limit(1)
    )


def reteach(db: Session, graph: Graph, edges: dict[str, int], attempt: Attempt) -> LessonHelp:
    """The card for an idea missed twice running: written from both answers, on the lesson part the
    question came from when there is one. `attempt` is the second miss; or, with no first one, the
    miss that stopped a level for today (session._after_practice)."""
    from swe_tutor.llm.generate import _topic_context, cached_lesson, check_kinds, missed_text, part_text

    item = attempt.item
    if (card := reteach_card(db, item.topic_id, item.level, attempt.id)) is not None:
        return card
    first = db.get(Attempt, of) if (of := (item.data or {}).get("retest_of")) else None
    skill = (first.item if first is not None else item).data.get("skill") or ""
    lesson = cached_lesson(db, item.topic_id, item.level, any_format=True)
    parts = (lesson.content.get("parts") or []) if lesson is not None else []
    at = next((i for i, p in enumerate(parts) if skill and p.get("skill") == skill), None)
    taught = part_text(lesson.content, at) if lesson is not None and (at is not None or not parts) else ""
    topic = graph.topics[item.topic_id]
    prompt = (
        f"{_topic_context(graph, topic, item.level, edges)}\n\n"
        + (f"The lesson part (depth L{item.level}):\n{taught}\n\n" if taught else "")
        + ("The learner has now missed this idea twice running:\n\n" if first is not None else
           "The learner has now missed several questions on this level. The latest:\n\n")
        + "\n".join(missed_text(a) for a in (first, attempt) if a is not None)
        + f"\n{prompts.RETEACH_CARD}\n"
        f"Allowed kinds for the check question: {', '.join(check_kinds(topic.track_id, item.level))}."
    )
    topic_id, level, attempt_id = item.topic_id, item.level, attempt.id
    db.commit()  # never hold a write lock during a Claude call
    written = llm.structured(purpose("example"), prompts.LESSON_HELPER, prompt, HelpCard, max_tokens=6000, topic=topic_id)
    return _store(db, graph, written, topic_id, level, skill if at is not None else "", "example", reteach_of=attempt_id)


def taught_before(db: Session, topic_id: str, level: int, skill: str) -> dict[str, Any] | None:
    """A codebase topic's re-teach card: its own lesson again (nothing is written for a codebase), at
    the part the question came from when there is one."""
    from swe_tutor.llm.generate import cached_lesson, part_text

    lesson = cached_lesson(db, topic_id, level, any_format=True)
    if lesson is None:
        return None
    parts = lesson.content.get("parts") or []
    at = next((i for i, p in enumerate(parts) if p.get("skill") == skill), 0) if parts else None
    title = parts[at].get("skill", "") if at is not None else lesson.content.get("title", "")
    return {"id": 0, "topic_id": topic_id, "level": level, "part": title, "kind": "example", "focus": "", "round": 0,
            "item_id": None, "kept": False, "fits": True, "better_kind": "", "title": title, "trace": None, "chart": None,
            "body_md": part_text(lesson.content, at), "check": None, "checked": None}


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
    requests = {key: requests_by_part(db, *key) for key in {(h.topic_id, h.level) for h in rows}}
    out = []
    for h in rows:
        item, a = items.get(h.item_id), latest.get(h.item_id)
        asked = requests[(h.topic_id, h.level)].get(h.part, 0)
        out.append(
            {
                **as_dict(h),
                "check": item_payload(item) if item is not None else None,
                "checked": _result(a) if a is not None else None,
                "part_requests": asked,
                "rewrite_offer": bool(h.part) and asked >= REWRITE_AFTER and not _repo_topic(db, h.topic_id),
            }
        )
    return out


# After this many requests for help on one part (since it was last rewritten), the part offers to be
# rewritten with what the help showed you needed. Never done automatically.
REWRITE_AFTER = 3


def _repo_topic(db: Session, topic_id: str) -> bool:
    return topic_id.startswith(REPO_TOPIC_PREFIX)



def requests_by_part(db: Session, topic_id: str, level: int) -> dict[str, int]:
    """How many times you've asked for help on each part of a topic level's lesson (archived and
    rewrites included), counted from when the part was last rewritten. Two queries."""
    from swe_tutor.llm.generate import cached_lesson

    lesson = cached_lesson(db, topic_id, level, any_format=True)
    since = {
        p.get("skill", ""): datetime.fromisoformat(p["rewritten_at"])
        for p in (lesson.content.get("parts", []) if lesson else [])
        if p.get("rewritten_at")
    }
    counts: dict[str, int] = {}
    for part, created in db.execute(
        select(LessonHelp.part, LessonHelp.created_at).where(
            LessonHelp.topic_id == topic_id, LessonHelp.level == level,
            LessonHelp.content["reteach_of"].as_integer().is_(None))  # (those come by themselves)
    ):
        start = since.get(part)
        if start is None or _aware(created) > start:
            counts[part] = counts.get(part, 0) + 1
    return counts


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=UTC)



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


def for_claude(db: Session, topic_id: str, up_to_level: int | None = None) -> str:
    """The help cards you kept on a topic, for a lesson or question writer (as kept clarifications
    are): the explanations that worked for you, to build on."""
    q = select(LessonHelp).where(
        LessonHelp.topic_id == topic_id, LessonHelp.kept.is_(True), LessonHelp.archived.is_(False)
    )
    if up_to_level is not None:
        q = q.where(LessonHelp.level <= up_to_level)
    kept = [h for h in db.scalars(q.order_by(LessonHelp.created_at, LessonHelp.id)) if h.content.get("title")]
    if not kept:
        return ""
    lines = [
        f"- L{h.level}{f' ({h.part})' if h.part else ''}, {h.kind}: {h.content['title']}. "
        + " ".join(h.content.get("body_md", "").split())[:400]
        for h in kept[:6]
    ]
    return (
        "\nExplanations of this topic the learner asked for and kept because they helped (use the same angle "
        "where it fits):\n" + "\n".join(lines) + "\n"
    )


# What a part shows decides which kind of help to suggest after you miss its question (nudge).
_CODE = re.compile(r"```|`[^`\n]*[=()<>|;:][^`\n]*`")  # a code block, or inline code that does something
_DIAGRAM = re.compile(r"```mermaid\n.*?```", re.DOTALL)

_GROWTH = re.compile(
    r"O\([^)]*\)|\b(grows?|growth|doubl\w*|halv\w*|faster|slower|scales?|linear|quadratic|exponential|"
    r"logarithmic)\b|\d\s*%|\bper (second|request|day)\b",
    re.IGNORECASE,
)
_FLOW = re.compile(r"\b(sends?|request|repl(y|ies)|flows?|passes|calls?|pipeline|forwards?|then)\b", re.IGNORECASE)


def nudge(part: dict[str, Any]) -> str:
    """The one kind of help to suggest after you miss a part's question: code to step through, a
    diagram or a flow to picture, growth or numbers to chart, otherwise another example."""
    worked = part.get("worked_example") or {}
    text = "\n".join(
        [part.get("explanation_md", ""), worked.get("problem", ""), worked.get("final_answer", "")]
        + [s.get("step", "") for s in worked.get("steps", [])]
    )
    if _CODE.search(_DIAGRAM.sub("", text)):
        return "trace"
    if _DIAGRAM.search(text):
        return "picture"

    if _GROWTH.search(text):
        return "chart"
    if _FLOW.search(text):
        return "picture"
    return "example"


def rewrite_part(db: Session, graph: Graph, edges: dict[str, int], lesson: Lesson, part: int) -> dict[str, Any]:
    """Write one lesson part again with what its help cards showed you needed (the offer after
    REWRITE_AFTER requests). It keeps its skill and its questions; only its explanation and worked
    example change. Uses the lesson writer's own system prompt, so the prompt cache still holds."""
    from sqlalchemy.orm.attributes import flag_modified

    from swe_tutor.engine import clarifications
    from swe_tutor.llm.generate import _topic_context, part_text, tidy_diagrams

    topic = graph.topics[lesson.topic_id]
    if is_repo_track(topic.track_id):
        raise ValueError("A codebase's lessons are written by Claude Code (the codebase-profile skill), not here.")
    parts = lesson.content.get("parts", [])
    if not 0 <= part < len(parts):
        raise ValueError("That lesson has no such part.")
    skill = parts[part].get("skill", "")
    cards = [
        h
        for h in db.scalars(
            select(LessonHelp)
            .where(LessonHelp.topic_id == lesson.topic_id, LessonHelp.level == lesson.level, LessonHelp.part == skill)
            .order_by(LessonHelp.created_at, LessonHelp.id)
        )
        if h.content.get("title")
    ][-6:]
    asked = [c for c in clarifications.for_lesson(db, lesson.topic_id, lesson.level) if c.part == skill][-4:]
    prompt = (
        f"{_topic_context(graph, topic, lesson.level, edges)}\n\n"
        f"Rewrite one part of the lesson at depth L{lesson.level}: the learner asked for help with it several "
        f'times. Keep its skill exactly ("{skill}") and its depth; write a new explanation and worked example only '
        "(no questions), with what the help below shows they needed built in. Same length limits as a lesson part.\n\n"
        f"The part as it is now:\n{part_text(lesson.content, part)}\n\n"
        "The help they asked for on it, oldest first:\n"
        + "\n".join(
            f"- {c.kind}{f' (about: {c.focus})' if c.focus else ''}: {c.content['title']}. "
            + " ".join(c.content.get("body_md", "").split())[:500]
            for c in cards
        )
        + (
            "\n\nWhat they asked the tutor about it:\n"
            + "\n".join(f"- {c.question} {' '.join(c.answer.split())[:300]}" for c in asked)
            if asked
            else ""
        )
    )
    db.commit()  # never hold a write lock during a Claude call
    out = llm.structured("lesson", prompts.LESSON_WRITER, prompt, PartRewrite, topic=lesson.topic_id)

    lesson = db.get(Lesson, lesson.id)
    content = dict(lesson.content)
    parts = list(content["parts"])
    old = {k: v for k, v in parts[part].items() if k != "concepts"}  # its "New to me" ideas: worked out again
    new = {
        **old,
        "explanation_md": tidy_diagrams(out.explanation_md),
        "worked_example": out.worked_example.model_dump(),
        "rewritten_at": _now().isoformat(),
    }
    _explain_code(new, content.get("title", ""), topic, lesson.level, languages.in_db(db, lesson.topic_id) or "")
    parts[part] = new
    lesson.content = {**content, "parts": parts}
    flag_modified(lesson, "content")
    db.flush()
    return new


def _explain_code(part: dict[str, Any], title: str, topic: Topic, level: int, language: str) -> None:
    """The "What this code does" notes under a rewritten part's code, as a new lesson gets."""
    from swe_tutor.llm import code_notes

    code_notes.try_explain({"title": title, "parts": [part]}, topic.name, level, language, topic_id=topic.id)
