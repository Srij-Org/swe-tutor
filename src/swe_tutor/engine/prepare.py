"""Prepare questions and lessons ahead of time, in parallel, so the learner rarely waits.

Writing a question takes Claude a few seconds. Instead of writing each one when it's needed, a
small pool of worker threads writes everything a session will need as soon as it's known:

- an active session: every queued step's lesson and questions, nearest first;
- a diagnostic: the questions the next three answers could lead to (both outcomes of each),
  then every other topic that is still uncertain;
- the Today page: the session that "Start" would create, so starting is instant.

Jobs sit in a priority queue keyed by what they make, so the same thing is never queued twice,
and a more urgent request moves a queued job up. Preparation never touches session state: it
only adds unseen items to the bank and lessons to the cache, which `session.current()` picks
up. When a request needs something a worker is writing right now, `wait_for()` waits for it
instead of writing it twice; when it's only queued, the request takes it over.
"""

import copy
import heapq
import itertools
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from functools import partial
from typing import Any

from sqlalchemy import event, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from swe_tutor import scope
from swe_tutor.capabilities import cloud
from swe_tutor.curriculum.loader import REPO_TOPIC_PREFIX, is_drill_topic, is_repo_track
from swe_tutor.db import leases
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import Attempt, Lesson, Resource, StudySession, Topic
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import diagnostic, gates, languages, lesson_help, mastery
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import code_notes, generate
from swe_tutor.llm.client import LLMError, NoAPIKey, NoCredits, RateLimited, SubscriptionUnavailable

log = logging.getLogger(__name__)

# Lower runs sooner. Session jobs add the step's position, so nearer steps come first.
PRIORITY_SESSION = 0
PRIORITY_DIAGNOSTIC_REST = 50
PRIORITY_PLANNED = 100
PRIORITY_BACKGROUND = 200

RATE_LIMIT_PAUSE = 30.0  # seconds all workers wait after a rate limit
BLOCK_SECONDS = 120.0  # after "no credits" / "no key", stop preparing for a while

ITEM_STEPS = {"review", "practice", "try_first", "remediation", "recall", "diagnostic", "pretest", "coding", "testout"}
MIN_BATCH, MAX_BATCH = 2, 5  # questions per generation call
RESOURCE_QUESTIONS = 4  # per finished resource: two next session, one a week later, one spare


# ---------------------------------------------------------------- the worker pool


@dataclass(order=True)
class Job:
    priority: float
    seq: int
    key: tuple = field(compare=False)
    fn: Callable[[], Any] = field(compare=False)
    retries: int = field(default=0, compare=False)
    cancelled: bool = field(default=False, compare=False)


