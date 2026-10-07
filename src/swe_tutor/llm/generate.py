"""Generating questions and lessons, with mechanical validation of what Claude produces."""

import json
import logging
import re
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, Lesson, Resource, Topic
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import Breakdown, GeneratedItem, ItemBatch, LessonContent
from swe_tutor.runner.code_runner import extract_code, run_python, run_tests

log = logging.getLogger(__name__)

CODE_TRACKS = {"python", "dsa"}


def kinds_for(track_id: str, level: int, diagnostic: bool = False) -> list[str]:
    """Which question kinds suit a (track, level). The first kind is the most typical."""
    code = track_id in CODE_TRACKS
    if diagnostic:
        # Quick, auto-graded kinds keep the diagnostic fast and cheap.
        if code and level >= 2:
            return ["predict_output", "mcq"]
        return ["mcq", "short"]
    if level == 1:
        return ["mcq", "short"]
    if level == 2:
        return ["predict_output", "mcq", "short"] if code else ["short", "mcq"]
    if level == 3:
        if code:
            return ["code", "parsons", "predict_output"]
        return ["scenario", "short", "mcq"]
    if level == 4:
        return ["scenario", "mcq"]
    return ["design"]


def kinds_for_step(track_id: str, step_type: str, level: int) -> list[str]:
    """The question kinds a session step can be served with."""
    if step_type == "diagnostic":
        return kinds_for(track_id, level, diagnostic=True)
    kinds = kinds_for(track_id, level)
    if step_type == "try_first":
        # A try-first question should be answerable by reasoning, not a full program.
        kinds = [k for k in kinds if k != "code"] or kinds
    return kinds


# ---------------------------------------------------------------- validation


def validate_item(g: GeneratedItem) -> GeneratedItem | None:
    """Check an item mechanically; fix what can be fixed, drop what can't."""
    if not g.prompt.strip():
        return None
    if g.kind == "mcq":
        if len(g.choices) < 2 or not 0 <= g.answer_index < len(g.choices):
            return None
    elif g.kind == "predict_output":
        code = extract_code(g.prompt)
        if not code:
            return None
        result = run_python(code, timeout=5)
        if result.returncode != 0 or result.timed_out:
            return None
        # The real output is the ground truth, whatever Claude predicted.
        g.expected_output = result.stdout
    elif g.kind == "parsons":
        if len(g.parsons_lines) < 3:
            return None
        try:
            compile("\n".join(g.parsons_lines), "<parsons>", "exec")
        except SyntaxError:
            return None
    elif g.kind == "code":
        if not g.tests.strip() or not g.reference_answer.strip():
            return None
        result = run_tests(g.reference_answer, g.tests)
        if result.total == 0 or result.passed != result.total:
            log.info("dropping code item whose reference solution fails its tests: %s", result.error or result.output[:300])
            return None
    elif g.kind in ("short", "scenario", "design"):
        if not g.rubric:
            return None
    return g


def _to_row(topic_id: str, level: int, g: GeneratedItem, model: str) -> Item:
    data = {
        "choices": g.choices,
        "answer_index": g.answer_index,
        "expected_output": g.expected_output,
        "lines": g.parsons_lines,
        "starter_code": g.starter_code,
        "tests": g.tests,
        "reference_answer": g.reference_answer,
        "rubric": g.rubric,
        "explanation": g.explanation,
        "concepts": [{**c.model_dump(), "phrase": usable_phrase(c.phrase, g.prompt)} for c in g.concepts],
    }
    return Item(topic_id=topic_id, level=level, kind=g.kind, prompt=g.prompt, data=data,
                difficulty=max(1, min(3, g.difficulty)), model=model)


# ---------------------------------------------------------------- items


MAX_SOURCE_CHARS = 40_000


def source_files(topic: Topic) -> str:
    """The repo files a codebase-reading topic teaches from, as fenced blocks."""
    from swe_tutor.config import PROJECT_ROOT

    parts, total = [], 0
    for rel in topic.files or []:
        path = (PROJECT_ROOT / rel).resolve()
        if PROJECT_ROOT not in path.parents or not path.is_file():
            continue
        text = path.read_text(errors="replace")
        room = MAX_SOURCE_CHARS - total
        if room <= 0:
            break
        if len(text) > room:
            text = text[:room] + "\n# ... (truncated)"
        lang = {".py": "python", ".ts": "ts", ".tsx": "tsx", ".md": "markdown", ".yaml": "yaml"}.get(path.suffix, "")
        parts.append(f"=== {rel} ===\n```{lang}\n{text}\n```")
        total += len(text)
    return "\n\n".join(parts)


