"""Whether a question is fair to mark and which key concept it tests.

**Fair**: every point a written question is marked on is one idea it asks for, and an open question's
points take any sound answer (the writer is told so, prompts.ITEM_RULES, but doesn't always manage it:
"how would you find it?" marked on undoing it too). Case questions have at most MOST points. A fast
model checks each new one (`check_rubric`); when it finds a point that isn't asked for, a stronger
one decides and repairs the question (`check_rubric_confirm`). A repair is checked once more, and a
question still unfair is dropped. If a check can't run, the question is kept, unmarked.

**Marked on**: the same check names, for a case question from L3 up, what each point marks, in the
question's own words. You see it under the question before answering (session.item_payload).

**Tagged**: a question's `key_concept` is one of its topic's, in the topic's own words, so the
concepts you've shown can be counted. One whose writer left it out is sorted by a fast model
(`tag_concepts`).

Questions from before this wait in the bank, as do ones written while over a limit: `check_bank` goes
through the unused ones a few at a time in the background (the Mac app, api/app.py). It never changes
a question you've been asked, beyond naming its concept.
"""

import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta

from sqlalchemy import case, select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import DRILL_TOPIC_PREFIX
from swe_tutor.db.models import Attempt, Item, StudySession, Topic, Track
from swe_tutor.llm import open_book, prompts
from swe_tutor.llm.client import BudgetExceeded, LLMError, llm
from swe_tutor.llm.schemas import ConceptTags, GeneratedItem, RubricCheck, RubricRepair

log = logging.getLogger(__name__)

CHECK = True  # tests switch it off (conftest): their questions have nothing to judge
KINDS = ("short", "scenario", "critique")  # written, and marked point by point on what was asked
CASES = ("scenario", "critique")  # long answers about a case
LABELLED = (*CASES, "design", "argue")  # say what they're marked on, from LABELLED_FROM up
LABELLED_FROM = 3
RULES = "2"  # the rules a question was checked under (Item.data["rubric_checked"]); older ones are checked again
MAX_LABEL = 90  # characters
MAX_GROWTH = 400  # a repair changes as little as it can: no more characters than this added


@dataclass(frozen=True)
class Written:
    """A written question as the checks read it. checked: its rubric was judged against its prompt;
    marked_on: what each point marks, for the learner ([] when it isn't shown)."""

    kind: str
    prompt: str
    rubric: list[str]
    reference: str = ""
    checked: bool = False
    level: int = 0
    marked_on: list[str] = field(default_factory=list)

    @property
    def most(self) -> int | None:
        """The most points it may have (None: no limit)."""
        return None if self.kind not in CASES else 3 if self.level <= 3 else 4

    @property
    def too_many(self) -> bool:
        return self.most is not None and len(self.rubric) > self.most

    @property
    def labelled(self) -> bool:
        return self.kind in LABELLED and self.level >= LABELLED_FROM


def _describe(w: Written) -> str:
    points = "\n".join(f"{i}. {p}" for i, p in enumerate(w.rubric, 1))
    limit = f"\n\nAt most {w.most} points{f': it has {len(w.rubric)}' if w.too_many else ''}." if w.most else ""
    return f"Question:\n{w.prompt}\n\nPoints it's marked on:\n{points}{limit}"


def _labels(given: list[str], w: Written) -> list[str]:
    """What each point marks, if every one can be shown: one each, short, and not a piece of the answer."""
    labels = [" ".join(x.split()).strip(" .") for x in given]
    if not w.labelled or len(labels) != len(w.rubric) or any(not x or len(x) > MAX_LABEL for x in labels):
        return []
    return [] if any(open_book.shared_run(w.reference, x) for x in labels) else labels


def _flagged(got: RubricCheck | RubricRepair, w: Written) -> bool:
    return any(1 <= i <= len(w.rubric) for i in got.unasked)


_FENCED = re.compile(r"```.*?```", re.DOTALL)