class Preparer:
    """A priority queue of preparation jobs and the daemon threads that run them.

    With no threads started (tests), jobs wait in the queue until `drain()` runs them.
    """

    def __init__(self) -> None:
        self._cv = threading.Condition()
        self._heap: list[Job] = []
        self._queued: dict[tuple, Job] = {}
        self._running: dict[tuple, threading.Event] = {}
        self._seq = itertools.count()
        self._workers: list[threading.Thread] = []
        self._timers: list[threading.Thread] = []
        self._stopping = threading.Event()
        self._paused_until = 0.0
        self._blocked_until = 0.0
        self.last_error: str | None = None
        self.finished = 0  # jobs run so far: what's ready changes only when one finishes

    # ------------------------------------------------------------ queue

    def submit(self, key: tuple, fn: Callable[[], Any], priority: float, retries: int = 0,
               cloud_ok: bool = False) -> bool:
        """Queue `fn` under `key`. A key that's already queued only moves if this is more urgent.
        On the phone's deployment only jobs marked cloud_ok are taken (writing its questions), and
        they run inline (drain) after the request that asked for them."""
        if cloud() and not cloud_ok:
            return False
        with self._cv:
            if time.monotonic() < self._blocked_until or key in self._running:
                return False
            old = self._queued.get(key)
            if old is not None:
                if priority >= old.priority:
                    return False
                old.cancelled = True  # left in the heap and skipped when popped
            job = Job(priority, next(self._seq), key, fn, retries)
            self._queued[key] = job
            heapq.heappush(self._heap, job)
            self._cv.notify()
            return True

    def pending(self, key: tuple) -> bool:
        """Whether a job for `key` is queued or running."""
        with self._cv:
            return key in self._queued or key in self._running

    def _pop(self) -> Job | None:
        """The most urgent live job, now marked running. The caller holds the lock."""
        while self._heap:
            job = heapq.heappop(self._heap)
            if not job.cancelled:
                del self._queued[job.key]
                self._running[job.key] = threading.Event()
                return job
        return None

    def wait_for(self, key: tuple, timeout: float = 120.0) -> None:
        """For a request that needs `key` now: wait while a worker is producing it. If it's only
        queued, withdraw it, so the caller produces it straight away instead of queueing behind."""
        with self._cv:
            job = self._queued.pop(key, None)
            if job is not None:
                job.cancelled = True
            ev = self._running.get(key)
        if ev is not None:
            ev.wait(timeout)

    def clear(self) -> None:
        with self._cv:
            for job in self._queued.values():
                job.cancelled = True
            self._queued.clear()
            self._heap.clear()

    # ------------------------------------------------------------ running jobs

    def _run(self, job: Job) -> None:
        from swe_tutor.db import metrics

        retry = False
        try:
            with metrics.source(f"job:{job.key[0]}"):
                job.fn()
            self.last_error = None
        except RateLimited as e:
            log.info("rate limited while preparing %s; pausing", job.key)
            with self._cv:
                self._paused_until = time.monotonic() + RATE_LIMIT_PAUSE
            self.last_error = str(e)
            retry = job.retries < 1
        except (NoCredits, NoAPIKey, SubscriptionUnavailable) as e:
            log.warning("preparation stopped: %s", e)
            self.clear()
            with self._cv:
                self._blocked_until = time.monotonic() + BLOCK_SECONDS
            self.last_error = str(e)
        except LLMError as e:
            log.info("preparing %s skipped: %s", job.key, e)  # the step itself will surface it
        except Exception:
            log.exception("preparing %s failed", job.key)
        finally:
            with self._cv:
                self.finished += 1
                ev = self._running.pop(job.key, None)
            if ev is not None:
                ev.set()
        if retry:
            self.submit(job.key, job.fn, job.priority, retries=job.retries + 1)

    def _next_job(self) -> Job | None:
        with self._cv:
            while not self._stopping.is_set():
                pause = self._paused_until - time.monotonic()
                if pause > 0:
                    self._cv.wait(pause)
                    continue
                job = self._pop()
                if job is not None:
                    return job
                self._cv.wait()
        return None

    def _work(self) -> None:
        while (job := self._next_job()) is not None:
            self._run(job)

    def drain(self, budget_s: float | None = None) -> int:
        """Run queued jobs in this thread (tests, the phone's deployment): all of them, or as many
        as start within `budget_s` seconds."""
        n = 0
        deadline = None if budget_s is None else time.monotonic() + budget_s
        while deadline is None or time.monotonic() < deadline:
            with self._cv:
                job = self._pop()
            if job is None:
                return n
            self._run(job)
            n += 1
        return n

    # ------------------------------------------------------------ lifecycle

    def start(self, workers: int) -> None:
        if any(t.is_alive() for t in self._workers):
            return
        self._stopping.clear()
        self._workers = [threading.Thread(target=self._work, name=f"prepare-{i}", daemon=True)
                         for i in range(max(1, workers))]
        for t in self._workers:
            t.start()

    def every(self, seconds: float, key: tuple, fn: Callable[[], Any]) -> None:
        """Queue `fn` now and then every `seconds`, at background priority."""

        def tick() -> None:
            while True:
                self.submit(key, fn, PRIORITY_BACKGROUND)
                if self._stopping.wait(seconds):
                    return

        t = threading.Thread(target=tick, name=f"prepare-every-{key[0]}", daemon=True)
        self._timers.append(t)
        t.start()

    def stop(self) -> None:
        self._stopping.set()
        with self._cv:
            self._cv.notify_all()
        for t in self._workers + self._timers:
            t.join(timeout=2)
        self._workers, self._timers = [], []

    def reset(self) -> None:
        """Stop, forget everything and unblock (tests)."""
        self.stop()
        self.clear()
        with self._cv:
            self._running.clear()
            self._paused_until = self._blocked_until = 0.0
        self.last_error = None
        _STATUS_CACHE.clear()
        _code_explained.clear()  # (lesson ids are another database's)

    def unblock(self) -> None:
        """Try again now (e.g. after the API key or credits were fixed)."""
        with self._cv:
            self._blocked_until = self._paused_until = 0.0
        self.last_error = None

    def status(self) -> dict[str, Any]:
        with self._cv:
            return {"queued": len(self._queued), "running": len(self._running), "last_error": self.last_error,
                    "workers": sum(t.is_alive() for t in self._workers)}


preparer = Preparer()
wait_for = preparer.wait_for


def start(workers: int | None = None) -> None:
    if workers is None:
        with session_scope() as db:
            workers = int(get_setting(db, "generation_concurrency"))
    preparer.start(workers)


