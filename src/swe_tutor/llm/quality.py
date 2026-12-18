"""Whether a question is fair to mark and which key concept it tests.

**Fair**: every point a written question is marked on is something it asks for (the writer is told
so, prompts.ITEM_RULES, but doesn't always manage it: "what does X do?" marked on X's cost too). A fast
model checks each new one (`check_rubric`); when it finds a point that isn't asked for, a stronger
one decides and repairs the question (`check_rubric_confirm`). A repair is checked once more, and a
question still unfair is dropped. If a check can't run, the question is kept, unmarked.

**Tagged**: a question's `key_concept` is one of its topic's, in the topic's own words, so the
concepts you've shown can be counted. One whose writer left it out is sorted by a fast model
(`tag_concepts`).

Questions from before this wait in the bank: `check_bank` goes through the unused ones a few at a time
in the background (the Mac app, api/app.py). It never changes a question you've been asked, beyond
naming its concept.
"""

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import DRILL_TOPIC_PREFIX
from swe_tutor.db.models import Attempt, Item, StudySession, Topic
from swe_tutor.llm import open_book, prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import ConceptTags, GeneratedItem, RubricCheck, RubricRepair

log = logging.getLogger(__name__)

CHECK = True  # tests switch it off (conftest): their questions have nothing to judge
KINDS = ("short", "scenario", "critique")  # written, and marked point by point on what was asked
MAX_GROWTH = 400  # a repair changes as little as it can: no more characters than this added


@dataclass(frozen=True)
class Written:
    """A written question as the checks read it. checked: its rubric was judged against its prompt."""

    kind: str
    prompt: str
    rubric: list[str]
    reference: str = ""
    checked: bool = False


def _describe(w: Written) -> str:
    points = "\n".join(f"{i}. {p}" for i, p in enumerate(w.rubric, 1))
    return f"Question:\n{w.prompt}\n\nPoints it's marked on:\n{points}"


def _flagged(got: RubricCheck | RubricRepair, w: Written) -> bool:
    return any(1 <= i <= len(w.rubric) for i in got.unasked)


_FENCED = re.compile(r"```.*?```", re.DOTALL)


def _repair_problem(w: Written, prompt: str, rubric: list[str]) -> str:
    """Why a repaired question can't be used ('' when it can)."""
    if not prompt or not rubric:
        return "nothing left to ask or mark"
    if len(prompt) > len(w.prompt) + MAX_GROWTH:
        return "it grew too long"
    if any(block not in prompt for block in _FENCED.findall(w.prompt)):
        return "it changed the question's code"
    if open_book.shared_run(w.reference, prompt) and not open_book.shared_run(w.reference, w.prompt):
        return "it gives the answer away"
    return ""


def fair(w: Written, topic: str | None = None) -> Written | None:
    """The question, repaired if it marked something it never asked for; None when it can't be. A
    question whose check couldn't run comes back as it was, not `checked`."""

    def check(q: Written) -> RubricCheck:
        return llm.structured("check_rubric", prompts.RUBRIC_CHECKER, _describe(q), RubricCheck, max_tokens=3000, topic=topic)

    def confirm(q: Written) -> RubricRepair:
        text = f"{_describe(q)}\n\nModel answer:\n{q.reference or '-'}"
        return llm.structured("check_rubric_confirm", prompts.RUBRIC_REPAIRER, text, RubricRepair, max_tokens=5000, topic=topic)

    try:
        if not _flagged(check(w), w):
            return replace(w, checked=True)
        got = confirm(w)
        if not _flagged(got, w):
            return replace(w, checked=True)
        prompt, rubric = got.prompt.strip(), [p.strip() for p in got.rubric if p.strip()]
        if problem := _repair_problem(w, prompt, rubric):
            log.info("dropping %s question: it marks what it never asks for (%s), and its repair won't do: %s",
                     w.kind, got.why, problem)
            return None
        repaired = replace(w, prompt=prompt, rubric=rubric, checked=True)
        if _flagged(check(repaired), repaired) and _flagged(confirm(repaired), repaired):
            log.info("dropping %s question: still marks what it never asks for (%s)", w.kind, got.why)
            return None
        log.info("repaired a %s question that marked what it never asked for: %s", w.kind, got.why)
        return repaired
    except LLMError as e:
        log.warning("couldn't check what a question marks (%s); keeping it", e)
        return w


def fair_item(g: GeneratedItem) -> GeneratedItem | None:
    """`fair` for a question just written (generate.validate_item)."""
    if not CHECK or g.kind not in KINDS:
        return g
    got = fair(Written(g.kind, g.prompt, g.rubric, g.reference_answer))
    if got is None:
        return None
    g.prompt, g.rubric = got.prompt, got.rubric
    g._rubric_checked = got.checked
    return g