def _repair_problem(w: Written, prompt: str, rubric: list[str]) -> str:
    """Why a repaired question can't be used ('' when it can)."""
    if not prompt or not rubric:
        return "nothing left to ask or mark"
    if replace(w, rubric=rubric).too_many:
        return "it still has too many points"
    if len(prompt) > len(w.prompt) + MAX_GROWTH:
        return "it grew too long"
    if any(block not in prompt for block in _FENCED.findall(w.prompt)):
        return "it changed the question's code"
    if open_book.shared_run(w.reference, prompt) and not open_book.shared_run(w.reference, w.prompt):
        return "it gives the answer away"
    return ""


def fair(w: Written, topic: str | None) -> Written | None:
    """The question, repaired if it marked something it never asked for; None when it can't be. A
    question whose check couldn't run comes back as it was, not `checked`."""

    def check(q: Written) -> RubricCheck:
        return llm.structured("check_rubric", prompts.RUBRIC_CHECKER, _describe(q), RubricCheck, max_tokens=3000, topic=topic)

    def confirm(q: Written) -> RubricRepair:
        text = f"{_describe(q)}\n\nModel answer:\n{q.reference or '-'}"
        return llm.structured("check_rubric_confirm", prompts.RUBRIC_REPAIRER, text, RubricRepair, max_tokens=5000, topic=topic)

    try:
        # A case question goes straight to the stronger model: the fast one passed most of the unfair ones.
        first = None if w.kind in CASES else check(w)
        if first and (w.kind not in KINDS or not _flagged(first, w)):
            return replace(w, checked=True, marked_on=_labels(first.marked_on, w))
        got = confirm(w)
        if not _flagged(got, w) and not w.too_many:
            return replace(w, checked=True, marked_on=_labels(got.marked_on, w))
        prompt = got.prompt.strip() or ("" if _flagged(got, w) else w.prompt)  # only too many points: it may stand
        rubric = [p.strip() for p in got.rubric if p.strip()]
        if problem := _repair_problem(w, prompt, rubric):
            log.info("dropping %s question: it marks what it never asks for (%s), and its repair won't do: %s",
                     w.kind, got.why, problem)
            return None
        repaired = replace(w, prompt=prompt, rubric=rubric, checked=True)
        repaired = replace(repaired, marked_on=_labels(got.marked_on, repaired))
        if _flagged(check(repaired), repaired) and _flagged(confirm(repaired), repaired):
            log.info("dropping %s question: still marks what it never asks for (%s)", w.kind, got.why)
            return None
        log.info("repaired a %s question that marked what it never asked for: %s", w.kind, got.why)
        return repaired
    except LLMError as e:
        log.warning("couldn't check what a question marks (%s); keeping it", e)
        if isinstance(e, BudgetExceeded):  # turned down before Claude is asked: trying again is free
            _done.discard("rubrics")  # check_bank comes back to it
        return w


def fair_item(g: GeneratedItem, level: int, topic: str | None) -> GeneratedItem | None:
    """`fair` for a question just written (generate.validate_item)."""
    w = Written(g.kind, g.prompt, g.rubric, g.reference_answer, level=level)
    if not CHECK or not (g.kind in KINDS or w.labelled):
        return g
    got = fair(w, topic)
    if got is None:
        return None
    g.prompt, g.rubric = got.prompt, got.rubric
    g._rubric_checked, g._marked_on = got.checked, got.marked_on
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


def too_long(item: Item) -> bool:
    """A case question with more points than it may have, still waiting to be checked: generate picks any other first."""
    return item.kind in CASES and item.repo_id is None and item.application_id is None and Written(
        item.kind, item.prompt, list((item.data or {}).get("rubric") or []), level=item.level).too_many


def _unused() -> list:
    """Bank questions you've never answered. One picked for a session that ended first counts: it comes back."""
    return [*_ours(), Item.retired.is_(False),
            ~select(Attempt.id).where(Attempt.item_id == Item.id).exists()]