# ---------------------------------------------------------------- what a set of steps needs


def items_key(topic_id: str, level: int, kinds: list[str], phone: bool = False) -> tuple:
    """Phone stock is its own: questions that fit a phone are a subset of the topic's."""
    return ("items", topic_id, level, tuple(kinds), "phone") if phone else ("items", topic_id, level, tuple(kinds))


def lesson_key(topic_id: str, level: int, since: str | None = None) -> tuple:
    """since: a re-teach, which needs a lesson written after that time (engine/pace.py)."""
    return ("lesson", topic_id, level, since) if since else ("lesson", topic_id, level)


def code_notes_key(lesson_id: int) -> tuple:
    """Explanations for a stored lesson's code (llm/code_notes.py). Never waited on: the lesson is
    shown without them meanwhile."""
    return ("code_notes", lesson_id)


def resource_key(resource_id: int) -> tuple:
    return ("resource", resource_id)


def retest_key(attempt_id: int) -> tuple:
    return ("retest", attempt_id)


def reteach_key(attempt_id: int) -> tuple:
    return ("reteach_card", attempt_id)


def build_key(topics: list[str]) -> tuple:
    return ("build", *topics)


def interview_key(step: dict[str, Any]) -> tuple:
    """An interview slot: its application, round, topic, level and kind of source."""
    from swe_tutor.engine import interview

    return interview.slot_key(step)


def step_key(graph: Graph, step: dict[str, Any]) -> tuple:
    """The preparation job that makes what this step needs."""
    if step.get("resource_id"):
        return resource_key(step["resource_id"])
    if step["type"] == "retest":
        return retest_key(step["of"])
    if step["type"] == "reteach_card":
        return reteach_key(step["of"])
    if step["type"] == "build":
        return build_key(step["topics"])
    if step["type"] == "lesson":
        return lesson_key(step["topic_id"], step["level"], step.get("reteach"))
    if step["type"] == "interview":
        return interview_key(step)
    if step["type"] == "leetcode":
        return ("leetcode", step["slug"])  # solved on LeetCode: nothing to write
    return items_key(step["topic_id"], step["level"], _step_kinds(graph, step), bool(step.get("phone")))


@dataclass
class Need:
    """Something steps need that isn't prepared yet: a lesson, or `want` unseen questions."""

    kind: str  # "items" | "lesson" | "resource" (questions about a finished resource) | "retest" | "build" | "interview"
    # | "code_notes" (explaining the code in a stored lesson)
    topic_id: str
    level: int
    position: int  # index of the first step that needs it
    kinds: list[str] = field(default_factory=list)
    want: int = 0
    purpose: str = "generate_items"
    style: str = "worked"
    resource_id: int | None = None
    attempt_id: int | None = None  # retest: the answer to re-test; reteach_card: the second miss
    topics: tuple[str, ...] = ()  # build: the topics it combines
    phone: bool = False  # items: questions that fit a phone (generate.phone_fit)
    since: str | None = None  # lesson: a re-teach, written after this time
    step: dict[str, Any] | None = None  # interview: the slot to write for
    lesson_id: int | None = None  # code_notes: the stored lesson
    concepts: tuple[str, ...] = ()  # items: key concepts the level still needs, a question on each

    @property
    def key(self) -> tuple:
        if self.kind == "code_notes":
            return code_notes_key(self.lesson_id)
        if self.kind == "resource":
            return resource_key(self.resource_id)
        if self.kind == "retest":
            return retest_key(self.attempt_id)
        if self.kind == "reteach_card":
            return reteach_key(self.attempt_id)
        if self.kind == "build":
            return build_key(list(self.topics))
        if self.kind == "lesson":
            return lesson_key(self.topic_id, self.level, self.since)
        if self.kind == "interview":
            return interview_key(self.step or {})
        return items_key(self.topic_id, self.level, self.kinds, self.phone)


def _step_kinds(graph: Graph, step: dict[str, Any]) -> list[str]:
    if step.get("kinds"):  # a step that asks for particular kinds (the coding block)
        return step["kinds"]
    topic = graph.topics[step["topic_id"]]
    return generate.kinds_for_step(topic.track_id, step["type"], step["level"], lab=topic.lab)