# ---------------------------------------------------------------- key concepts


def _plain(text: str) -> str:
    words = re.findall(r"[a-z0-9]+", text.lower())
    words = words[1:] if len(words) > 1 and words[0] in ("the", "a", "an") else words
    return " ".join(w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words)


def match(concept: str, concepts: list[str]) -> str:
    """The topic's own wording of a key concept, forgiving case, punctuation, plurals and "the"; '' if it isn't one."""
    if concept in concepts:
        return concept
    mine = _plain(concept)
    return next((c for c in concepts if mine and _plain(c) == mine), "")


def _set(item: Item, **data: object) -> None:
    item.data = {**(item.data or {}), **data}  # a new dict, so the ORM sees the change


def normalise(items: list[Item], topic: Topic) -> list[Item]:
    """Put each question's concept in the topic's own words. The ones left with none."""
    if not topic.key_concepts:
        return []
    for it in items:
        mine = (it.data or {}).get("key_concept") or ""
        if (concept := match(mine, topic.key_concepts)) != mine:
            _set(it, key_concept=concept)
    return [it for it in items if not it.data.get("key_concept")]


def inherit(items: list[Item], topic: Topic, missed: Item) -> None:
    """A re-test is on the same idea as the question it re-tests."""
    if concept := match((missed.data or {}).get("key_concept") or "", topic.key_concepts or []):
        for it in items:
            _set(it, key_concept=concept)


def sort_by_concept(items: list[Item], topic_id: str, concepts: list[str]) -> list[str] | None:
    """The key concept each question tests ('' for none of them), in one request; None if it couldn't run."""
    text = ("Key concepts:\n" + "\n".join(f"- {c}" for c in concepts) + "\n\n"
            + "\n\n".join(open_book.describe(n, it) for n, it in enumerate(items, 1)))
    try:
        got = llm.structured("tag_concepts", prompts.CONCEPT_TAGGER, text, ConceptTags,
                             max_tokens=1500 + 60 * len(items), topic=topic_id)
    except LLMError as e:
        log.warning("couldn't work out which concepts %d questions test: %s", len(items), e)
        return None
    by_index = {t.index: match(t.key_concept, concepts) for t in got.tags}
    return [by_index.get(n, "") for n in range(1, len(items) + 1)]


def tag(items: list[Item], topic: Topic) -> None:
    """Every question's key concept: the topic's wording of what its writer said, or worked out now."""
    blank = normalise(items, topic)
    if not (CHECK and blank):
        return
    found = sort_by_concept(blank, topic.id, topic.key_concepts)
    for it, concept in zip(blank, found or [], strict=False):
        _set(it, key_concept=concept, concept_checked=True)


# ---------------------------------------------------------------- the bank, in the background

EVERY_S = 300
RUBRICS_AT_ONCE = 6
TAGS_AT_ONCE = 12
TAG_REQUESTS = 4  # one topic's questions each
OPEN_SESSION_DAYS = 7  # a session left open longer isn't coming back to the questions it held

_done: set[str] = set()  # what's been gone through since the app started: new questions are checked as written


def _ours() -> list:
    """The learning bank: not a codebase's questions or an interview drill's, which have their own rules."""
    return [Item.application_id.is_(None), Item.repo_id.is_(None), Item.topic_id.not_like(f"{DRILL_TOPIC_PREFIX}%")]


def _unused() -> list:
    """Bank questions never asked: not answered and not served."""
    return [*_ours(), Item.retired.is_(False), Item.times_used == 0,
            ~select(Attempt.id).where(Attempt.item_id == Item.id).exists()]


def _held(db: Session) -> set[int]:
    """Questions an open session has on screen or set aside (a lesson's checks aren't marked as used)."""
    from swe_tutor.engine.session import session_item_ids

    since = datetime.now(UTC) - timedelta(days=OPEN_SESSION_DAYS)
    return {i for s in db.scalars(select(StudySession).where(StudySession.ended_at.is_(None), StudySession.started_at > since))
            for i in session_item_ids(s)}


def _next(db: Session, held: set[int], *where, limit: int) -> list[int]:
    q = select(Item.id).where(*_unused(), *where)
    if held:
        q = q.where(Item.id.not_in(held))
    return list(db.scalars(q.order_by(Item.topic_id, Item.id).limit(limit)))