def _topic_context(graph: Graph, topic: Topic, level: int, edges: dict[str, int]) -> str:
    track = graph.tracks[topic.track_id]
    known_prereqs = [graph.topics[e.prereq_id].name for e in graph.prereqs.get(topic.id, [])
                     if edges.get(e.prereq_id, 0) >= 1]
    context = (
        f"Track: {track.name}\n"
        f"Topic: {topic.name} ({topic.id})\n"
        f"Summary: {topic.summary}\n"
        f"Key concepts: {', '.join(topic.key_concepts) or '-'}\n"
        f"Target depth level: L{level} - {topic.levels.get(str(level), '')}\n"
        f"Prerequisites the learner has: {', '.join(known_prereqs) or 'none recorded yet'}"
    )
    code = source_files(topic)
    if code:
        context += (
            "\n\nThis topic is a guided reading of the learner's own tutor app. Teach from, and ask about, this real "
            "code: quote specific functions, ask why a design choice was made and what would change at scale. "
            "Code questions must still be self-contained (they can't import the app).\n\n" + code
        )
    return context


def item_request(db: Session, graph: Graph, edges: dict[str, int], topic_id: str, level: int,
                 kinds: list[str], n: int) -> str:
    """The prompt asking for `n` new questions (the system prompt is prompts.ITEM_WRITER)."""
    topic = graph.topics[topic_id]
    existing = db.scalars(
        select(Item.prompt).where(Item.topic_id == topic_id, Item.level == level)
        .order_by(Item.created_at.desc()).limit(MAX_AVOID)
    ).all()
    avoid = "\n".join(f"- {' '.join(p.split())[:140]}" for p in existing) or "- (none yet)"
    return (
        f"{_topic_context(graph, topic, level, edges)}\n\n"
        f"Write {n} questions. Allowed kinds, in order of preference: {', '.join(kinds)}. "
        f"Use the first kind for at least half of them.\n"
        f"Vary difficulty (1-3) within the level.\n\n"
        f"Questions already written for this topic and level. Their situations are used up: each new "
        f"question needs a different situation (a different command, example, numbers or context), not "
        f"a rewording of one below, and should test a part of the topic these cover least. The new "
        f"questions must differ from each other in the same way.\n{avoid}"
    )


def store_items(db: Session, topic_id: str, level: int, kinds: list[str], batch: ItemBatch, model: str) -> list[Item]:
    """Validate Claude's questions and add the good ones to the bank."""
    rows = []
    for g in batch.items:
        if g.kind not in kinds:
            continue
        valid = validate_item(g)
        if valid is not None:
            row = _to_row(topic_id, level, valid, model)
            db.add(row)
            rows.append(row)
    db.flush()
    return rows


def generate_items(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    topic_id: str,
    level: int,
    kinds: list[str],
    n: int = 3,
    purpose: str = "generate_items",
) -> list[Item]:
    prompt = item_request(db, graph, edges, topic_id, level, kinds, n)
    batch = llm.structured(purpose, prompts.ITEM_WRITER, prompt, ItemBatch)
    return store_items(db, topic_id, level, kinds, batch, llm._config(purpose)[0])


# Existing questions shown to the writer, so it doesn't reuse their situations.
MAX_AVOID = 40
# A question sharing this much of its wording with one you've answered is the same situation
# reworded (e.g. `echo "a" > log.txt` twice vs `echo "first" > log.txt` twice): it counts as seen.
NEAR_DUPLICATE = 0.5
_STOPWORDS = set(
    "a an the and or of to in on at is are be it its this that with for from as by you your what which how why when "
    "does do did can will would should into than then there their they them we our".split()
)


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9_~./-]+", text.lower()) if len(w) > 1 and w not in _STOPWORDS}


def similarity(a: set[str], b: set[str]) -> float:
    """Word overlap (Jaccard) of two questions' wording."""
    return len(a & b) / len(a | b) if a and b else 0.0