def needs(db: Session, graph: Graph, steps: list[dict[str, Any]], exclude: set[int]) -> list[Need]:
    """What's missing for `steps` to be served without waiting, nearest first.

    Each (topic, level, kinds) wants one unseen question per step that will draw on it, plus
    one spare (so a skipped or extra practice question never waits).
    """
    wanted: dict[tuple, Need] = {}
    to_show = gates.to_show(db, graph, steps)
    for pos, step in enumerate(steps):
        if step["topic_id"] not in graph.topics:
            continue
        if step["type"] == "lesson":
            lesson_id = generate.latest_lesson_id(db, step["topic_id"], step["level"], since=step.get("reteach"))
            if lesson_id is not None and lesson_id not in _code_notes_gave_up and not _explained(db, lesson_id):
                # from before code notes
                wanted.setdefault(code_notes_key(lesson_id), Need("code_notes", step["topic_id"], step["level"], pos,
                                                                  lesson_id=lesson_id))
        if is_repo_track(graph.topics[step["topic_id"]].track_id):
            continue  # a codebase's questions and lessons all come from its bank, never written here
        if step.get("resource_id") and not step.get("item_id"):
            need = wanted.setdefault(resource_key(step["resource_id"]), Need(
                "resource", step["topic_id"], step["level"], pos, want=1, resource_id=step["resource_id"]))
            need.want += 1
        elif step["type"] == "lesson":
            need = Need("lesson", step["topic_id"], step["level"], pos, style=step.get("style", "worked"),
                        since=step.get("reteach"))
            wanted.setdefault(need.key, need)
        elif step["type"] == "retest" and not step.get("item_id"):
            need = Need("retest", step["topic_id"], step["level"], pos, attempt_id=step["of"])
            wanted.setdefault(need.key, need)
        elif step["type"] == "reteach_card":
            need = Need("reteach_card", step["topic_id"], step["level"], pos, attempt_id=step["of"])
            wanted.setdefault(need.key, need)
        elif step["type"] == "build" and not step.get("item_id"):
            need = Need("build", step["topic_id"], step["level"], pos, topics=tuple(step["topics"]))
            wanted.setdefault(need.key, need)
        elif step["type"] == "interview" and not step.get("item_id"):
            need = wanted.setdefault(interview_key(step), Need("interview", step["topic_id"], step["level"], pos,
                                                               step=step))
            need.want += 1
        elif step["type"] in ITEM_STEPS and not step.get("item_id"):
            kinds = _step_kinds(graph, step)
            purpose = "generate_diagnostic" if step["type"] == "diagnostic" else "generate_items"
            phone = bool(step.get("phone"))
            need = wanted.setdefault(items_key(step["topic_id"], step["level"], kinds, phone),
                                     Need("items", step["topic_id"], step["level"], pos, kinds, 1, purpose,
                                          phone=phone))
            need.want += 1
            if gates.aimed(step):
                need.concepts = tuple(to_show.get((step["topic_id"], step["level"]), ()))
    missing = []
    bank = generate.load_bank(db, {(n.topic_id, n.level) for n in wanted.values() if n.kind == "items"})
    for need in wanted.values():
        if need.kind == "code_notes":
            missing.append(need)  # found missing above
        elif need.kind == "resource":
            if len(generate.unseen_resource_items(db, need.resource_id, exclude)) < need.want:
                missing.append(need)
        elif need.kind == "lesson":
            if not generate.has_lesson(db, need.topic_id, need.level, since=need.since):
                missing.append(need)
        elif need.kind == "retest":
            if not generate.retest_item_ids(db, need.attempt_id, exclude):
                missing.append(need)
        elif need.kind == "reteach_card":
            if lesson_help.reteach_card(db, need.topic_id, need.level, need.attempt_id) is None:
                missing.append(need)
        elif need.kind == "build":
            if not generate.build_items(db, list(need.topics), exclude):
                missing.append(need)
        elif need.kind == "interview":
            from swe_tutor.engine import interview

            if len(interview.unseen_for_slot(db, need.step or {}, exclude)) < need.want:
                missing.append(need)
        elif _short(need, generate.unseen_items(db, need.topic_id, need.level, need.kinds, exclude, bank, phone=need.phone,
                                                track_id=graph.topics[need.topic_id].track_id))[0]:
            missing.append(need)
    return sorted(missing, key=lambda n: n.position)


def _short(need: Need, unseen: list) -> tuple[int, list[str]]:
    """How many more questions a need takes, and the key concepts among them: one waiting for each
    concept its steps will ask about (`want` counts a spare), and `want` in all."""
    have = {(i.data or {}).get("key_concept") for i in unseen}
    lacking = [c for c in need.concepts[: max(1, need.want - 1)] if c not in have]
    return max(need.want - len(unseen), len(lacking)), lacking