def _open_states(db: Session) -> list[dict]:
    since = datetime.now(UTC) - timedelta(days=OPEN_SESSION_DAYS)
    return list(db.scalars(select(StudySession.state).where(StudySession.ended_at.is_(None), StudySession.started_at > since)))


def _held(db: Session) -> set[int]:
    """Questions on screen in an open session. One waiting in its queue can change: it's read when it's shown."""
    return {i for state in _open_states(db) if (i := ((state or {}).get("current") or {}).get("item_id"))}


def _coming_up(db: Session) -> set[str]:
    """Topics your open sessions still have to ask about."""
    return {t for state in _open_states(db) for st in [(state or {}).get("current") or {}, *((state or {}).get("queue") or [])]
            if (t := st.get("topic_id"))}


def _next(db: Session, held: set[int], *where, limit: int, first: tuple = ()) -> list[int]:
    q = select(Item.id).where(*_unused(), *where)
    if held:
        q = q.where(Item.id.not_in(held))
    return list(db.scalars(q.order_by(*first, Item.topic_id, Item.id).limit(limit)))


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


def _over_limit() -> list[str]:
    """Subjects over a monthly limit of their own, whose questions Claude can't check until there's room again."""
    from swe_tutor.db.base import session_scope
    from swe_tutor.llm import client

    with session_scope() as db:
        every = list(db.scalars(select(Track.subject_id).distinct()))
    return [sid for sid in every if client.budget_status(sid)["subject"]["exceeded"]]


def _check_rubrics() -> int:
    from swe_tutor.db.base import session_scope
    from swe_tutor.llm.generate import phone_fit, usable_phrase

    full = _over_limit()
    with session_scope() as db:
        under = Item.data["rubric_checked"].as_string()
        waiting = (Item.kind.in_(KINDS) | (Item.kind.in_(LABELLED) & (Item.level >= LABELLED_FROM)),
                   under.is_(None) | (under != RULES),
                   # A subject over its own limit: its questions wait, without holding up the others'.
                   Item.topic_id.not_in(select(Topic.id).join(Track, Topic.track_id == Track.id)
                                        .where(Track.subject_id.in_(full))))
        if not _next(db, set(), *waiting, limit=1):  # (one on screen counts: it waits its turn)
            if not full:
                _done.add("rubrics")
            return 0
        # Case questions ask the most: first, and of each the ones your session is about to ask.
        ids = _next(db, _held(db), *waiting, limit=RUBRICS_AT_ONCE,
                    first=(case((Item.kind.in_(LABELLED), 0), else_=1),
                           case((Item.topic_id.in_(_coming_up(db)), 0), else_=1)))
        todo = [(it.id, it.topic_id, Written(it.kind, it.prompt, list((it.data or {}).get("rubric") or []),
                                             (it.data or {}).get("reference_answer") or "", level=it.level))
                for it in db.scalars(select(Item).where(Item.id.in_(ids)))] if ids else []
    changes = []
    for item_id, topic_id, was in todo:
        now = fair(was, topic_id) if was.rubric else replace(was, checked=True)  # no points: marked on its model answer
        if now is not None and not now.checked:
            break  # Claude can't run just now: the rest wait for next time

        def change(item: Item, was=was, now=now) -> None:
            if now is None:
                _set(item, rubric_checked=RULES)
                item.retired = True
                return
            if (now.prompt, now.rubric) != (was.prompt, was.rubric):
                ideas = [{**c, "phrase": usable_phrase(c.get("phrase") or "", now.prompt)} for c in item.data.get("concepts") or []]
                _set(item, rubric=now.rubric, concepts=ideas,
                     before_repair=item.data.get("before_repair") or {"prompt": was.prompt, "rubric": was.rubric})
                item.prompt = now.prompt
                if item.data.get("format") == "phone" and not phone_fit(Item(kind=item.kind, prompt=item.prompt, data={
                        **item.data, "format": None}), ""):
                    item.retired = True
            _set(item, rubric_checked=RULES, marked_on=now.marked_on)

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