def unseen_items(db: Session, topic_id: str, level: int, kinds: list[str], exclude: set[int] | None = None) -> list[Item]:
    """Bank items for (topic, level) of an allowed kind that you haven't answered, nor a near
    copy of. Least like what you've answered first."""
    exclude = exclude or set()
    items = list(db.scalars(
        select(Item).where(Item.topic_id == topic_id, Item.level == level, Item.retired.is_(False))
    ))
    attempted = set(db.scalars(select(Attempt.item_id).where(Attempt.item_id.in_([i.id for i in items]))))
    answered = [_words(i.prompt) for i in items if i.id in attempted]

    def closest(item: Item) -> float:
        words = _words(item.prompt)
        return max((similarity(words, a) for a in answered), default=0.0)

    scored = [(closest(i), i) for i in items if i.kind in kinds and i.id not in exclude and i.id not in attempted]
    scored.sort(key=lambda pair: pair[0])
    return [i for sim, i in scored if sim < NEAR_DUPLICATE]


def select_item(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    topic_id: str,
    level: int,
    kinds: list[str],
    exclude: set[int] | None = None,
    purpose: str = "generate_items",
    generate: bool = True,
) -> Item | None:
    """Reuse an unseen (or least recently used) bank item; generate more when needed."""
    exclude = exclude or set()
    unseen = unseen_items(db, topic_id, level, kinds, exclude)
    # Prefer the most typical kind for the level among unseen items.
    def rank(c: Item) -> int:
        return kinds.index(c.kind) if c.kind in kinds else len(kinds)

    unseen.sort(key=rank)
    if unseen:
        return _mark_used(unseen[0])
    if generate:
        # A diagnostic shows one question per topic: write 2 (one spare), not 3.
        n = 2 if purpose == "generate_diagnostic" else 3
        new = generate_items(db, graph, edges, topic_id, level, kinds, n=n, purpose=purpose)
        if new:
            new.sort(key=rank)
            return _mark_used(new[0])
    candidates = [
        i for i in db.scalars(
            select(Item).where(Item.topic_id == topic_id, Item.level == level, Item.retired.is_(False))
        )
        if i.kind in kinds and i.id not in exclude
    ]
    if candidates:
        def last_used(c: Item) -> datetime:
            return c.last_used_at or datetime.min.replace(tzinfo=UTC)
        return _mark_used(min(candidates, key=last_used))
    return None


# ---------------------------------------------------------------- what a question relies on


def usable_phrase(phrase: str, prompt: str) -> str:
    """A phrase the app can highlight in the rendered question: words that really are in it,
    outside maths and code (those are rendered, so the source text never matches)."""
    phrase = phrase.strip()
    if not phrase or phrase not in prompt or any(ch in phrase for ch in "$\\`"):
        return ""
    return phrase


def breakdown(db: Session, graph: Graph, item: Item) -> list[dict]:
    """The ideas a question relies on (for "New to me"): written with the question when it was
    generated, otherwise worked out now and cached on the item."""
    from sqlalchemy.orm.attributes import flag_modified

    if item.data.get("concepts"):
        return item.data["concepts"]
    topic = graph.topics[item.topic_id]
    prompt = (f"Topic: {topic.name} - {topic.summary}\nLevel: L{item.level}\n\nQuestion:\n{item.prompt}"
              + (f"\n\nOptions: {' | '.join(item.data.get('choices', []))}" if item.kind == "mcq" else ""))
    result = llm.structured("breakdown", prompts.BREAKDOWN, prompt, Breakdown, max_tokens=2000)
    concepts = [{**c.model_dump(), "phrase": usable_phrase(c.phrase, item.prompt)} for c in result.concepts[:6]]
    item.data = {**item.data, "concepts": concepts}
    flag_modified(item, "data")
    db.flush()
    return concepts


# ---------------------------------------------------------------- questions about a finished resource

RESOURCE_KINDS = ["short", "mcq"]


def resource_request(db: Session, graph: Graph, resource: Resource, n: int) -> str:
    """The prompt for questions about a resource, with its text when the page can be read."""
    from swe_tutor.llm.resources import read_page

    topic = graph.topics[resource.topic_id]
    description, text = read_page(resource.url)
    asked = db.scalars(select(Item.prompt).where(Item.resource_id == resource.id)).all()
    return (
        f"Resource: {resource.title} ({resource.kind}{f', {resource.author}' if resource.author else ''})\n"
        f"URL: {resource.url}\n"
        f"Topic it was chosen for: {topic.name} - {topic.summary}\n"
        f"What it covers: {resource.why or '-'}\n"
        f"Page description: {description or '-'}\n\n"
        + (f"Resource text:\n{text}\n\n" if text else "The resource's text isn't available (e.g. it's a video); "
           "use the title and descriptions above.\n\n")
        + f"Write {n} questions. Allowed kinds: {', '.join(RESOURCE_KINDS)}.\n"
        + ("Already asked (don't repeat):\n" + "\n".join(f"- {p[:160]!r}" for p in asked) if asked else "")
    )