def readiness(db: Session, graph: Graph, steps: list[dict[str, Any]], exclude: set[int]) -> list[bool]:
    """Whether each step could be served right now without asking Claude for anything."""
    stock: dict[tuple, int] = {}
    out = []
    bank = generate.load_bank(db, {(st["topic_id"], st["level"]) for st in steps if st["type"] in ITEM_STEPS
                                   and not st.get("item_id") and not st.get("resource_id")})
    to_show = gates.to_show(db, graph, steps)
    concepts: dict[tuple, list[int]] = {}  # practice at a level: [concepts still to ask about, how many have a question]
    for step in steps:
        if step.get("resource_id") and not step.get("item_id"):
            key = resource_key(step["resource_id"])
            if key not in stock:
                stock[key] = len(generate.unseen_resource_items(db, step["resource_id"], exclude))
            out.append(stock[key] > 0)
            stock[key] -= 1
        elif step["type"] == "lesson":
            out.append(generate.has_lesson(db, step["topic_id"], step["level"], since=step.get("reteach")))
        elif step["type"] == "retest" and not step.get("item_id"):
            out.append(bool(generate.retest_item_ids(db, step["of"], exclude)))
        elif step["type"] == "reteach_card":
            out.append(is_repo_track(graph.topics[step["topic_id"]].track_id)  # its own lesson, shown again
                       or lesson_help.reteach_card(db, step["topic_id"], step["level"], step["of"]) is not None)
        elif step["type"] == "build" and not step.get("item_id"):
            out.append(bool(generate.build_items(db, step["topics"], exclude)))
        elif step["type"] == "interview" and not step.get("item_id"):
            from swe_tutor.engine import interview

            key = interview_key(step)
            if key not in stock:
                stock[key] = len(interview.unseen_for_slot(db, step, exclude))
            out.append(stock[key] > 0)
            stock[key] -= 1
        elif step["type"] in ITEM_STEPS and not step.get("item_id"):
            kinds = _step_kinds(graph, step)
            phone = bool(step.get("phone"))
            key = items_key(step["topic_id"], step["level"], kinds, phone)
            if key not in stock:
                unseen = generate.unseen_items(db, step["topic_id"], step["level"], kinds, exclude, bank, phone=phone,
                                               track_id=graph.topics[step["topic_id"]].track_id)
                stock[key] = len(unseen)
                left = to_show.get((step["topic_id"], step["level"]), [])
                concepts[key] = [len(left), len(set(left) & {(i.data or {}).get("key_concept") for i in unseen})]
            ask, waiting = concepts[key]
            # A practice question is on a concept still to show while there are any (select_item).
            on_concept = step["type"] == "practice" and ask > 0
            out.append(stock[key] > 0 and (waiting > 0 or not on_concept))
            if on_concept:
                concepts[key] = [ask - 1, waiting - 1]
            stock[key] -= 1
        else:
            out.append(True)  # explanations, and steps whose question is already chosen
    return out


# ---------------------------------------------------------------- jobs


def _write_items(need: Need, exclude: frozenset[int]) -> None:
    with session_scope() as db:
        graph = load_graph(db)
        edges = mastery.topic_edges(db)
        track_id = graph.topics[need.topic_id].track_id
        for _ in range(2):  # a second call only when validation dropped too many questions
            missing, concepts = _short(need, generate.unseen_items(db, need.topic_id, need.level, need.kinds, set(exclude),
                                                                   phone=need.phone, track_id=track_id))
            if missing <= 0:
                return
            n = max(MIN_BATCH, min(MAX_BATCH, missing))
            db.commit()  # don't hold a database connection open through the Claude call
            generate.generate_items(db, graph, edges, need.topic_id, need.level, need.kinds, n=n, purpose=need.purpose,
                                    phone=need.phone, concepts=concepts)
            db.commit()  # visible to requests straight away


def _write_lesson(need: Need) -> None:
    from swe_tutor.vault.notes import read_my_notes

    with session_scope() as db:
        if generate.has_lesson(db, need.topic_id, need.level, since=need.since):
            return
        graph = load_graph(db)
        notes = read_my_notes(graph.topics[need.topic_id])
        generate.get_lesson(db, graph, mastery.topic_edges(db), need.topic_id, need.level, need.style, notes,
                            since=need.since)


_code_notes_gave_up: set[int] = set()  # lessons whose code notes came back not matching their code
# Lessons found fully explained: reading each again after every step, just to ask, was megabytes a
# session from the shared database. Editing a lesson (the ORM) asks again.
_code_explained: set[int] = set()


def _explained(db: Session, lesson_id: int) -> bool:
    if lesson_id in _code_explained:
        return True
    lesson = db.get(Lesson, lesson_id)
    if lesson is None or code_notes.lesson_unexplained(lesson.content):
        return False
    _code_explained.add(lesson_id)
    return True