def _apply(changes: list[tuple[int, str, Callable[[Item], None]]]) -> int:
    """Change bank questions (id, prompt as it was read, change), each only if it's still as it was
    and still unasked. One session for the lot, so open sessions are read once. How many changed."""
    from swe_tutor.db.base import session_scope

    if not changes:
        return 0
    with session_scope() as db:
        held = _held(db)
        items = {it.id: it for it in db.scalars(select(Item).where(Item.id.in_([i for i, _, _ in changes]), *_unused()))}
        todo = [(items[i], change) for i, prompt, change in changes
                if i in items and i not in held and items[i].prompt == prompt]
        for item, change in todo:
            change(item)
        return len(todo)


def check_bank() -> int:
    """Check the next few unused questions, and tag the next few without a concept. How many changed
    or were marked as done. Waits while the budget is spent or the shared database's reads are being saved."""
    from swe_tutor.db import meter
    from swe_tutor.llm import client

    if not CHECK or _done >= {"rubrics", "concepts"} or meter.saving() or client.budget_status()["exceeded"]:
        return 0
    n = _check_rubrics()
    for _ in range(TAG_REQUESTS):
        if not (tagged := _tag_bank()):
            break
        n += tagged
    return n


def _check_rubrics() -> int:
    from swe_tutor.db.base import session_scope
    from swe_tutor.llm.generate import phone_fit, usable_phrase

    with session_scope() as db:
        ids = _next(db, _held(db), Item.kind.in_(KINDS), Item.data["rubric_checked"].as_string().is_(None),
                    limit=RUBRICS_AT_ONCE)
        todo = [(it.id, it.topic_id, Written(it.kind, it.prompt, list((it.data or {}).get("rubric") or []),
                                             (it.data or {}).get("reference_answer") or ""))
                for it in db.scalars(select(Item).where(Item.id.in_(ids)))] if ids else []
    if not todo:
        _done.add("rubrics")
    changes = []
    for item_id, topic_id, was in todo:
        now = fair(was, topic_id) if was.rubric else replace(was, checked=True)  # no points: marked on its model answer
        if now is not None and not now.checked:
            break  # Claude can't run just now: the rest wait for next time

        def change(item: Item, was=was, now=now) -> None:
            if now is None:
                _set(item, rubric_checked=True)
                item.retired = True
                return
            if (now.prompt, now.rubric) != (was.prompt, was.rubric):
                ideas = [{**c, "phrase": usable_phrase(c.get("phrase") or "", now.prompt)} for c in item.data.get("concepts") or []]
                _set(item, rubric=now.rubric, concepts=ideas, before_repair={"prompt": was.prompt, "rubric": was.rubric})
                item.prompt = now.prompt
                if item.data.get("format") == "phone" and not phone_fit(Item(kind=item.kind, prompt=item.prompt, data={
                        **item.data, "format": None}), ""):
                    item.retired = True
            _set(item, rubric_checked=True)

        changes.append((item_id, was.prompt, change))
    return _apply(changes)


def _tag_bank() -> int:
    """Tag the next few questions without a concept, one topic's at a time. Answered ones too, and first:
    only the tag is added, and the concepts you got right then count (gates.credit_tagged)."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.engine import gates

    concept = Item.data["key_concept"].as_string()
    answered = select(Attempt.id).where(Attempt.item_id == Item.id, Attempt.discounted.is_(False)).exists()
    with session_scope() as db:
        first = db.execute(select(Item.topic_id, answered).where(
            *_ours(), Item.retired.is_(False) | answered, Item.data["concept_checked"].as_string().is_(None),
            concept.is_(None) | (concept == "")).order_by(answered.desc(), Item.topic_id).limit(1)).first()
        if first is None:
            _done.add("concepts")
            return 0
        topic = db.get(Topic, first.topic_id)
        rows = db.scalars(select(Item).where(
            *_ours(), Item.topic_id == topic.id, Item.retired.is_(False) | answered,
            Item.data["concept_checked"].as_string().is_(None), concept.is_(None) | (concept == ""))
            .order_by(answered.desc(), Item.id).limit(TAGS_AT_ONCE))
        concepts = list(topic.key_concepts or [])
        todo = [Item(id=it.id, topic_id=it.topic_id, level=it.level, kind=it.kind, prompt=it.prompt, data=dict(it.data or {}))
                for it in rows]
    found = sort_by_concept(todo, todo[0].topic_id, concepts) if concepts else [""] * len(todo)
    if found is None:
        return 0
    with session_scope() as db:
        named = dict(zip((it.id for it in todo), found, strict=True))
        for item in db.scalars(select(Item).where(Item.id.in_(named))):
            _set(item, key_concept=named[item.id], concept_checked=True)
        db.flush()
        gates.credit_tagged(db, [i for i, c in named.items() if c])
    return len(todo)