def resource_items(db: Session, graph: Graph, resource: Resource, n: int = 4) -> list[Item]:
    """Write and store retrieval questions about a resource the learner finished."""
    prompt = resource_request(db, graph, resource, n)
    batch = llm.structured("generate_items", prompts.RESOURCE_QUIZ_WRITER, prompt, ItemBatch)
    model = llm._config("generate_items")[0]
    rows = []
    for g in batch.items:
        if g.kind not in RESOURCE_KINDS or validate_item(g) is None:
            continue
        # Recognising a fact is recall (L1); explaining an idea in your own words is L2.
        row = _to_row(resource.topic_id, 1 if g.kind == "mcq" else 2, g, model)
        row.resource_id = resource.id
        db.add(row)
        rows.append(row)
    db.flush()
    return rows


def unseen_resource_items(db: Session, resource_id: int, exclude: set[int] | None = None) -> list[Item]:
    exclude = exclude or set()
    items = [i for i in db.scalars(select(Item).where(Item.resource_id == resource_id, Item.retired.is_(False))
                                   .order_by(Item.id)) if i.id not in exclude]
    attempted = set(db.scalars(select(Attempt.item_id).where(Attempt.item_id.in_([i.id for i in items]))))
    return [i for i in items if i.id not in attempted]


def select_resource_item(db: Session, graph: Graph, resource_id: int, exclude: set[int] | None = None,
                         generate: bool = True) -> Item | None:
    """An unanswered question about this resource, writing some first if there are none."""
    unseen = unseen_resource_items(db, resource_id, exclude)
    if unseen:
        return _mark_used(unseen[0])
    resource = db.get(Resource, resource_id)
    if generate and resource is not None and resource.topic_id in graph.topics:
        rows = resource_items(db, graph, resource)
        if rows:
            return _mark_used(rows[0])
    return None


def _mark_used(item: Item) -> Item:
    item.times_used += 1
    item.last_used_at = datetime.now(UTC)
    return item


# ---------------------------------------------------------------- lessons


def cached_lesson(db: Session, topic_id: str, level: int) -> Lesson | None:
    return db.scalars(
        select(Lesson).where(Lesson.topic_id == topic_id, Lesson.level == level).order_by(Lesson.created_at.desc())
    ).first()


def lesson_request(db: Session, graph: Graph, edges: dict[str, int], topic_id: str, level: int, notes: str = "") -> str:
    """The prompt asking for a lesson (the system prompt is prompts.LESSON_WRITER)."""
    topic = graph.topics[topic_id]
    misconceptions = []
    for a in db.scalars(
        select(Attempt).join(Item).where(Item.topic_id == topic_id).order_by(Attempt.created_at.desc()).limit(10)
    ):
        misconceptions += a.feedback.get("misconceptions", [])
    return (
        f"{_topic_context(graph, topic, level, edges)}\n\n"
        f"Write the lesson for this topic at depth L{level}.\n"
        f"Misconceptions this learner has shown on this topic: {json.dumps(misconceptions[:6]) if misconceptions else 'none yet'}\n"
        + (f"\nThe learner's own notes on this topic (build on them, correct them if wrong):\n{notes[:3000]}\n" if notes.strip() else "")
    )


def store_lesson(db: Session, topic_id: str, level: int, style: str, content: LessonContent) -> Lesson:
    lesson = Lesson(topic_id=topic_id, level=level, style=style, content=content.model_dump())
    db.add(lesson)
    db.flush()
    return lesson


def get_lesson(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    topic_id: str,
    level: int,
    style: str,
    notes: str = "",
    regenerate: bool = False,
) -> Lesson:
    if not regenerate:
        cached = cached_lesson(db, topic_id, level)
        if cached is not None:
            return cached
    prompt = lesson_request(db, graph, edges, topic_id, level, notes)
    content = llm.structured("lesson", prompts.LESSON_WRITER, prompt, LessonContent)
    return store_lesson(db, topic_id, level, style, content)