@event.listens_for(Session, "before_flush")
def _lessons_edited(session: Session, _ctx, _instances) -> None:
    _code_explained.difference_update(o.id for o in (*session.dirty, *session.deleted) if isinstance(o, Lesson))


def _write_code_notes(lesson_id: int) -> None:
    """Explain the code in a lesson written before code notes (llm/code_notes.py). Only the
    markdown it explained is replaced, so anything else saved meanwhile is kept."""
    with session_scope() as db:
        lesson = db.get(Lesson, lesson_id)
        if lesson is None or not code_notes.lesson_unexplained(lesson.content):
            return
        topic = db.get(Topic, lesson.topic_id)
        before, level = copy.deepcopy(lesson.content), lesson.level
        language = languages.in_db(db, lesson.topic_id) or ""
        db.commit()  # don't hold a database connection open through the Claude call
        explained = copy.deepcopy(before)
        try:
            done = code_notes.explain_lesson(explained, topic.name if topic else lesson.topic_id, level, language,
                                             topic_id=lesson.topic_id)
        except LLMError as e:  # no key, over budget, offline: tried again next time
            log.info("code notes skipped for lesson %d: %s", lesson_id, e)
            return
        if not done:  # Claude's reply didn't fit the code blocks: don't pay for it again until a restart
            _code_notes_gave_up.add(lesson_id)
            return
        db.refresh(lesson)
        lesson.content = code_notes.carry(before, explained, copy.deepcopy(lesson.content))
        flag_modified(lesson, "content")


def explain_later(lesson_id: int) -> None:
    """Queue explanations for a stored lesson's code (a lesson reread from before code notes)."""
    if lesson_id in _code_notes_gave_up:
        return
    key = code_notes_key(lesson_id)
    preparer.submit(key, leases.leased(key, partial(_write_code_notes, lesson_id)), PRIORITY_PLANNED)


def _write_resource_items(resource_id: int, want: int, exclude: frozenset[int] = frozenset()) -> None:
    with session_scope() as db:
        resource = db.get(Resource, resource_id)
        graph = load_graph(db)
        if resource is None or resource.topic_id not in graph.topics:
            return
        missing = want - len(generate.unseen_resource_items(db, resource_id, set(exclude)))
        if missing > 0:
            generate.resource_items(db, graph, resource, n=max(MIN_BATCH, min(MAX_BATCH, missing)))


def _write_retest(attempt_id: int, exclude: frozenset[int] = frozenset()) -> None:
    with session_scope() as db:
        attempt = db.get(Attempt, attempt_id)
        graph = load_graph(db)
        if attempt is None or attempt.item.topic_id not in graph.topics:
            return
        if not generate.retest_item_ids(db, attempt_id, set(exclude)):
            generate.write_retest(db, graph, attempt)


def _write_reteach(attempt_id: int) -> None:
    with session_scope() as db:
        attempt = db.get(Attempt, attempt_id)
        graph = load_graph(db)
        if attempt is not None and attempt.item.topic_id in graph.topics:
            lesson_help.reteach(db, graph, mastery.topic_edges(db), attempt)


def _write_build(topics: tuple[str, ...], primary: str, exclude: frozenset[int] = frozenset()) -> None:
    with session_scope() as db:
        graph = load_graph(db)
        if all(t in graph.topics for t in topics) and not generate.build_items(db, list(topics), set(exclude)):
            generate.write_build(db, graph, list(topics), primary)


def _write_interview(step: dict[str, Any], want: int, exclude: frozenset[int] = frozenset()) -> None:
    from swe_tutor.engine import interview

    with session_scope() as db:
        graph = load_graph(db)
        if step.get("topic_id") not in graph.topics:
            return
        if len(interview.unseen_for_slot(db, step, set(exclude))) < want:
            interview.write_for_slot(db, graph, step)


def resource_questions_later(resource_id: int) -> None:
    """Right after a resource is marked done: write the questions the next sessions will ask."""
    preparer.submit(resource_key(resource_id), partial(_write_resource_items, resource_id, RESOURCE_QUESTIONS),
                    PRIORITY_PLANNED)


def enqueue(missing: list[Need], exclude: set[int], priority: Callable[[Need], float]) -> int:
    queued = 0
    for need in missing:
        if need.kind == "resource":
            fn = partial(_write_resource_items, need.resource_id, need.want, frozenset(exclude))
        elif need.kind == "lesson":
            fn = partial(_write_lesson, need)
        elif need.kind == "code_notes":
            fn = partial(_write_code_notes, need.lesson_id)
        elif need.kind == "retest":
            fn = partial(_write_retest, need.attempt_id, frozenset(exclude))
        elif need.kind == "reteach_card":
            fn = partial(_write_reteach, need.attempt_id)
        elif need.kind == "build":
            fn = partial(_write_build, need.topics, need.topic_id, frozenset(exclude))
        elif need.kind == "interview":
            fn = partial(_write_interview, need.step or {}, need.want, frozenset(exclude))
        else:
            fn = partial(_write_items, need, frozenset(exclude))
        queued += preparer.submit(need.key, leases.leased(need.key, fn), priority(need), cloud_ok=need.kind == "items")
    return queued


# On the phone's deployment: how long preparation may run after a request, and how much it may
# spend on writing questions per day (grading and question writing aren't held by the monthly
# budget, so a loop there could otherwise run up a bill).
CLOUD_PREP_SECONDS = 60.0


def _run_in_cloud(queued: int) -> int:
    """On the phone's deployment: write what was just queued, now (there are no worker threads),
    then forget the rest: the next request works out again what's missing."""
    if not cloud() or not queued:
        return queued
    if not _cloud_spend_ok():
        preparer.clear()
        return 0
    try:
        return preparer.drain(budget_s=CLOUD_PREP_SECONDS)
    finally:
        preparer.clear()


def _cloud_spend_ok() -> bool:
    from datetime import UTC, datetime

    from sqlalchemy import func

    from swe_tutor.db.models import LLMCall

    start = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0).astimezone(UTC)
    with session_scope() as db:
        cap = float(get_setting(db, "cloud_daily_generation_usd") or 0)
        spent = db.scalar(select(func.coalesce(func.sum(LLMCall.cost_usd), 0.0)).where(
            LLMCall.created_at >= start, LLMCall.purpose.in_(("generate_items", "check_key", "check_key_confirm", "check_rubric",
                                                              "check_rubric_confirm", "tag_concepts", "open_book", "batch"))))
    if spent >= cap:
        log.warning("not writing questions on the phone: $%.2f spent on questions today (cap $%.2f)", spent, cap)
        return False
    return True


# ---------------------------------------------------------------- what to prepare


def _diagnostic_steps(graph: Graph, s: StudySession) -> tuple[list[dict[str, Any]], int]:
    """Probe steps in preparation order, and how many of them are the likely next questions."""
    from swe_tutor.engine.session import diagnostic_step

    d = s.state["diagnostic"]
    if d["done"]:
        return [], 0
    cur = s.state.get("current")
    pending = cur["topic_id"] if cur and cur.get("type") == "diagnostic" and not cur.get("answered") else None
    near = diagnostic.likely_next(graph, d, depth=3, pending=pending)
    rest = [t for t in diagnostic.uncertain(graph, d) if t not in near and t != pending]
    return [diagnostic_step(graph, d, t) for t in near + rest], len(near)


def session_steps(graph: Graph, s: StudySession) -> list[dict[str, Any]]:
    """The steps a session will still serve, in order."""
    from swe_tutor.engine.session import remaining_steps

    if s.kind == "diagnostic":
        return _diagnostic_steps(graph, s)[0]
    return remaining_steps(s)


def prepare_session(session_id: int) -> int:
    """Queue everything the rest of a session needs. Cheap when it's already prepared."""
    from swe_tutor.engine.session import session_item_ids

    with session_scope() as db:
        s = db.get(StudySession, session_id)
        if s is None or s.ended_at is not None:
            return 0
        graph = load_graph(db)
        exclude = session_item_ids(s)
        if s.kind == "diagnostic":
            steps, near = _diagnostic_steps(graph, s)
            return enqueue(needs(db, graph, steps, exclude), exclude, lambda n: n.position if n.position < near
                           else PRIORITY_DIAGNOSTIC_REST + n.position)
        queued = enqueue(needs(db, graph, session_steps(graph, s), exclude), exclude,
                         lambda n: PRIORITY_SESSION + n.position)
    return _run_in_cloud(queued)


def planned_steps(db: Session, graph: Graph, minutes: int | None = None, more: bool = False) -> list[dict[str, Any]]:
    """The steps the Today page's Start button would create (without changing anything) at the length
    chosen there, or the end screen's Keep going (`more`). On the phone's deployment: its review session."""
    from swe_tutor.engine.session import plan_daily, plan_pocket

    if cloud():
        return plan_pocket(db, graph, minutes=10)
    return plan_daily(db, graph, consume_recall=False, minutes=minutes, coding=not more, teach=more)


# Today's warm-up writes this many of the planned session's steps live (full price), so Start is
# instant; the rest is written once you start (prepare_session), or by tonight's batch at half
# price if you don't.
WARM_STEPS = 5


def prepare_planned() -> int:
    """Warm up the start of the session that Start would create, so starting is instant."""
    from swe_tutor.llm import batch

    with session_scope() as db:
        if batch.pending(db, "phone" if cloud() else "mac"):
            return 0  # an overnight batch is already writing these at half price
        # In a request, the subject it's in; otherwise (the phone's tick) the one you were last in.
        graph = load_graph(db, subject=None if scope.requested() else get_setting(db, "last_subject"))
        queued = enqueue(needs(db, graph, planned_steps(db, graph)[:WARM_STEPS], set()), set(),
                         lambda n: PRIORITY_PLANNED + n.position)
    return _run_in_cloud(queued)


# The page asks status every few seconds while a session is being prepared, and working it out reads
# the session's questions (about a megabyte from the shared database). It's the same answer until a
# preparation job finishes or something new is written or answered, so it's kept that long (and at
# most STATUS_FRESH_S, as which reviews are due moves with the clock).
STATUS_FRESH_S = 120
_STATUS_CACHE: dict[tuple, tuple[float, dict[str, Any]]] = {}


def status(session_id: int | None = None, minutes: int | None = None, more: bool = False) -> dict[str, Any]:
    """How prepared the given session (or, without one, the one planned at this length) is, and about
    how long the planned one takes (`minutes`), and whether anything is due for a 15-minute one (`quick`)."""
    from sqlalchemy import func

    from swe_tutor.db.models import Item

    out = preparer.status()
    with session_scope() as db:
        newest = db.execute(select(*(select(func.max(m.id)).scalar_subquery() for m in (Item, Lesson, Attempt)))).one()
        key = (session_id, minutes, more, scope.requested(), preparer.finished, *newest)
        hit = _STATUS_CACHE.get(key)
        if hit is None or time.monotonic() - hit[0] > STATUS_FRESH_S:
            hit = (time.monotonic(), _status_of(db, session_id, minutes, more))
            _STATUS_CACHE.clear()  # only the latest is asked again
            _STATUS_CACHE[key] = hit
        out.update(hit[1])
    out["preparing"] = out["queued"] + out["running"] > 0
    return out


def _status_of(db: Session, session_id: int | None, minutes: int | None, more: bool) -> dict[str, Any]:
    from swe_tutor.engine.session import any_due, plan_minutes, session_item_ids
    from swe_tutor.llm import batch

    out: dict[str, Any] = {}
    graph = load_graph(db)
    s = db.get(StudySession, session_id) if session_id is not None else None
    if s is not None and s.ended_at is None:
        steps, exclude = session_steps(graph, s), session_item_ids(s)
        out["kind"] = s.kind
    else:
        steps, exclude = planned_steps(db, graph, minutes, more), set()
        out.update(kind="planned", minutes=round(plan_minutes(steps)), quick=any_due(steps))
    ready = readiness(db, graph, steps, exclude)
    out.update(ready_steps=sum(ready), total_steps=len(steps), next_ready=bool(ready) and ready[0],
               overnight=batch.recently_collected(db), batch_pending=batch.pending(db))
    return out


# ---------------------------------------------------------------- resources


def _find_resources(topic_id: str) -> None:
    from swe_tutor.llm.resources import find_resources
    from swe_tutor.vault.notes import write_topic_note

    with session_scope() as db:
        if db.scalar(select(Resource.id).where(Resource.topic_id == topic_id)):
            return
        graph = load_graph(db)
        level = min(5, mastery.topic_edges(db).get(topic_id, 0) + 1)
        find_resources(db, graph, topic_id, level)
        write_topic_note(db, graph, topic_id)


def find_resources_later(topic_id: str) -> None:
    """When a new topic starts, find resources for it in the background (if enabled). Not for a
    codebase's own topics: the web has nothing on them."""
    if topic_id.startswith(REPO_TOPIC_PREFIX) or is_drill_topic(topic_id):
        return
    with session_scope() as db:
        if not get_setting(db, "auto_find_resources"):
            return
        if db.scalar(select(Resource.id).where(Resource.topic_id == topic_id)):
            return
    preparer.submit(("resources", topic_id), partial(_find_resources, topic_id), PRIORITY_BACKGROUND)


# ---------------------------------------------------------------- overnight stock-up


def stock_up_later() -> None:
    """After a session: send the next session's questions to the Batch API (half price)."""
    from swe_tutor.llm import batch

    if cloud():
        batch.submit_stockup()  # no queue on the phone's deployment: this already runs after the response
        return
    preparer.submit(("stock-up",), batch.submit_stockup, PRIORITY_BACKGROUND)
