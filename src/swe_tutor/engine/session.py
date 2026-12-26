"""Study sessions: planning, serving steps, grading answers and updating the learner model.

A session is a queue of steps stored as JSON on the StudySession row:

  review      retrieve a mastered (topic, level) with a fresh item; FSRS-scheduled
  lesson      read a lesson (worked example + faded example) for a frontier (topic, level)
  try_first   attempt a frontier question *before* the lesson (productive failure)
  practice    answer questions at the frontier level until mastered
  explain     explain the topic in your own words (Feynman check)
  remediation practise a weak prerequisite after struggling
  check       a quick question on one part of a lesson, right after that part (a lesson comes in
              2-4 parts, one small skill each; its steps are laid out when its first part is shown)
  pretest     one question before a Level 1 lesson, answer held back: asked again after the lesson
  retest      a new question on the idea of one you missed (end of the session, and next session),
              or got right but weren't sure of (next session)
  build       every few levels learned, a small program that puts recent topics together
  coding      the daily coding block: predict what code does, change it, then write some
  recall      retrieval questions about a resource you finished (next session, then a week later)
  diagnostic  one adaptive diagnostic question (diagnostic sessions only)
  retry       the question you couldn't start, again, at the end of a catch-up ("New to me")

Steps tagged with "catchup" belong to a catch-up (engine/catchup.py).
"""

import copy
import random
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from swe_tutor.capabilities import caps, cloud
from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.loader import is_drill_topic, is_drill_track, is_repo_track
from swe_tutor.db import leases
from swe_tutor.db.models import (
    Attempt,
    Explanation,
    Item,
    LeetCodeProblem,
    Lesson,
    Repo,
    Resource,
    ReviewUnit,
    StudySession,
    Topic,
)
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import (
    award,
    diagnostic,
    difficulty,
    gates,
    hard,
    leetcode,
    lesson_help,
    mastery,
    misconceptions,
    pace,
    prepare,
    scheduler,
    slip,
    stats,
)
from swe_tutor.engine import notes as learner_notes
from swe_tutor.engine.frontier import FrontierItem, beginner, compute_frontier, on_the_way, pick_spaced
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import generate, grade, open_book, prompts, tutor
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import GradeResult
from swe_tutor.runner import code_runner

MAX_PRACTICE_PER_LEVEL = 6
# A first level missed this often in a session's practice (pace.STOP_MISSES) is explained again, asked
# this many easier questions, and left until tomorrow.
EASED_QUESTIONS = 2
REVIEW_CAP = 15
NEW_TOPICS_PER_SESSION = 3
REVIEW_CHUNK = 5
# A daily session opens with this many of its due reviews, the likeliest to be forgotten: sessions
# are often stopped early, so what's most worth doing comes first.
LEAD_REVIEWS = 4
# Over the depth plan's open-topic limit, one new topic still opens this often.
NEW_TOPIC_EVERY = timedelta(days=7)
# A new topic first reviews up to this many of its learned-but-unconfirmed prerequisites, ones not
# reviewed in the last PULL_FORWARD_GAP: retrieve what you're about to build on (unlocks stay fast).
PULL_FORWARD_MAX = 2
PULL_FORWARD_GAP = timedelta(hours=20)
# "Keep going" after a session, or a plan with nothing left: about this many minutes of what's next.
KEEP_GOING_MINUTES = 15
# Every TRANSFER_EVERY-th review of a level at L3 or above (apply and up) asks you to use the idea
# in a small new situation instead of recalling it: practice tests transfer better when they ask
# for application (Pan & Rickard, 2018). Kinds a few minutes long, quickest first; a miss comes
# back as an ordinary quick review (_requeue_review).
TRANSFER_EVERY = 3
TRANSFER_LEVEL = 3
TRANSFER_KINDS = ("fix", "modify", "scenario", "numeric", "shell", "sql", "review_diff")
TRANSFER_MINUTES = 5


# A pair of easily confused ideas is practised side by side at most this often.
CONTRAST_EVERY = timedelta(days=14)


def contrast_reviews(db: Session, graph: Graph, reviews: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Due reviews of topics in a contrast pair (curriculum/contrasts.yaml) become one "tell them
    apart" question, when every topic in the pair has a level learned and the pair hasn't been
    practised in CONTRAST_EVERY. It takes the place of the first of them; answering it rates them
    all (apply_learning). Transfer reviews stay as they are."""
    from swe_tutor.curriculum import contrasts

    pairs = [p for p in contrasts.pairs() if all(t in graph.topics for t in p.topics)]
    plain = {st["topic_id"] for st in reviews if not st.get("kinds")}
    pairs = [p for p in pairs if plain & set(p.topics)]
    if not pairs:
        return reviews
    learned = set(db.scalars(select(ReviewUnit.topic_id).distinct()))
    log = get_setting(db, "contrast_log") or {}
    now = scheduler.now_utc()
    out = list(reviews)
    for p in pairs:
        if not set(p.topics) <= learned:
            continue
        last = log.get(p.id)
        if last and now - scheduler._as_utc(datetime.fromisoformat(last)) < CONTRAST_EVERY:
            continue
        mine = [i for i, st in enumerate(out) if st["topic_id"] in p.topics and not st.get("kinds")]
        if not mine:
            continue
        step = {"type": "review", "topic_id": p.anchor, "level": 1, "kinds": ["contrast"], "contrast": p.id,
                "units": [[out[i]["topic_id"], out[i]["level"]] for i in mine]}
        out = [step if i == mine[0] else st for i, st in enumerate(out) if i == mine[0] or i not in mine]
    return out


def review_step(graph: Graph, unit: ReviewUnit) -> dict[str, Any]:
    """A review of a learned level: quick recall, or every TRANSFER_EVERY-th time at an applied
    level, an application question (`kinds` the track asks that level in, `transfer`)."""
    step: dict[str, Any] = {"type": "review", "topic_id": unit.topic_id, "level": unit.level}
    if unit.level >= TRANSFER_LEVEL and unit.reps % TRANSFER_EVERY == 0:
        topic = graph.topics[unit.topic_id]
        offered = generate.kinds_for(topic.track_id, unit.level, lab=topic.lab)
        kinds = [k for k in TRANSFER_KINDS if k in offered]
        if kinds:
            step.update(kinds=kinds, transfer=True)
    return step

EXPECTED_SECONDS = {
    "mcq": 60,
    "two_tier": 90,
    "contrast": 150,
    "prompt": 420,
    "delegate": 600,
    "predict_output": 120,
    "short": 180,
    "parsons": 180,
    "numeric": 180,
    "code": 900,
    "modify": 600,
    "fix": 600,
    "shell": 420,
    "sql": 300,
    "debug": 600,
    "scenario": 600,
    "review_diff": 600,
    "design": 1200,
    "locate": 90,
    "trace": 150,
    "impact": 300,
    "planted_bug": 300,
    "change": 1500,
    "critique": 600,
    "argue": 1200,
}


def _state(s: StudySession) -> dict[str, Any]:
    return copy.deepcopy(s.state)


def _save(s: StudySession, state: dict[str, Any]) -> None:
    s.state = state
    flag_modified(s, "state")


# ---------------------------------------------------------------- planning


def _topic_starts(db: Session) -> dict[str, datetime]:
    """When you began each topic you've begun learning: answered a lesson's or practice questions on. Not a diagnostic
    or test-out miss, a review or the coding block: counted as started, a topic loses its place for
    new topics, and one diagnostic miss once marked every topic on the frontier started."""
    rows = db.execute(
        select(Item.topic_id, func.min(Attempt.created_at))
        .join(Attempt, Attempt.item_id == Item.id)
        .where(Attempt.context.in_(pace.LEARNING_CONTEXTS))
        .group_by(Item.topic_id)
    )
    return {topic_id: scheduler._as_utc(at) for topic_id, at in rows}


def _in_progress_topics(db: Session) -> set[str]:
    return set(_topic_starts(db))


def new_topic_due(db: Session, graph: Graph, starts: dict[str, datetime]) -> bool:
    """Whether no topic of the subject you're in was started in the last NEW_TOPIC_EVERY (a
    codebase's own topics, started only in its sessions, don't count)."""
    since = scheduler.now_utc() - NEW_TOPIC_EVERY
    return not any(at >= since and t in graph.topics and graph.in_scope(t) and not is_repo_track(graph.topics[t].track_id)
                   for t, at in starts.items())


def levels_left(graph: Graph, f: Any) -> int:
    """How many levels a frontier topic still has to learn, to its target."""
    return graph.topics[f.topic_id].target_level - f.level + 1


def choose_style(db: Session, topic_id: str, level: int) -> str:
    """worked (study an example first) or try_first (attempt before instruction).

    Attempting first helps when you know enough to make a real attempt (Sinha & Kapur, 2021);
    without that background, worked examples first are better (the expertise reversal effect,
    Kalyuga, 2007). So: Level 1 is always worked (it starts with a pretest question instead).
    In a track you've said you're strong in (the `strong_tracks` setting), every later level is
    tried first. Elsewhere, worked examples come first until you're fluent: from L3, once you've
    directly mastered the level below. L5 is worked too: a whole design before its lesson is a long
    answer that couldn't count.
    """
    if level in (1, mastery.MAX_LEVEL):
        return "worked"
    topic = db.get(Topic, topic_id)
    if topic is not None and topic.track_id in set(get_setting(db, "strong_tracks") or []):
        return "try_first"
    below = db.get(mastery.Mastery, (topic_id, level - 1))
    if level >= 3 and below is not None and mastery.is_mastered(below) and below.direct_attempts > 0:
        return "try_first"
    return "worked"


def _practice(base: dict[str, Any], n: int = 3) -> list[dict[str, Any]]:
    """A block's practice questions. At L5 it's one design: once it's right, another the same day couldn't
    count (gates.py), and a miss brings another (_after_practice)."""
    return [{"type": "practice", **base} for _ in range(1 if base["level"] == mastery.MAX_LEVEL else n)]


def topic_block(
    db: Session, topic_id: str, level: int, studied: set[tuple[str, int]] | None = None, reteach: str | None = None,
    beginner: bool = False,
) -> list[dict[str, Any]]:
    """Lesson and practice for (topic, level). A lesson you've already studied isn't shown
    again: the block goes straight to questions, with the lesson a click away (has_lesson).
    reteach: the level is back from resting after a struggle (engine/pace.py), so it starts with
    a new lesson, written after that time, that teaches it another way.
    beginner: you're new to its subject (frontier.beginner), so no question comes before the lesson."""
    base = {"topic_id": topic_id, "level": level}
    if reteach:
        return [{"type": "lesson", "style": "worked", "reteach": reteach, **base}, *_practice(base)]
    if (topic_id, level) in (stats.studied_lessons(db) if studied is None else studied):
        return _practice(base)
    style = choose_style(db, topic_id, level)
    if style == "try_first":
        return [
            {"type": "try_first", **base},
            {"type": "lesson", "style": style, **base},
            *_practice(base, 2),
        ]
    # A question before a new topic's first lesson, even one you can't answer, makes the lesson's
    # answer to it stick (pretesting: g = 0.54 for the pretested ideas, St. Hilaire et al., 2024;
    # Kornell et al., 2009). Its answer is held back and it's asked again after the lesson. Not for a
    # beginner in the subject: with nothing to guess from, a first session opens on a miss.
    pretest = [{"type": "pretest", **base}] if level == 1 and not beginner else []
    return [*pretest, {"type": "lesson", "style": style, **base}, *_practice(base)]


SHORT_VIDEO_MINUTES = 15


def lesson_video(db: Session, topic_id: str) -> dict[str, Any] | None:
    """One short video on the topic to watch after its lesson, if one was found (checked links
    first). A single suggestion in the lesson gets watched; a list of 24 elsewhere doesn't."""
    videos = [
        r
        for r in db.scalars(
            select(Resource).where(
                Resource.topic_id == topic_id, Resource.kind == "video", Resource.status.in_(("todo", "doing"))
            )
        )
        if (r.est_minutes or 10) <= SHORT_VIDEO_MINUTES and (r.rating or 3) >= 3
    ]
    if not videos:
        return None
    best = min(videos, key=lambda r: (not r.validated, r.status != "doing", r.est_minutes or 10))
    return {
        "id": best.id,
        "url": best.url,
        "title": best.title,
        "author": best.author,
        "est_minutes": best.est_minutes,
        "why": best.why,
    }


# Finishing a resource: two questions on it next session, one more a week later (spaced retrieval).
RESOURCE_QUESTIONS_NOW = 2
RECALL_FOLLOW_UP = timedelta(days=7)


def _recall_entry(raw: Any) -> dict[str, Any]:
    """Recall queue entries are {"topic_id", "resource_id", "due", "round"}; older ones were topic ids."""
    if isinstance(raw, str):
        return {"topic_id": raw, "resource_id": None, "due": "", "round": 1}
    return dict(raw)


def queue_resource_recall(db: Session, resource: Resource) -> None:
    from swe_tutor.db.settings_store import get_setting, set_setting

    queue = [_recall_entry(e) for e in get_setting(db, "recall_queue") or []]
    queue.append(
        {"topic_id": resource.topic_id, "resource_id": resource.id, "due": datetime.now(UTC).isoformat(), "round": 1}
    )
    set_setting(db, "recall_queue", queue)


def forget_resource_recall(db: Session, resource_id: int) -> None:
    from swe_tutor.db.settings_store import get_setting, set_setting

    queue = [_recall_entry(e) for e in get_setting(db, "recall_queue") or []]
    set_setting(db, "recall_queue", [e for e in queue if e.get("resource_id") != resource_id])


def recall_steps(db: Session, edges: dict[str, int], consume: bool = True) -> list[dict[str, Any]]:
    """Retrieval questions on resources you finished (reading alone doesn't stick).

    consume=False previews them. Consuming a first-round entry schedules its second round a
    week later.
    """
    from swe_tutor.db.settings_store import get_setting, set_setting

    now = datetime.now(UTC)
    entries = [_recall_entry(e) for e in get_setting(db, "recall_queue") or []]
    due = [e for e in entries if not e.get("due") or datetime.fromisoformat(e["due"]) <= now]
    if consume and due:
        later = [e for e in entries if e not in due]
        follow_ups = [
            {**e, "round": 2, "due": (now + RECALL_FOLLOW_UP).isoformat()}
            for e in due
            if e.get("resource_id") and e.get("round", 1) == 1
        ]
        set_setting(db, "recall_queue", later + follow_ups)
    steps: list[dict[str, Any]] = []
    seen = set()
    for e in due:
        key = (e["topic_id"], e.get("resource_id"))
        if key in seen:
            continue
        seen.add(key)
        step: dict[str, Any] = {
            "type": "recall",
            "topic_id": e["topic_id"],
            "level": max(1, min(5, edges.get(e["topic_id"], 0) or 1)),
        }
        n = 1
        if e.get("resource_id"):
            step["resource_id"] = e["resource_id"]
            n = RESOURCE_QUESTIONS_NOW if e.get("round", 1) == 1 else 1
        steps += [dict(step) for _ in range(n)]
    return steps


# Re-testing: a new question on the same idea as one you missed, at the end of the session and
# again next session (re-testing corrected errors, especially confident ones, consolidates the
# correction: Metcalfe, 2017), and next session for one you got right but weren't sure of
# (feedback doubles how well low-confidence right answers are kept: Butler et al., 2008).
RETEST_CONTEXTS = ("practice", "check", "review", "recall", "remediation", "retest", "coding")
MAX_RETESTS = 4  # in one session
MAX_FOLLOW_UPS = 5  # carried to the next session
MAX_CARDS = 2  # re-teach cards in one session; the others wait for the next
# One idea at most twice in a session as a review or re-test: more is massed practice, which
# spacing beats, and it's what makes a session feel like it's going round in circles.
MAX_ASKS = 2
ASKED_TYPES = ("review", "retest")


def _queue_retest(s: StudySession, step: dict[str, Any], attempt: Attempt) -> None:
    """After a miss: re-test the idea at the end of this session (one per topic and level). Missed at
    its re-test too, it's explained again on a short card instead (lesson_help.reteach) and re-tested
    from the next day: re-tests of re-tests didn't go right more often, however many there were."""
    if (attempt.feedback or {}).get("second_miss"):  # marked again (a dispute): worked out afresh below
        attempt.feedback = {k: v for k, v in attempt.feedback.items() if k != "second_miss"}
    if step["type"] not in RETEST_CONTEXTS or attempt.feedback.get("unfamiliar"):
        return
    if step["type"] == "practice" and f"{step['topic_id']}:{step['level']}" in _state(s).get("stopped", []):
        return  # stopped for today (_after_practice): it's re-tested from tomorrow
    if attempt.score >= mastery.CORRECT_SCORE and not attempt.dont_know:
        return
    if mastery.is_partly_right(attempt.score) and not attempt.dont_know:
        return  # missed a point, not the idea
    if step["type"] == "review" and step.get("phone"):
        return  # a missed phone review gets its second chance as a requeued review (_requeue_review)
    state = _state(s)
    queue = list(state.get("queue", []))
    key = (step["topic_id"], step["level"])
    if step["type"] == "retest" and step.get("reason") == "mistake" and not step.get("taught"):
        attempt.feedback = {**(attempt.feedback or {}), "second_miss": True}
        queue = [st for st in queue if not (st["type"] == "retest" and (st["topic_id"], st["level"]) == key)]
        if sum(st.get("type") == "reteach_card" for st in [*state.get("history", []), *queue]) < MAX_CARDS:
            queue.append({"type": "reteach_card", "topic_id": key[0], "level": key[1], "of": attempt.id})
        state["queue"] = queue
        _save(s, state)
        return
    if _asks(state, key) >= MAX_ASKS:
        return
    queued = next((st for st in queue if st["type"] == "retest" and (st["topic_id"], st["level"]) == key), None)
    if queued is not None:
        queued.pop("item_id", None)
        queued["of"] = attempt.id  # the latest miss
    elif sum(st.get("type") == "retest" for st in [*state.get("history", []), *queue]) < MAX_RETESTS:
        queue.append({"type": "retest", "topic_id": key[0], "level": key[1], "of": attempt.id, "reason": "mistake"})
    state["queue"] = queue
    _save(s, state)


def _asks(state: dict[str, Any], key: tuple[str, int]) -> int:
    """How many times this session has asked (topic, level) as a review or re-test."""
    return sum(
        1
        for st in state.get("history", [])
        if st.get("type") in ASKED_TYPES and (st.get("topic_id"), st.get("level")) == key
    )


def _keep_follow_ups(db: Session, attempts: list[Attempt], cards: list[dict[str, Any]] | None = None) -> None:
    """At the end of a session: what to re-test next session (the latest miss per topic and
    level, else an unsure right answer), newest first. A miss put right later in the session
    (e.g. its review's second chance) needs no re-test; a partly right answer isn't a miss.
    cards: the re-teach cards read in it. An idea missed twice running is re-tested once its card has
    been read, and otherwise gets its card first."""
    from swe_tutor.db.settings_store import get_setting, set_setting

    chosen: dict[tuple[str, int], dict[str, Any]] = {}
    for a in sorted(attempts, key=lambda a: a.id):
        if a.context not in RETEST_CONTEXTS or a.feedback.get("unfamiliar") or a.discounted:
            continue  # (a discounted answer: one marked a silly mistake, engine/slip.py)
        key = (a.item.topic_id, a.item.level)
        missed = a.dont_know or (a.score < mastery.CORRECT_SCORE and not mastery.is_partly_right(a.score))
        if not missed and a.score >= mastery.CORRECT_SCORE and chosen.get(key, {}).get("reason") == "mistake":
            del chosen[key]  # put right since
        if missed or ((a.confidence or 4) <= 2 and chosen.get(key, {}).get("reason") != "mistake"):
            chosen[key] = {
                "attempt_id": a.id,
                "topic_id": key[0],
                "level": key[1],
                "reason": "mistake" if missed else "unsure",
            }
            if missed and a.feedback.get("second_miss"):
                chosen[key]["card"] = True
    for st in cards or []:
        key = (st["topic_id"], st["level"])
        entry = chosen.get(key)
        if entry is None and st["of"] not in {a.id for a in attempts}:  # for a miss in an earlier session
            entry = chosen[key] = {"attempt_id": st["of"], "topic_id": key[0], "level": key[1], "reason": "mistake"}
        if entry is not None and entry["attempt_id"] == st["of"]:
            entry.pop("card", None)
            entry["taught"] = True  # the count of misses starts again
    if not chosen:
        return
    tomorrow = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)
    new = sorted(chosen.values(), key=lambda e: -e["attempt_id"])[:MAX_FOLLOW_UPS]
    keep = [e for e in get_setting(db, "follow_ups") or [] if (e["topic_id"], e["level"]) not in chosen]
    set_setting(db, "follow_ups", keep + [{**e, "due": tomorrow.astimezone(UTC).isoformat()} for e in new])


def _return_unreached(db: Session, s: StudySession) -> None:
    """Re-tests a session was planned with but ended before asking go back on the list, due now
    (planning took them off it). Not ones for its own misses, which _keep_follow_ups carries over,
    nor misconception checks, which keep their own schedule; a newer entry for the level wins."""
    from swe_tutor.db.settings_store import get_setting, set_setting

    cur = s.state.get("current") or {}
    left = ([] if cur.get("answered") else [cur]) + list(s.state.get("queue", []))
    left = [st for st in left if st.get("type") == "reteach_card"
            or (st.get("type") == "retest" and st.get("of") and st.get("reason") in ("mistake", "unsure"))]
    if not left:
        return
    own = set(db.scalars(select(Attempt.id).where(Attempt.session_id == s.id)))
    entries = list(get_setting(db, "follow_ups") or [])
    have = {(e["topic_id"], e["level"]) for e in entries}
    now = datetime.now(UTC).isoformat()
    for st in left:
        key = (st["topic_id"], st["level"])
        if st["of"] not in own and key not in have:
            have.add(key)
            extra = {"card": True} if st["type"] == "reteach_card" else {"taught": True} if st.get("taught") else {}
            entries.append({"attempt_id": st["of"], "topic_id": key[0], "level": key[1],
                            "reason": st.get("reason", "mistake"), "due": now, **extra})
    set_setting(db, "follow_ups", entries)


def follow_up_steps(db: Session, consume: bool = True) -> list[dict[str, Any]]:
    """Re-tests due now, and re-teach cards not read yet. consume=False previews them."""
    from swe_tutor.db.settings_store import get_setting, set_setting

    entries = get_setting(db, "follow_ups") or []
    now = datetime.now(UTC)
    due = [e for e in entries if datetime.fromisoformat(e["due"]) <= now][:MAX_FOLLOW_UPS]
    if consume and due:
        set_setting(db, "follow_ups", [e for e in entries if e not in due])
    return [
        {"type": "reteach_card", "topic_id": e["topic_id"], "level": e["level"], "of": e["attempt_id"]} if e.get("card") else
        {"type": "retest", "topic_id": e["topic_id"], "level": e["level"], "of": e["attempt_id"], "reason": e["reason"],
         **({"taught": True} if e.get("taught") else {})}
        for e in due
    ]


# Building: combining what you've learned into working code is the point of learning it, and it
# exercises the pieces together, which separate questions don't. Once you can write functions,
# every BUILD_EVERY levels learned bring a small program that combines recent topics.
BUILD_EVERY = 5
BUILD_TOPICS = 4
BUILD_GATE = ("py-functions", 3)


def learned_levels(db: Session, graph: Graph, beliefs: mastery.Beliefs | None = None) -> list[mastery.Mastery]:
    """Levels you've learned by answering (not only inferred)."""
    return [
        m
        for m in (mastery.mastery_map(db) if beliefs is None else beliefs).values()
        if m.direct_attempts > 0 and m.topic_id in graph.topics and mastery.is_mastered(m)
    ]


def _for_build(graph: Graph, topic_id: str) -> bool:
    """Build tasks are small programs written from scratch: never on a codebase's own topics, nor
    on interview technique."""
    track_id = graph.topics[topic_id].track_id
    return not is_repo_track(track_id) and not is_drill_track(track_id)


def build_step(db: Session, graph: Graph, beliefs: mastery.Beliefs | None = None) -> dict[str, Any] | None:
    from swe_tutor.db.settings_store import get_setting

    gate = graph.topics.get(BUILD_GATE[0])
    if gate is None or gate.track_id in graph.idle:
        return None  # builds come with the software-engineering subject
    beliefs = mastery.mastery_map(db) if beliefs is None else beliefs
    if mastery.topic_edges(db, beliefs=beliefs).get(BUILD_GATE[0], 0) < BUILD_GATE[1]:
        return None  # once you can write functions
    learned = learned_levels(db, graph, beliefs)
    if len(learned) - (get_setting(db, "learned_at_last_build") or 0) < BUILD_EVERY:
        return None
    recent: list[str] = []
    for m in sorted(learned, key=lambda m: scheduler._as_utc(m.updated_at), reverse=True):
        if m.topic_id not in recent and _for_build(graph, m.topic_id):
            recent.append(m.topic_id)
    topics = recent[:BUILD_TOPICS]
    primary = next((t for t in topics if graph.topics[t].track_id == graph.topics[BUILD_GATE[0]].track_id), None)
    if primary is None:  # it's written in Python either way
        primary = BUILD_GATE[0]
        topics = [primary, *topics[: BUILD_TOPICS - 1]]
    return {"type": "build", "topic_id": primary, "level": 3, "topics": topics}


# The daily coding block. Tracing code predicts being able to write it (Lopez et al., 2008), and
# predicting, then modifying working code, then making your own raised attainment (PRIMM:
# Sentance et al., 2019). Writing code is the core skill for the goal, so every daily session has
# a short block on a Python topic you've learned, the one coded least recently (spacing). Writing
# a whole function takes long (half an hour or more at first), so the "make" stage comes every
# other day; predict and modify are daily.
CODING_TRACK = "python"
CODING_STAGES = (("predict", ["predict_output"]), ("modify", ["modify", "fix"]), ("make", ["code"]))
MAKE_EVERY = timedelta(hours=36)


def coding_block(db: Session, graph: Graph, edges: dict[str, int] | None = None) -> list[dict[str, Any]]:
    if CODING_TRACK not in graph.tracks or CODING_TRACK in graph.idle:
        return []
    edges = mastery.topic_edges(db) if edges is None else edges
    learned = [t for t in graph.track_topics(CODING_TRACK) if edges.get(t, 0) >= 1]
    if not learned:
        return []
    last: dict[str, datetime] = {}  # when each topic was last in a coding block
    made = datetime.min.replace(tzinfo=UTC)  # when you last wrote code from scratch in one
    for at, topic_id, kind in db.execute(select(Attempt.created_at, Item.topic_id, Item.kind).join(Item)
                                         .where(Item.topic_id.in_(learned), Attempt.context == "coding")):
        when = scheduler._as_utc(at)
        last[topic_id] = max(last.get(topic_id, when), when)
        if kind == "code":
            made = max(made, when)
    writable = [t for t in learned if edges[t] >= 2]  # changing and writing code needs L2 (explain) first
    oldest = datetime.min.replace(tzinfo=UTC)
    pick = min(writable or learned, key=lambda t: last.get(t, oldest))
    level = min(edges[pick], 3)
    stages = CODING_STAGES if level >= 2 else CODING_STAGES[:1]
    if datetime.now(UTC) - made < MAKE_EVERY:
        stages = stages[:2]
    return [
        {"type": "coding", "topic_id": pick, "level": level, "kinds": kinds, "stage": stage} for stage, kinds in stages
    ]


# A LeetCode problem in a daily session: solved on LeetCode, pasted back and reviewed
# (engine/leetcode.py). Writing a whole solution takes 20-30 minutes, so one comes at most every
# LEETCODE_EVERY, a due re-solve first, else a problem on a pattern this session works on, else
# the easiest one open. It needs a session long enough to hold it beside a new topic; that day
# it stands in for the coding block's modify and make stages (it is writing code from scratch).
LEETCODE_EVERY = timedelta(hours=36)
LEETCODE_MIN_MINUTES = 45


def leetcode_step(db: Session, graph: Graph, topic_ids: list[str],
                  reach: dict[str, int] | None = None) -> dict[str, Any] | None:
    """reach: `mastery.topic_edges_and_reach`'s, when the caller has it (two queries, not three)."""
    if cloud():
        return None  # pasting a solution and its review happen on the Mac
    if CODING_TRACK not in graph.tracks or CODING_TRACK in graph.idle:
        return None  # problems come with the software-engineering subject
    last = get_setting(db, "leetcode_step_at")
    if last and datetime.now(UTC) - scheduler._as_utc(datetime.fromisoformat(last)) < LEETCODE_EVERY:
        return None
    if reach is None:
        _, reach = mastery.topic_edges_and_reach(db)
    p, resolve = leetcode.pick(db, topic_ids, reach)
    if p is None or p.topic_id not in graph.topics:
        return None
    return {"type": "leetcode", "topic_id": p.topic_id, "level": 3, "slug": p.slug, "resolve": resolve}


def _stamp_leetcode(db: Session) -> None:
    from swe_tutor.db.settings_store import set_setting

    set_setting(db, "leetcode_step_at", datetime.now(UTC).isoformat())


def submit_leetcode(db: Session, s: StudySession, code: str, minutes: int | None, used_help: bool) -> dict[str, Any]:
    """Review the pasted solution to the session's LeetCode problem; the step stays on screen with
    its review until you move on."""
    state = _state(s)
    step = state.get("current")
    if not step or step["type"] != "leetcode":
        raise ValueError("This session isn't on a LeetCode problem")
    db.commit()  # never hold a write lock during a Claude call
    result = leetcode.submit_solution(db, step["slug"], code, minutes, used_help)
    state["current"] = {**step, "review": result["review"], "next_resolve": result["next_resolve"],
                        "submission_id": result["submission_id"]}
    _save(s, state)
    _stamp_leetcode(db)
    db.flush()
    return current(db, s)


# Session lengths. A target you never reach reads as failure, and habits survive missed days
# (Lally et al., 2010), so a short session on a low-energy day keeps the habit going: 15 minutes is
# what's due, never a lesson. From 30 minutes every session teaches, and a level once started is
# finished, so what's shown is what the plan really takes (plan_minutes), not the length's name.
SESSION_LENGTHS = (15, 30, 45)
STEP_MINUTES = {
    "review": 2,
    "recall": 2,
    "retest": 2,
    "reteach_card": 2,
    "retry": 3,
    "pretest": 2,
    "lesson": 14,  # its parts (6), and a check on each with some asked again (4 of 2 minutes)
    "try_first": 4,
    "practice": 4,
    "build": 30,
    "leetcode": 25,
}
CODING_MINUTES = {"predict": 2, "modify": 8, "make": 12}
DESIGN_MINUTES = 20  # practice at L5: a one-page design or a whole argument, about 300 words
FIT_SLACK = 1.1  # estimates are rough: a step that runs a few minutes over is better than none
BLOCK_TYPES = {"pretest", "lesson", "try_first", "practice", "retry"}
LEVEL_QUESTIONS = 4  # practice a level usually takes: its lesson's checks show some of its key concepts, this the rest
DUE_TYPES = {"review", "recall", "retest", "reteach_card"}  # what a 15-minute session is for


def _step_minutes(step: dict[str, Any]) -> float:
    if step.get("transfer"):
        return TRANSFER_MINUTES
    if step["type"] == "coding":
        return CODING_MINUTES.get(step.get("stage", ""), 8)
    if step["type"] == "practice" and step.get("level") == mastery.MAX_LEVEL:
        return DESIGN_MINUTES
    return STEP_MINUTES.get(step["type"], 4)


def plan_minutes(steps: list[dict[str, Any]]) -> float:
    """About how long these steps take. A lesson still to come brings the practice its level usually
    needs (LEVEL_QUESTIONS), which is asked as you go rather than planned."""
    total = sum(_step_minutes(st) for st in steps)
    for key in {(st["topic_id"], st["level"]) for st in steps if st["type"] == "lesson" and st.get("part") is None}:
        if key[1] < mastery.MAX_LEVEL:
            planned = sum(st["type"] in ("practice", "try_first") and (st["topic_id"], st["level"]) == key for st in steps)
            total += max(0, LEVEL_QUESTIONS - planned) * STEP_MINUTES["practice"]
    return total


def any_due(steps: list[dict[str, Any]]) -> bool:
    """Whether a plan has anything a 15-minute session is for (a review pulled forward before a new topic isn't due)."""
    return any(st["type"] in DUE_TYPES and not st.get("pulled_forward") for st in steps)


def fit_to_minutes(steps: list[dict[str, Any]], minutes: int, teach: bool = False) -> list[dict[str, Any]]:
    """Trim a planned session to about `minutes`, keeping its order.

    Recall questions and re-tests of recent mistakes are always kept (they're taken off their lists
    when planned). A 15-minute "minimum day" adds reviews and the first of the coding block, and no
    lesson: a level takes about twice that. (`teach`: "Keep going", which does go on to the next one.)

    A longer session always teaches, however much is due: one topic block, whole, one you haven't
    started (marked `fresh`) before one you have. It also always keeps the reviews most at risk (its
    first LEAD_REVIEWS), a planned LeetCode problem and the coding block's first question. What else
    fits comes after: reviews, until the quick questions fill a third of the time, the coding block's
    other stages in order, then other topics. Dropped reviews stay due and dropped topics stay on
    your frontier.
    """
    units: list[list[int]] = []
    for i, st in enumerate(steps):
        prev = steps[i - 1] if i else None
        same_block = (
            prev is not None
            and st["type"] in BLOCK_TYPES
            and prev["type"] in BLOCK_TYPES
            and (st.get("topic_id"), st.get("level"), st.get("catchup"))
            == (prev.get("topic_id"), prev.get("level"), prev.get("catchup"))
        )
        if same_block:
            units[-1].append(i)
        else:
            units.append([i])

    def cost(unit: list[int]) -> float:
        return plan_minutes([steps[i] for i in unit])

    def kind(unit: list[int]) -> str:
        first = steps[unit[0]]
        if first["type"] in ("recall", "retest", "reteach_card") and not first.get("catchup"):
            return "must"
        return {"review": "review", "coding": "coding", "leetcode": "leetcode"}.get(first["type"], "block")

    limit = minutes * FIT_SLACK
    short_day = minutes <= SESSION_LENGTHS[0] and not teach
    review_limit = minutes - 3 if short_day else minutes / 3
    kept: set[int] = {n for n, u in enumerate(units) if kind(u) == "must"}
    used = sum(cost(units[n]) for n in kept)
    review_used = used  # re-tests and recall are quick retrieval too: they share the reviews' time

    def take(n: int, always: bool = False) -> bool:
        nonlocal used
        if n in kept:
            return True
        if used + cost(units[n]) > limit and not always:
            return False
        kept.add(n)
        used += cost(units[n])
        return True

    blocks = [n for n, u in enumerate(units) if kind(u) == "block"]
    fresh = next((n for n in blocks if steps[units[n][0]].get("fresh")), None)
    reviews = [n for n, u in enumerate(units) if kind(u) == "review"]
    if not short_day:
        # A LeetCode problem is planned only into a session long enough for it (plan_daily).
        always = [fresh if fresh is not None else blocks[0]] if blocks else []
        always += [n for n, u in enumerate(units) if kind(u) == "leetcode"]
        always += [n for n, u in enumerate(units) if kind(u) == "coding"][:1]
        for n in always:
            take(n, always=True)
    for i, n in enumerate(reviews):
        lead = not short_day and i < LEAD_REVIEWS
        if (lead or review_used + cost(units[n]) <= review_limit) and take(n, always=lead):
            review_used += cost(units[n])
    for n, u in enumerate(units):
        if kind(u) == "coding" and not take(n):
            break  # predict, modify, make: a later stage builds on the earlier one
    for n in blocks:
        if not short_day or steps[units[n][0]].get("catchup"):  # (a catch-up was asked for)
            take(n)
    if not kept and units:
        kept.add(0)
    return [steps[i] for n, u in enumerate(units) if n in kept for i in u]


SHORT_SESSION = 45  # minutes: up to this, a session holds one topic's block (fit_to_minutes)
SHALLOW_MAX = 2  # started topics not yet at SHALLOW_LEVEL a short session leaves open before it starts another
SHALLOW_LEVEL = 2


def finish_first(frontier: list, minutes: int | None, wip: tuple[int, int] | None) -> list:
    """The started topics a short session takes further instead of opening another, the least learned
    first; none when it may open one. A short session holds one block, so without this it opens a topic
    a day and takes none past level 1, and level 2 is what most topics need of the ones they build on.
    A depth plan (`wip`) has its own limit. A level that's resting isn't on the frontier, so one you're
    stuck on never holds back a new topic."""
    if minutes is None or minutes > SHORT_SESSION or wip is not None:
        return []
    shallow = sorted((f for f in frontier if f.in_progress and f.level <= SHALLOW_LEVEL), key=lambda f: f.level)
    return shallow if len(shallow) >= SHALLOW_MAX else []


def pick_topics(graph: Graph, frontier: list, n: int, minutes: int | None = None,
                wip: tuple[int, int] | None = None, open_one: bool = False) -> list:
    """The topics a session teaches: at least one you haven't started (two in a full session), first
    so they come early, then started ones to take further. Without a reserved place, topics you've
    started fill every slot and the frontier stops moving. A short session with two started topics
    still shallow takes those further instead (finish_first).

    `wip`: (topics open, the depth plan's limit). At the limit new topics wait, ones toward a goal
    too (applications alone can set dozens of goals), and the started ones are finished instead:
    those toward a goal first, then the nearest their target. `open_one`: one new topic opens
    anyway (new_topic_due: none has this week). Never so that nothing is left: if every open topic
    is resting, one new opens."""
    fresh = [f for f in frontier if not f.in_progress]
    started = [f for f in frontier if f.in_progress]
    if wip is not None and wip[0] >= wip[1]:
        started.sort(key=lambda f: (not f.toward_goal, levels_left(graph, f)))  # ties keep the frontier's order
        new = pick_spaced(graph, sorted(fresh, key=lambda f: not f.toward_goal), 1)
        picks = new if open_one and n > 1 else []
        picks = picks + pick_spaced(graph, started, n - len(picks))
        return picks or (new if n else [])
    if shallow := finish_first(frontier, minutes, wip):
        return pick_spaced(graph, shallow, n)
    want_new = min(n, 2 if minutes is None or minutes >= 45 else 1)
    picks = pick_spaced(graph, fresh, want_new)
    picks += pick_spaced(graph, started, n - len(picks))
    if len(picks) < n:  # not enough started ones: more new ones instead
        picks += [f for f in pick_spaced(graph, fresh, n) if f not in picks][: n - len(picks)]
    return picks


def one_hard_level(frontier: list, flagged: set[tuple[str, int]]) -> list:
    """The frontier with only its first hard level (engine/hard.py) left in: a session works on at
    most one level that's been hard, beside topics that are going normally."""
    first = next((f for f in frontier if (f.topic_id, f.level) in flagged), None)
    return [f for f in frontier if f is first or (f.topic_id, f.level) not in flagged]


def open_topics(db: Session, frontier: list) -> tuple[int, int] | None:
    """(topics started and below target, the depth plan's limit on them); None without a plan."""
    plan = get_setting(db, "depth_plan")
    if not plan:
        return None
    return sum(f.in_progress for f in frontier), plan["wip_limit"]


def whats_next(db: Session, graph: Graph, edges: dict[str, int], beliefs: dict[tuple[str, int], Any], applications: list,
               now: datetime) -> tuple[list[FrontierItem], list[FrontierItem], dict[tuple[str, int], pace.Rest]]:
    """(offered, held, resting): what's ready to learn, best first, as Today lists it; what's ready but held back for
    now, as its level is resting (engine/pace.py) or `applications` ask other things first; and the levels resting.
    A codebase's own topics are started from its page, so they're in neither list."""
    from swe_tutor.engine import interview

    steer = interview.steering(db, graph, edges, applications)
    resting, _ = pace.levels(db, edges, now, hard=set(hard.levels(db, beliefs=beliefs)))
    ready = [f for f in compute_frontier(graph, edges, _in_progress_topics(db), goals=steer.goals)
             if not is_repo_track(f.track_id)]
    offered = [f for f in ready if (f.topic_id, f.level) not in resting
               and (f.in_progress or f.topic_id not in steer.held_back)]
    listed = {f.topic_id for f in offered}
    return offered, [f for f in ready if f.topic_id not in listed], resting


def prerequisite_reviews(db: Session, graph: Graph, topic_id: str, now: datetime, queued: set[tuple[str, int]],
                         units: dict[tuple[str, int], ReviewUnit] | None = None) -> list[dict[str, Any]]:
    """Before a new topic: the prerequisite levels it needs that are learned but not yet confirmed
    by a review of their own, not due (due ones are planned anyway) and not reviewed in the last
    PULL_FORWARD_GAP, oldest review first, at most PULL_FORWARD_MAX. `units`: every review unit by
    (topic, level), loaded once by a caller asking for several topics (a fixed number of queries)."""
    if units is None:
        units = {(u.topic_id, u.level): u for u in db.scalars(select(ReviewUnit))}
    found = []
    for edge in graph.prereqs.get(topic_id, []):
        for level in range(1, edge.required_level + 1):
            unit = units.get((edge.prereq_id, level))
            if unit is None or not graph.active(edge.prereq_id) or scheduler.confirmed(unit) or (edge.prereq_id, level) in queued:
                continue
            if scheduler._as_utc(unit.due) <= now or scheduler._as_utc(unit.last_review) > now - PULL_FORWARD_GAP:
                continue
            found.append(unit)
    found.sort(key=lambda u: scheduler._as_utc(u.last_review))
    return [{"type": "review", "topic_id": u.topic_id, "level": u.level, "pulled_forward": True}
            for u in found[:PULL_FORWARD_MAX]]


def _deepen_candidates(db: Session, graph: Graph, edges: dict[str, int]) -> list[str]:
    """Topics learned to their target that can go a level deeper: the depth plan's deep tracks
    first, then the weightiest tracks."""
    deep = set((get_setting(db, "depth_plan") or {}).get("deep_tracks", []))
    out = [t for t, e in edges.items()
           if graph.active(t) and t not in graph.parked and graph.topics[t].target_level <= e < mastery.MAX_LEVEL
           and not is_drill_topic(t) and not is_repo_track(graph.topics[t].track_id)]
    return sorted(out, key=lambda t: (graph.topics[t].track_id not in deep,
                                      -graph.tracks[graph.topics[t].track_id].weight, t))


def keep_going_steps(db: Session, graph: Graph, minutes: int = KEEP_GOING_MINUTES) -> list[dict[str, Any]]:
    """What comes next once the plan has nothing left: never empty while anything is learned. A
    level deeper on a topic at its target (deep tracks first), else early reviews of levels due
    soon, least recently reviewed first (FSRS takes early reviews in its stride)."""
    edges = mastery.topic_edges(db)
    resting, reteach = pace.levels(db, edges, hard=set(hard.levels(db)))
    studied = stats.studied_lessons(db)
    for topic_id in _deepen_candidates(db, graph, edges):
        level = edges[topic_id] + 1
        if (topic_id, level) not in resting:
            return topic_block(db, topic_id, level, studied, reteach.get((topic_id, level)))
    now = scheduler.now_utc()
    soon = [u for u in db.scalars(select(ReviewUnit).where(ReviewUnit.due <= now + EARLY_WITHIN).order_by(ReviewUnit.due))
            if graph.active(u.topic_id) and scheduler._as_utc(u.last_review) <= now - PULL_FORWARD_GAP]
    take = max(1, minutes // STEP_MINUTES["review"])
    return review_formats(db, graph, [{"type": "review", "topic_id": u.topic_id, "level": u.level} for u in soon[:take]])


def review_formats(db: Session, graph: Graph, steps: list[dict[str, Any]],
                   beliefs: mastery.Beliefs | None = None) -> list[dict[str, Any]]:
    """`steps` with each plain review asking for the kind of answer its level is due. First what the level
    was learned without (levels from before engine/gates.py, or placed by the diagnostic): an applied answer
    from L3, or one you produce. Otherwise its first review is one you produce, as picking an option says
    little about whether it will come back unprompted; then picking and producing take turns."""
    reviews = [st for st in steps if st["type"] == "review" and not st.get("kinds") and not st.get("phone")
               and st["topic_id"] in graph.topics]
    if not reviews:
        return steps
    beliefs = mastery.mastery_map(db) if beliefs is None else beliefs
    last = _last_review_kinds(db, {st["topic_id"] for st in reviews})
    for st in reviews:
        key = (st["topic_id"], st["level"])
        row = beliefs.get(key)
        topic = graph.topics[st["topic_id"]]
        written = generate.written_kinds(graph, *key)
        quick = generate.kinds_for_step(topic.track_id, "review", st["level"], lab=topic.lab)
        produce = [k for k in quick if k in written] or written
        if row is not None and gates.gate(graph, *key).applied and not row.applied:
            offered = [k for k in generate.kinds_for(topic.track_id, st["level"], lab=topic.lab) if k in mastery.APPLIED_KINDS]
            kinds = [k for k in TRANSFER_KINDS if k in offered] or offered
            if not row.produced:
                kinds = [k for k in kinds if k in written] or kinds
            st.update(kinds=kinds, transfer=True)
        elif not written:
            continue
        elif row is not None and not row.produced:
            st.update(kinds=produce, prove=True)
        elif last.get(key) is None or last[key] in mastery.RECOGNITION_KINDS:
            st["kinds"] = produce
        elif picked := [k for k in quick if k in mastery.RECOGNITION_KINDS]:
            st["kinds"] = picked
    return steps


def _last_review_kinds(db: Session, topics: set[str]) -> dict[tuple[str, int], str]:
    """The question kind each level of these topics was last reviewed with."""
    latest = (select(func.max(Attempt.id)).join(Item).where(Item.topic_id.in_(sorted(topics)), Attempt.context == "review",
                                                            Attempt.discounted.is_(False))
              .group_by(Item.topic_id, Item.level))
    rows = db.execute(select(Item.topic_id, Item.level, Item.kind).join(Attempt, Attempt.item_id == Item.id)
                      .where(Attempt.id.in_(latest)))
    return {(t, level): kind for t, level, kind in rows}


def practice_kinds(db: Session, graph: Graph, step: dict[str, Any]) -> list[str] | None:
    """The kinds a practice question must be when the next right answer could learn the level but
    nothing produced, or (from L3) applied, has been answered right there yet: the last questions before
    a level counts are the ones it still needs (gates.py); None for the step's usual mix."""
    row = db.get(mastery.Mastery, (step["topic_id"], step["level"]))
    if row is None:
        return None
    near = mastery.at_line(row) or (row.streak or 0) >= mastery.STREAK_TO_MASTER - 1
    missing = gates.gate(graph, step["topic_id"], step["level"]).missing(row) if near else []
    topic = graph.topics[step["topic_id"]]
    usual = _step_kinds(graph, step)
    offered = [*usual, *(k for k in generate.kinds_for(topic.track_id, step["level"], lab=topic.lab) if k not in usual)]
    wanted = offered
    for name, kinds in (("applied", mastery.APPLIED_KINDS), ("written", mastery.PRODUCED_KINDS)):
        if name in missing:
            wanted = [k for k in wanted if k in kinds] or wanted
    if wanted == offered:
        return None
    return [k for k in wanted if k in usual] or wanted


# Tracing practice: when your recent code tracing (predict_output) on Python topics is going
# wrong, sessions add a couple of tracing questions on Python levels you've learned. Tracing is
# the skill under reading and writing code (Lister et al., 2004; Lopez et al., 2008), so a gap there
# shows up across topics rather than in one.
TRACING_WINDOW = 20  # the latest tracing answers looked at
TRACING_MIN = 10  # fewer than this says nothing yet
TRACING_AIM = 0.7
TRACING_STEPS = 2


def tracing_accuracy(db: Session) -> float | None:
    """How often your latest tracing answers on Python topics were right (None: too few yet)."""
    from swe_tutor.db.models import Track

    scores = list(db.scalars(
        select(Attempt.score).join(Item, Item.id == Attempt.item_id).join(Topic, Topic.id == Item.topic_id)
        .join(Track, Track.id == Topic.track_id)
        .where(Item.kind == "predict_output", Track.language == "python", Attempt.discounted.is_(False),
               Item.application_id.is_(None), Item.repo_id.is_(None))
        .order_by(Attempt.created_at.desc(), Attempt.id.desc()).limit(TRACING_WINDOW)))
    if len(scores) < TRACING_MIN:
        return None
    return sum(x >= mastery.CORRECT_SCORE for x in scores) / len(scores)


def tracing_steps(db: Session, graph: Graph, queued: set[tuple[str, int]]) -> list[dict[str, Any]]:
    """TRACING_STEPS tracing questions on learned Python levels that ask for tracing, least
    recently reviewed first, when tracing is below TRACING_AIM; else none."""
    accuracy = tracing_accuracy(db)
    if accuracy is None or accuracy >= TRACING_AIM:
        return []
    picked = []
    for unit in db.scalars(select(ReviewUnit).order_by(ReviewUnit.last_review, ReviewUnit.topic_id, ReviewUnit.level)):
        topic = graph.topics.get(unit.topic_id)
        if topic is None or not graph.active(unit.topic_id) or (unit.topic_id, unit.level) in queued or graph.tracks[topic.track_id].language != "python":
            continue
        if topic.language == "none" or "predict_output" not in generate.kinds_for(topic.track_id, unit.level, lab=topic.lab):
            continue
        picked.append({"type": "review", "topic_id": unit.topic_id, "level": unit.level, "kinds": ["predict_output"],
                       "drill": "tracing"})
        if len(picked) == TRACING_STEPS:
            break
    return picked


def plan_daily(
    db: Session,
    graph: Graph,
    new_topics: int = NEW_TOPICS_PER_SESSION,
    consume_recall: bool = True,
    minutes: int | None = None,
    coding: bool = True,
    teach: bool = False,
) -> list[dict[str, Any]]:
    """The steps of a daily session. consume_recall=False previews it without changing anything.
    It's ordered so a session stopped early has done the most useful part: what's waiting to
    unblock a question, the reviews most at risk, the topic nearest its target and the coding block,
    then re-tests and the other reviews in turn with the other topics.
    minutes: trim it to about that long (fit_to_minutes); None is the full session. 15 minutes is for
    what's due: with nothing due it's planned as 30. coding=False leaves out the coding block, and
    teach=True has even 15 minutes go on to the next level (a "Keep going" session)."""
    from swe_tutor.engine import interview

    beliefs = mastery.mastery_map(db)  # read once: planning changes none of them
    edges, reach = mastery.topic_edges_and_reach(db, beliefs)
    recalls = [r for r in recall_steps(db, edges, consume_recall) if graph.in_scope(r["topic_id"])]
    # Another subject's reviews are left out in the query, so they never crowd this one's out.
    due = scheduler.due_units(db, limit=REVIEW_CAP + 50, topics=graph.scope_topics())
    now = scheduler.now_utc()
    # The likeliest forgotten are asked first, and are the ones kept when more are due than fit.
    at_risk = sorted((u for u in due if graph.active(u.topic_id)), key=lambda u: scheduler.retrievability(u, now))[:REVIEW_CAP]
    ordered = at_risk[:LEAD_REVIEWS] + scheduler.interleave(at_risk[LEAD_REVIEWS:], graph)
    reviews = contrast_reviews(db, graph, [review_step(graph, u) for u in ordered])
    # Active job applications pull the frontier toward what their interviews ask, and topics
    # today's interviews don't ask aren't started (ones you've started keep going).
    steer = interview.steering(db, graph, edges)
    # A topic parked for you (below) comes back when a goal needs it, or once you've studied it yourself.
    aside = pace.parked_for_you(graph)
    back = aside.keys() & (on_the_way(graph, edges, steer.goals) | pace.studied_since(db, aside))
    graph.parked -= back
    # A codebase's own topics are started only in its sessions (engine/codebase.py); their reviews
    # come up here like any other.
    starts = _topic_starts(db)
    frontier = [
        f
        for f in compute_frontier(graph, edges, set(starts), goals=steer.goals)
        if (f.in_progress or f.topic_id not in steer.held_back) and not is_repo_track(f.track_id)
    ]
    # A level resting after a struggle, or right for today and waiting for a later day, gives its place to
    # another topic (engine/pace.py).
    flagged = set(hard.levels(db, beliefs=beliefs))
    resting, reteach = pace.levels(db, edges, hard=flagged)
    frontier = [f for f in frontier if (f.topic_id, f.level) not in resting]
    wip = open_topics(db, frontier)  # a level resting takes no place under the limit
    quiet: list[str] = []
    if wip and wip[0] > wip[1]:  # too many open: ones that have gone quiet, and aren't toward a goal, are parked
        idle = [f.topic_id for f in frontier if f.in_progress and not f.toward_goal]
        quiet = pace.quiet(db, graph, idle)[: wip[0] - wip[1]]
        graph.parked |= set(quiet)
        frontier = [f for f in frontier if f.topic_id not in graph.parked]
        wip = (wip[0] - len(quiet), wip[1])
    if consume_recall and (quiet or back):
        pace.set_aside(db, quiet, back)
    frontier = one_hard_level(frontier, flagged)
    picks = pick_topics(graph, frontier, new_topics, minutes, wip, open_one=new_topic_due(db, graph, starts))
    # The started topic nearest its target comes first; the rest keep their order.
    if not finish_first(frontier, minutes, wip):  # (those come least learned first)
        picks.sort(key=lambda f: (not f.in_progress, levels_left(graph, f) if f.in_progress else 0))
    # A catch-up left over from a diagnostic or an unfinished session comes first: it unblocks a question.
    from swe_tutor.engine import catchup

    _, waiting = catchup.pending_steps(db)
    follow_ups = [st for st in follow_up_steps(db, consume_recall) if graph.active(st["topic_id"])]
    steps: list[dict[str, Any]] = [st for st in waiting if graph.active(st["topic_id"])] + list(recalls)
    later = list(follow_ups)  # quick questions for after the first topic and the coding block
    # Misconceptions you keep coming back to, re-tested on their own schedule (engine/misconceptions.py).
    misconceptions.link_follow_ups(db, follow_ups)
    later += misconceptions.check_steps(db, graph, {st["of"] for st in follow_ups if st.get("of")},
                                        {st["misconception"] for st in follow_ups if st.get("misconception")})
    later += tracing_steps(db, graph, {(r["topic_id"], r["level"]) for r in reviews})
    steps += reviews[:LEAD_REVIEWS]
    later += reviews[LEAD_REVIEWS:]
    # Alternated with the other topics, so new learning is interleaved with retrieval of older
    # material rather than done in one block.
    chunks = [later[i : i + REVIEW_CHUNK] for i in range(0, len(later), REVIEW_CHUNK)]
    studied = stats.studied_lessons(db)
    coding_steps = coding_block(db, graph, edges) if coding else []
    planned = {(r["topic_id"], r["level"]) for r in reviews}
    units = {(u.topic_id, u.level): u for u in db.scalars(select(ReviewUnit))} if any(
        not p.in_progress for p in picks) else {}
    for i in range(max(len(chunks) + 1, len(picks))):
        if 0 < i <= len(chunks):
            steps += chunks[i - 1]
        if i < len(picks):
            pick = picks[i]
            block = topic_block(db, pick.topic_id, pick.level, studied, reteach.get((pick.topic_id, pick.level)),
                                beginner(graph, edges, pick.topic_id))
            if not pick.in_progress:
                pulled = prerequisite_reviews(db, graph, pick.topic_id, now, planned, units)
                planned |= {(st["topic_id"], st["level"]) for st in pulled}
                steps += pulled + [{**st, "fresh": True} for st in block]
            else:
                steps += block
        if i == 0:
            # After the first topic, so a session you stop early has still moved one on; before the
            # rest, so reviews never crowd it out.
            steps += coding_steps
    problem = leetcode_step(db, graph, [st["topic_id"] for st in steps], reach) if coding and (
        minutes is None or minutes >= LEETCODE_MIN_MINUTES) else None
    if problem:
        steps = [st for st in steps if st["type"] != "coding" or st.get("stage") == "predict"]
        steps.append(problem)
    build = build_step(db, graph, beliefs)
    steps += [build] if build else []
    steps = review_formats(db, graph, steps, beliefs)
    if minutes and minutes <= SESSION_LENGTHS[0] and not teach and not any_due(steps):
        minutes = SESSION_LENGTHS[1]
    return fit_to_minutes(steps, minutes, teach) if minutes else steps


STALE_AFTER = timedelta(hours=12)


def end_stale(db: Session) -> int:
    """End sessions left open more than 12 hours: a new day starts a new session, and the old
    one's ending still has work to do (carry its re-tests over, write the day's study log,
    write the next questions overnight)."""
    cutoff = datetime.now(UTC) - STALE_AFTER
    stale = [
        s
        for s in db.scalars(select(StudySession).where(StudySession.ended_at.is_(None)))
        if scheduler._as_utc(s.started_at) < cutoff
    ]
    for s in stale:
        end(db, s)
    return len(stale)


def in_subject(stmt: Any, graph: Graph) -> Any:
    """`stmt` (a select of StudySession) narrowed to the subject `graph` is scoped to, if any."""
    return stmt.where(StudySession.subject_id == graph.subject) if graph.subject else stmt


def _remember_subject(db: Session, graph: Graph) -> None:
    """The subject a session starts in is the one work done with no request (writing ahead) is for."""
    if graph.subject and get_setting(db, "last_subject") != graph.subject:
        set_setting(db, "last_subject", graph.subject)


def end_open(db: Session, graph: Graph) -> None:
    """One session at a time in each subject: starting a new one ends an open one (its answers are
    kept), rather than leaving it to linger and plan the same reviews twice. Another subject's
    waits for you to switch back."""
    for open_one in db.scalars(in_subject(
        select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind.not_in(("pocket", "interview"))),
        graph,
    )):
        end(db, open_one)


def start_daily(db: Session, new_topics: int = NEW_TOPICS_PER_SESSION, minutes: int | None = None,
                more: bool = False) -> StudySession:
    """A daily session. more: "Keep going" after one (no second coding block today). Never empty:
    when the plan has nothing left, what comes next instead (keep_going_steps)."""
    from swe_tutor.db.models import Catchup

    end_stale(db)  # first, so their re-tests come into this session
    graph = load_graph(db)
    end_open(db, graph)
    _remember_subject(db, graph)
    s = StudySession(
        kind="daily",
        subject_id=graph.studying(),
        state={
            "queue": plan_daily(db, graph, new_topics, minutes=minutes, coding=not more, teach=more)
            or keep_going_steps(db, graph, minutes or KEEP_GOING_MINUTES),
            "current": None,
            "history": [],
            "requeued": [],
            "practice_counts": {},
        },
    )
    db.add(s)
    db.flush()
    for cid in {st["catchup"] for st in s.state["queue"] if st.get("catchup")}:
        c = db.get(Catchup, cid)
        c.status, c.session_id = "active", s.id
    return s


# ---------------------------------------------------------------- phone reviews ("pocket" sessions)

# A phone review takes about this long (multiple choice, or a sentence or two).
PHONE_REVIEW_MINUTES = 1.5
POCKET_LENGTHS = (5, 10, 15)
# Nothing due: review early the learned levels due within this long (FSRS takes early reviews in
# its stride), least well remembered first.
EARLY_WITHIN = timedelta(days=2)


def phone_step(graph: Graph, topic_id: str, level: int, **extra: Any) -> dict[str, Any]:
    track = graph.topics[topic_id].track_id
    return {
        "type": "review",
        "topic_id": topic_id,
        "level": level,
        "kinds": generate.phone_kinds(track, level),
        "phone": True,
        **extra,
    }


def pocket_units(db: Session, graph: Graph, when: datetime | None = None) -> tuple[list, list]:
    """Due reviews the phone can do (one per topic: its highest phone-eligible due level), and
    those that need the Mac (a topic whose due levels are all too deep for a phone question)."""
    when = when or datetime.now(UTC)
    top: dict[str, Any] = {}
    mac: dict[str, Any] = {}
    for u in db.scalars(select(ReviewUnit).where(ReviewUnit.due <= when).order_by(ReviewUnit.due)):
        if not graph.active(u.topic_id):
            continue
        if generate.phone_eligible(graph.topics[u.topic_id].track_id, u.level):
            if u.topic_id not in top or u.level > top[u.topic_id].level:
                top[u.topic_id] = u
        else:
            mac[u.topic_id] = u
    phone = sorted(top.values(), key=lambda u: scheduler._as_utc(u.due))
    return phone, [u for t, u in mac.items() if t not in top]


def early_units(db: Session, graph: Graph, exclude: set[str]) -> list:
    """Learned levels the phone can review that come due soon, least well remembered first."""
    now = datetime.now(UTC)
    soon = [
        u
        for u in db.scalars(select(ReviewUnit).where(ReviewUnit.due > now, ReviewUnit.due <= now + EARLY_WITHIN))
        if graph.active(u.topic_id)
        and u.topic_id not in exclude
        and generate.phone_eligible(graph.topics[u.topic_id].track_id, u.level)
    ]
    best: dict[str, Any] = {}
    for u in soon:
        if u.topic_id not in best or u.level > best[u.topic_id].level:
            best[u.topic_id] = u
    return sorted(best.values(), key=lambda u: scheduler.retrievability(u, now))


def plan_pocket(db: Session, graph: Graph, minutes: int = 10) -> list[dict[str, Any]]:
    """A phone review session of about `minutes`: due reviews the phone can do, interleaved
    across tracks; if they don't fill it, early reviews of what's due soon."""
    n = max(1, round(minutes / PHONE_REVIEW_MINUTES))
    due, _ = pocket_units(db, graph)
    steps = [phone_step(graph, u.topic_id, u.level) for u in scheduler.interleave(due, graph)[:n]]
    if len(steps) < n:
        taken = {st["topic_id"] for st in steps}
        steps += [
            phone_step(graph, u.topic_id, u.level, early=True) for u in early_units(db, graph, taken)[: n - len(steps)]
        ]
    return steps


def start_pocket(db: Session, minutes: int = 10) -> StudySession:
    """A phone review session. It never ends an open Mac session (that waits for you; reviews done
    here drop out of it), only an older phone one."""
    end_stale(db)
    graph = load_graph(db)
    for open_one in db.scalars(in_subject(
        select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind == "pocket"), graph
    )):
        end(db, open_one)
    _remember_subject(db, graph)
    s = StudySession(
        kind="pocket",
        subject_id=graph.studying(),
        state={
            "queue": plan_pocket(db, graph, minutes),
            "current": None,
            "history": [],
            "requeued": [],
            "practice_counts": {},
        },
    )
    db.add(s)
    db.flush()
    return s


def reviewed_elsewhere(db: Session, s: StudySession) -> set[tuple[str, int]]:
    """Levels reviewed in another session (on the other device) since this one started: their
    reviews here are dropped, so the phone and the Mac never review the same level twice."""
    rows = db.execute(
        select(Item.topic_id, Item.level)
        .join(Attempt, Attempt.item_id == Item.id)
        .where(
            Attempt.context.in_(("review", "recall", "remediation")),
            Attempt.created_at >= s.started_at,
            Attempt.session_id != s.id,
            Attempt.discounted.is_(False),  # erased as a silly mistake: that review still to do
        )
    )
    return {(t, lvl) for t, lvl in rows}


def start_focus(db: Session, topic_id: str) -> StudySession:
    """A session on one chosen topic (from the Map), at its next level. One right for today says so, as its
    steps would all be dropped (`_settled`)."""
    edges = mastery.topic_edges(db)
    level = min(5, edges.get(topic_id, 0) + 1)
    if mastery.confirming_today(db.get(mastery.Mastery, (topic_id, level))):
        raise ValueError(f"You've got L{level} right today. Come back on a later day: getting it right again then is "
                         "what learns it.")
    s = StudySession(
        kind="focus",
        subject_id=subjects.of_topic(db, topic_id),
        state={
            "queue": topic_block(db, topic_id, level, beginner=beginner(load_graph(db), edges, topic_id)),
            "current": None,
            "history": [],
            "requeued": [],
            "practice_counts": {},
        },
    )
    db.add(s)
    db.flush()
    return s


# Labs (Practice -> Labs): a topic's `lab:` makes its questions hands-on (Topic.lab). A lab session
# practises the lab's learned topics with those questions, then teaches the next one you can start.
LAB_KINDS = {"sql": ["sql"], "git": ["shell"], "debug": ["debug", "shell"], "security": ["fix", "debug"], "torch": ["code", "numeric"]}
LAB_LEVEL_CAP = 3  # labs practise L1-L3; deeper levels are about trade-offs, asked in words
# A whole debugging task, or an attack to stop, needs the topic's basics first.
LAB_MIN_LEVEL = {"debug": 2, "security": 2, "torch": 2}


def lab_kinds(graph: Graph, topic_id: str, level: int = 1) -> list[str]:
    """The hands-on kind a lab session asks on a topic: SQL for the SQL lab, shell tasks for git and
    for incidents, debug tasks for code topics in the debugging lab, and in the security lab one
    file to make safe at L2, then a small package too from L3."""
    t = graph.topics[topic_id]
    if t.lab == "debug":
        return ["debug"] if t.track_id in generate.CODE_TRACKS else ["shell"]
    if t.lab == "security":
        return ["fix"] if level <= 2 else ["debug", "fix"]
    if t.lab == "torch":
        # Code only when PyTorch is installed; otherwise the lab asks the idea as a number.
        return [generate.kinds_for(t.track_id, level, lab="torch")[0]]
    return LAB_KINDS[t.lab][:1] if t.lab else []
LAB_QUESTIONS = 2  # on a learned topic's deepest lab level, plus one on the level below


def lab_topics(graph: Graph, lab: str) -> list[Topic]:
    """The lab's topics in the subjects you're in, in curriculum order."""
    return sorted((t for t in graph.topics.values() if t.lab == lab and t.track_id not in graph.idle),
                  key=lambda t: (graph.tracks[t.track_id].order_index, t.order_index))


def plan_lab(db: Session, graph: Graph, lab: str, minutes: int | None = None) -> list[dict[str, Any]]:
    edges = mastery.topic_edges(db)
    topics = lab_topics(graph, lab)
    steps: list[dict[str, Any]] = []
    for t in topics:
        top = min(edges.get(t.id, 0), LAB_LEVEL_CAP)
        if top >= max(1, LAB_MIN_LEVEL.get(lab, 1)):
            levels = [top] * LAB_QUESTIONS + ([top - 1] if top - 1 >= LAB_MIN_LEVEL.get(lab, 1) else [])
            steps += [{"type": "practice", "topic_id": t.id, "level": lvl, "kinds": lab_kinds(graph, t.id, lvl), "lab": lab}
                      for lvl in levels if lvl >= 1]
    open_now = {f.topic_id: f for f in compute_frontier(graph, edges)}
    after = next((t for t in topics if t.id in open_now and edges.get(t.id, 0) < min(t.target_level, LAB_LEVEL_CAP)),
                 None)
    if after is not None:
        steps += topic_block(db, after.id, open_now[after.id].level, stats.studied_lessons(db),
                             beginner=beginner(graph, edges, after.id))
    return fit_to_minutes(steps, minutes) if minutes else steps


def start_lab(db: Session, lab: str, minutes: int | None = None) -> StudySession:
    """A lab session (`plan_lab`). Nothing to do yet: says which topic to learn first."""
    graph = load_graph(db)
    if lab not in LAB_KINDS:
        raise KeyError(lab)
    steps = plan_lab(db, graph, lab, minutes)
    if not steps:
        topics = lab_topics(graph, lab)
        if not topics:
            raise ValueError("This lab belongs to another subject: switch to it to practise here.")
        raise ValueError(f"Nothing to practise yet: the lab starts with {topics[0].name}, once its prerequisites are learned.")
    s = StudySession(kind="focus", subject_id=subjects.of_topic(db, steps[0].get("topic_id")),
                     state={"queue": steps, "current": None, "history": [], "requeued": [], "practice_counts": {},
                            "lab": lab})
    db.add(s)
    db.flush()
    return s


# Test out: two harder questions at a topic's target depth. Both right shows the levels below are
# known (like the diagnostic's inference), so their lessons and practice are skipped; a miss
# means learning it the usual way, which follows straight on. Long kinds (whole programs, design
# write-ups) are left out: a test out should take minutes. So it stops at L4: L5 is learned by two
# whole designs (gates.py), which quick questions can't stand in for.
TESTOUT_QUESTIONS = 2
TESTOUT_SKIP_KINDS = ("code", "design", "shell", "sql", "debug", "review_diff", "prompt", "delegate")


def testout_level(topic: Topic, edge: int) -> int | None:
    """The level you'd test out of a topic at: its target, up to L4. None once you know it that far."""
    level = min(topic.target_level, mastery.MAX_LEVEL - 1)
    return level if edge < level else None


def _testout_steps(topic: Topic, level: int) -> list[dict[str, Any]]:
    kinds = [k for k in generate.kinds_for(topic.track_id, level, lab=topic.lab) if k not in TESTOUT_SKIP_KINDS] or ["mcq", "short"]
    return [
        {"type": "testout", "topic_id": topic.id, "level": level, "kinds": kinds, "n": i + 1}
        for i in range(TESTOUT_QUESTIONS)
    ]


OFFER_CHECKS = 2  # a lesson with fewer checks than this says too little to offer a test-out on


def _testout_offer(db: Session, s: StudySession, graph: Graph, step: dict, attempt: Attempt) -> dict[str, Any] | None:
    """After a topic's first lesson, when every check in it went right first time with no help and no
    guessing: the offer to test out of the topic instead of practising what you may already know. Once
    a topic, on the lesson's last check. Not on a level that's been hard, or taught again."""
    topic_id, level = step["topic_id"], step["level"]
    topic = graph.topics.get(topic_id)
    if (level != 1 or s.kind not in ("daily", "focus", "custom") or step.get("catchup") or topic is None
            or is_repo_track(topic.track_id) or is_drill_track(topic.track_id)):
        return None
    state = _state(s)
    mine = [h for h in state.get("history", []) if (h.get("topic_id"), h.get("level")) == (topic_id, level)]
    if any(st["type"] in ("lesson", "check") and (st["topic_id"], st["level"]) == (topic_id, level)
           for st in state.get("queue", [])) or any(h.get("reteach") for h in mine):
        return None
    ids = [h["attempt_id"] for h in mine if h["type"] == "check" and h.get("attempt_id")]
    checks = [*db.scalars(select(Attempt).where(Attempt.id.in_(ids))), attempt] if ids else [attempt]
    if len(checks) < OFFER_CHECKS or any(
            a.score < mastery.CORRECT_SCORE or a.hints_used or a.assisted or a.confidence == 1 for a in checks):
        return None
    to = testout_level(topic, mastery.topic_edges(db).get(topic_id, 0))
    if to is None or hard.levels(db, topic_id):
        return None
    state["testout_offer"] = {"topic_id": topic_id, "level": to}
    _save(s, state)
    return {"level": to}


def take_testout(db: Session, s: StudySession) -> dict[str, Any]:
    """Take the test-out on offer: its questions take the place of the rest of the topic's block, and the
    first is served. A miss goes back to practice (_after_testout)."""
    state = _state(s)
    step = state.get("current") or {}
    if step.get("type") == "testout" and not step.get("answered"):
        return current(db, s)  # asked for twice: it's already on screen
    offer = state.pop("testout_offer", None)
    if offer is None:
        raise ValueError("There's no test-out on offer now. You can test out of a topic from its page.")
    topic_id = offer["topic_id"]
    rest = [st for st in state.get("queue", [])
            if not (st["type"] in ("practice", "try_first", "retest") and (st["topic_id"], st["level"]) == (topic_id, step["level"]))]
    state["queue"] = [*_testout_steps(load_graph(db).topics[topic_id], offer["level"]), *rest]
    _save(s, state)
    return advance(db, s)


def start_testout(db: Session, topic_id: str) -> StudySession:
    graph = load_graph(db)
    topic = graph.topics[topic_id]
    edge = mastery.topic_edges(db).get(topic_id, 0)
    level = testout_level(topic, edge)
    if level is None:
        raise ValueError("You already know this topic to its target depth" if edge >= topic.target_level else
                         "You already know this topic to L4. L5 takes two whole answers on different days, so it can't be "
                         "tested out of.")
    queue = _testout_steps(topic, level)
    s = StudySession(
        kind="focus", subject_id=subjects.of_topic(db, topic_id),
        state={"queue": queue, "current": None, "history": [], "requeued": [], "practice_counts": {}},
    )
    db.add(s)
    db.flush()
    return s


def _after_testout(db: Session, s: StudySession, graph: Graph, step: dict, attempt: Attempt) -> dict[str, Any]:
    """Passed (all right): mark the levels up to this one known. A miss: learn it normally next."""
    topic_id, level = step["topic_id"], step["level"]
    state = _state(s)
    queue = [st for st in state.get("queue", []) if not (st["type"] == "testout" and st["topic_id"] == topic_id)]
    if attempt.score < mastery.CORRECT_SCORE:
        edges = mastery.topic_edges(db)
        state["queue"] = queue + topic_block(db, topic_id, min(5, edges.get(topic_id, 0) + 1),
                                             beginner=beginner(graph, edges, topic_id))
        _save(s, state)
        return {"passed": False, "level": level}
    answered = db.scalars(
        select(Attempt)
        .join(Item)
        .where(Attempt.session_id == s.id, Attempt.context == "testout", Item.topic_id == topic_id)
    ).all()
    if len(answered) < TESTOUT_QUESTIONS:
        return {"passed": None, "level": level, "remaining": TESTOUT_QUESTIONS - len(answered)}
    award.place(db, topic_id, level, tested=True)
    state["queue"] = queue
    _save(s, state)
    # Only a hard level isn't learned by it yet.
    return {"passed": True, "level": level,
            "waits": not mastery.is_mastered(db.get(mastery.Mastery, (topic_id, level)))}


RELEARN_WINDOW = timedelta(days=30)


def relearn_level(db: Session, topic_id: str) -> int:
    """The lowest level of the topic with a miss in the last 30 days (1 if none)."""
    since = datetime.now(UTC) - RELEARN_WINDOW
    missed = db.scalars(
        select(Item.level)
        .join(Attempt, Attempt.item_id == Item.id)
        .where(
            Item.topic_id == topic_id,
            Attempt.created_at >= since,
            Attempt.score < mastery.CORRECT_SCORE,
            Attempt.context != "pretest",
            Attempt.discounted.is_(False),
        )
    ).all()
    return min(missed, default=1)


def start_relearn(db: Session, topic_id: str) -> StudySession:
    """Go back over a topic you keep missing (Progress, "Needs work"): its lesson again from the
    lowest level you've missed lately, then practice. Levels from that one up that the diagnostic
    only inferred go back to unknown, since your answers say the guess was wrong; levels you
    learned by answering keep their record, and the practice updates them as usual."""
    level = relearn_level(db, topic_id)
    mastery.forget_inferred(db, topic_id, level)
    base = {"topic_id": topic_id, "level": level}
    queue = [{"type": "lesson", "style": "worked", **base}, *_practice(base)]
    s = StudySession(
        kind="focus", subject_id=subjects.of_topic(db, topic_id),
        state={"queue": queue, "current": None, "history": [], "requeued": [], "practice_counts": {}},
    )
    db.add(s)
    db.flush()
    return s


def start_diagnostic(
    db: Session,
    track_id: str | None,
    from_scratch: bool = False,
    topics: list[str] | None = None,
    label: str | None = None,
) -> StudySession:
    """A diagnostic over a track, or over a set of topics from any tracks (`topics`: e.g. the
    concepts a codebase relies on; `label` says whose, as `codebase: <slug>`)."""
    graph = load_graph(db)
    edges = mastery.topic_edges(db)
    state = diagnostic.new_state(graph, track_id, edges, topics=topics)
    if label:
        state["label"] = label
    if from_scratch:
        state["done"] = True
    s = StudySession(
        kind="diagnostic", track_id=track_id, subject_id=subjects.of_topic(db, next(iter((graph.track_topics(track_id) if track_id else None) or topics or []), None)),
        state={"queue": [], "current": None, "history": [], "diagnostic": state},
    )
    db.add(s)
    db.flush()
    if from_scratch:
        end(db, s)
    return s


# ---------------------------------------------------------------- serving steps


def _topic_payload(graph: Graph, topic_id: str) -> dict[str, Any]:
    t = graph.topics[topic_id]
    return {
        "id": t.id,
        "name": t.name,
        "track_id": t.track_id,
        "track": graph.tracks[t.track_id].name,
        "summary": t.summary,
        "maths": subjects.is_maths(t.track_id),
    }


def shuffled_lines(item: Item) -> list[str]:
    lines = list(item.data.get("lines", []))
    if item.kind == "parsons":
        lines = code_runner.without_blank_lines(lines)  # questions from before they were left out
    rng = random.Random(item.id)
    shuffled = lines[:]
    rng.shuffle(shuffled)
    if shuffled == lines and len(lines) > 1:
        shuffled = shuffled[1:] + shuffled[:1]
    return shuffled


def item_payload(item: Item) -> dict[str, Any]:
    """What the learner sees: never includes answers, tests or rubrics."""
    p: dict[str, Any] = {
        "id": item.id,
        "kind": item.kind,
        "prompt": item.prompt,
        "level": item.level,
        "difficulty": item.difficulty,
    }
    if item.kind in ("mcq", "two_tier"):
        p["choices"] = item.data.get("choices", [])
    if item.kind == "two_tier":
        p["reasons"] = item.data.get("reasons", [])
    if item.data.get("marked_on"):  # what each point marks, in the question's words; never the points
        p["marked_on"] = item.data["marked_on"]
    if item.kind == "contrast":  # the labels to choose from, and the situations without their answers
        p["choices"] = item.data.get("choices", [])
        p["cases"] = [c["text"] for c in item.data.get("contrast_cases", [])]
    if item.kind == "prompt":  # the visible examples only; the hidden cases decide the score
        p["examples"] = [
            {"input": c["input"], "expected": c["expected"]} for c in item.data.get("cases", []) if c.get("visible")
        ]
        p["check"] = item.data.get("check", "label")
    if item.kind == "sql":  # the tables to query (the SQL that makes them); never the expected rows
        p["starter_code"] = item.data.get("starter_code", "")
    if item.kind == "debug":  # the package, its failing test and the real failure; never the fix
        p["files"] = item.data.get("files") or {}
        p["test_file"] = item.data.get("tests", "")
        p["traceback"] = item.data.get("expected_output", "")
    if item.kind == "delegate" and item.data.get("starter_code"):  # the interface to specify
        p["starter_code"] = item.data["starter_code"]
    if item.kind in ("parsons", "trace"):
        p["lines"] = shuffled_lines(item)
    if item.kind == "planted_bug":  # the code to read, in order, with its real line numbers
        p["lines"] = item.data.get("lines", [])
        p["first_line"] = item.data.get("start", 1)
    if item.repo_id is not None:
        # Where the code it quotes is, so the page can open each file at those lines.
        p["repo"] = item.data.get("repo")
        p["snippets"] = [{k: s.get(k) for k in ("file", "start", "end")} for s in item.data.get("snippets", [])]
    if item.kind == "change":  # the real files to start from; never its hidden checks
        p.update(files=item.data.get("files", {}), task=item.data.get("task"), minutes=item.data.get("minutes"))
    if item.kind in ("code", "modify", "fix"):  # modify/fix: the program to change or debug
        p["starter_code"] = item.data.get("starter_code", "")
    if language := item.data.get("language"):  # not Python: the editor and Run use it
        p["language"] = language
    if item.kind in ("fix", "debug") and code_runner.EXPLOIT_TEST in item.data.get("tests", ""):
        p["security"] = True  # an attack to stop (the security lab): its exploit tests stay hidden
    if card := open_book.reference(item):  # the facts to look up, never the answer (llm/open_book.py)
        p["reference"] = card
    return p


def _step_kinds(graph: Graph, step: dict[str, Any]) -> list[str]:
    if step.get("kinds"):  # a step that asks for particular kinds (the coding block)
        return step["kinds"]
    topic = graph.topics[step["topic_id"]]
    return generate.kinds_for_step(topic.track_id, step["type"], step["level"], lab=topic.lab)


def _resolve_item(db: Session, graph: Graph, step: dict[str, Any], exclude: set[int]) -> Item | None:
    if step.get("resource_id"):
        return generate.select_resource_item(db, graph, step["resource_id"], exclude)
    if step["type"] == "retest":
        item = generate.select_retest(db, graph, step["of"], exclude)
        if item is not None:
            return item  # else any question on the topic will do
    if step["type"] == "build":
        return generate.select_build(db, graph, step["topics"], step["topic_id"], exclude)
    purpose = "generate_diagnostic" if step["type"] == "diagnostic" else "generate_items"
    kinds = (practice_kinds(db, graph, step) if step["type"] in ("practice", "remediation") else None) or _step_kinds(graph, step)
    return generate.select_item(
        db,
        graph,
        mastery.topic_edges(db),
        step["topic_id"],
        step["level"],
        kinds,
        exclude,
        purpose=purpose,
        difficulty=target_difficulty(db, step),
        phone=bool(step.get("phone")),
        after_miss=bool(step.get("after_miss")),
        concepts=gates.to_show(db, graph, [step]).get((step["topic_id"], step["level"])),
        wait_for_concept=step["type"] == "practice",  # a review is asked with what's waiting
    )


def target_difficulty(db: Session, step: dict[str, Any]) -> int:
    """How hard the next question should be (1-3). Learning is fastest when you get most, but not
    all, questions right (about 85%: Wilson et al., 2019), so practice starts easy after a lesson,
    gets harder with each right answer in a row and eases off after a miss, nudged a step by how
    often you've been right lately in the track (engine/difficulty.py). The last question before a
    level counts as learned is a hard one, whether it completes a run or a wait for a later day.
    Reviews and probes are medium."""
    if step["type"] == "testout":
        return 3  # it's a test of whether you already know it well
    if step["type"] not in ("practice", "remediation"):
        return 2
    row = db.get(mastery.Mastery, (step["topic_id"], step["level"]))
    streak = row.streak if row else 0
    if streak >= mastery.STREAK_TO_MASTER - 1 or (row is not None and row.provisional_since is not None):
        return 3
    topic = db.get(Topic, step["topic_id"])
    nudge = difficulty.shift(difficulty.recent_accuracy(db, topic.track_id)) if topic else 0
    return max(1, min(3, 1 + streak + nudge))


def session_item_ids(s: StudySession) -> set[int]:
    """Questions this session has used or set aside for a later step (a lesson's checks): never
    served twice in one session, nor picked for another step."""
    ids = {h["item_id"] for h in s.state.get("history", []) if h.get("item_id")}
    cur = s.state.get("current") or {}
    if cur.get("item_id"):
        ids.add(cur["item_id"])
    for st in s.state.get("queue", []):
        ids.update(i for i in [st.get("item_id"), *st.get("spare", [])] if i)
    return ids


def remaining_steps(s: StudySession) -> list[dict[str, Any]]:
    """Steps a daily/focus session will still serve: the current one if it isn't resolved, then the queue."""
    steps = list(s.state.get("queue", []))
    cur = s.state.get("current")
    if cur and not cur.get("answered") and not cur.get("item_id") and cur["type"] not in ("diagnostic", "explain"):
        steps.insert(0, cur)
    return steps


def diagnostic_step(graph: Graph, d: dict[str, Any], topic_id: str) -> dict[str, Any]:
    return {
        "type": "diagnostic",
        "topic_id": topic_id,
        "level": min(d["probe_level"], graph.topics[topic_id].target_level),
    }


# Steps that can be served out of order when the next one isn't prepared yet.
INDEPENDENT = {"review", "recall"}
BLOCK_HEADS = {"lesson", "try_first"}


def _ready(db: Session, graph: Graph, s: StudySession, step: dict[str, Any]) -> bool:
    return prepare.readiness(db, graph, [step], session_item_ids(s))[0]


def _pick_ready(db: Session, graph: Graph, s: StudySession, queue: list[dict[str, Any]]) -> int:
    """Index of the step to serve next: the first, unless it isn't prepared and a later one is.

    Only independent steps move: a review or recall question, or (when the next step starts a
    topic block or is a review) another topic's whole block. A block's own order (lesson then
    practice) never changes, and remediation and explanations stay where they are.
    """
    mix = _mix_in(db, s, queue)
    if mix and _ready(db, graph, s, queue[mix]):
        return mix
    if _ready(db, graph, s, queue[0]):
        return 0
    head = queue[0]
    if head.get("catchup"):
        # A catch-up was asked for now: nothing goes before it, not even a quick review. Its lesson
        # is waited for (or written) when served.
        return 0
    blocks_may_move = head["type"] in BLOCK_HEADS | INDEPENDENT
    for i, step in enumerate(queue[1:], start=1):
        movable = step["type"] in INDEPENDENT or (
            blocks_may_move and step["type"] in BLOCK_HEADS and step["topic_id"] != head["topic_id"]
        )
        if movable and _ready(db, graph, s, step):
            return i
    return 0


def _mix_in(db: Session, s: StudySession, queue: list[dict[str, Any]]) -> int:
    """Once a topic's practice is going well (2 right in a row), alternate its remaining practice
    with reviews and other topics you're practising, instead of finishing it in one block.
    Mixing helps you tell similar ideas apart (interleaving, g = 0.42: Brunmair & Richter, 2019).
    Returns the index of the step to serve instead of the head, or 0."""
    head = queue[0]
    if head["type"] != "practice" or head.get("catchup"):
        return 0
    row = db.get(mastery.Mastery, (head["topic_id"], head["level"]))
    history = s.state.get("history", [])
    if row is None or row.streak < 2 or not history:
        return 0
    if (history[-1].get("topic_id"), history[-1].get("level")) != (head["topic_id"], head["level"]):
        return 0  # just alternated
    practised = {(h["topic_id"], h["level"]) for h in history if h.get("attempt_id")}
    for i, st in enumerate(queue[1:], start=1):
        if st.get("catchup"):
            continue
        if st["type"] in INDEPENDENT:
            return i
        key = (st["topic_id"], st["level"])
        if (
            st["type"] == "practice"
            and key != (head["topic_id"], head["level"])
            and key in practised
            and not any(
                q["type"] in ("lesson", "check", "try_first", "pretest") and (q["topic_id"], q["level"]) == key
                for q in queue[:i]
            )
        ):
            return i
    return 0


def _take_next(
    db: Session, graph: Graph, s: StudySession, queue: list[dict[str, Any]]
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Pop the step to serve now (see _pick_ready) and return it with the rest of the queue."""
    i = _pick_ready(db, graph, s, queue)
    if i == 0:
        return queue[0], queue[1:]
    if queue[i]["type"] in BLOCK_HEADS:
        # Move that topic's whole block forward, so its lesson and practice stay together.
        topic_level = (queue[i]["topic_id"], queue[i]["level"])
        j = i + 1
        while (
            j < len(queue)
            and queue[j]["type"] not in INDEPENDENT
            and (queue[j]["topic_id"], queue[j]["level"]) == topic_level
        ):
            j += 1
        block = queue[i:j]
        return block[0], block[1:] + queue[:i] + queue[j:]
    return queue[i], queue[:i] + queue[i + 1 :]


def _settled(db: Session, step: dict[str, Any]) -> bool:
    """A lesson or practice for a level you've mastered since the session was planned: dropped.
    Catch-ups keep theirs (you asked to learn it), and so do a codebase's Interview prep questions
    (chosen for a task type, at a level you've reached: engine/codebase_prep.py) and a lab's
    (hands-on practice on levels you've learned is what a lab is for: `plan_lab`), and a lesson you
    built on a level you'd passed (engine/lesson_build.py). A level right for today, waiting for a
    right answer on a later day, is done for today too (mastery.settled)."""
    return _settled_type(step) and mastery.settled(db.get(mastery.Mastery, (step["topic_id"], step["level"])))


def _reteach_card(db: Session, graph: Graph, step: dict[str, Any]) -> dict[str, Any] | None:
    """What a re-teach step shows: its card, written now if the preparation worker hasn't yet."""
    from swe_tutor.engine import lesson_help

    attempt = db.get(Attempt, step["of"])
    if attempt is None:
        return None
    if is_repo_track(graph.topics[step["topic_id"]].track_id):
        return lesson_help.taught_before(db, step["topic_id"], step["level"], attempt.item.data.get("skill") or "")
    if lesson_help.reteach_card(db, step["topic_id"], step["level"], step["of"]) is None:
        db.commit()  # never hold a write lock while a worker or Claude writes it
        prepare.wait_for(prepare.step_key(graph, step))
    card = lesson_help.reteach(db, graph, mastery.topic_edges(db), attempt)
    return lesson_help.as_dicts(db, [card])[0]


def _ready_probe(db: Session, graph: Graph, s: StudySession, d: dict[str, Any]) -> str | None:
    """The best topic to probe next, or a near-best one whose question is already written."""
    options = diagnostic.acceptable(graph, d)
    for topic_id in options:
        if _ready(db, graph, s, diagnostic_step(graph, d, topic_id)):
            return topic_id
    return options[0] if options else None


def current(db: Session, s: StudySession) -> dict[str, Any]:
    """The step the learner should see now (resolving items/lessons lazily)."""
    if s.ended_at is not None:
        return {"type": "complete", "summary": s.summary}
    graph = load_graph(db)
    state = _state(s)
    step = state.get("current")

    if step is None:
        if s.kind == "diagnostic":
            d = state["diagnostic"]
            topic_id = _ready_probe(db, graph, s, d) if not d["done"] else None
            if topic_id is None:
                end(db, s)
                return {"type": "complete", "summary": s.summary}
            step = diagnostic_step(graph, d, topic_id)
        else:
            if s.kind == "interview":
                # Open-ended: keep the next questions queued (engine/interview.py).
                from swe_tutor.engine import interview

                interview.refill(db, graph, s)
                state = _state(s)
            from swe_tutor.engine import mock

            if mock.over(s):
                # A timed mock's time is up: the answer you were on counted, nothing new starts.
                end(db, s)
                return {"type": "complete", "summary": s.summary}
            elsewhere = reviewed_elsewhere(db, s)

            def waiting(state: dict[str, Any]) -> list[dict[str, Any]]:
                return [
                    st
                    for st in state.get("queue", [])
                    if not _settled(db, st)
                    and not (st["type"] in ASKED_TYPES and _asks(state, (st["topic_id"], st["level"])) >= MAX_ASKS)
                    and not (st["type"] == "review" and (st["topic_id"], st["level"]) in elsewhere)
                    and (s.kind != "pocket" or (st["type"] == "review" and st.get("phone")))
                ]

            queue = waiting(state)
            if not queue and s.kind == "custom":
                # A custom session plans its next levels as you learn (engine/custom.py).
                from swe_tutor.engine import custom

                _save(s, {**state, "queue": []})
                custom.refill(db, graph, s)
                state = _state(s)
                queue = waiting(state)
            if not queue:
                end(db, s)
                return {"type": "complete", "summary": s.summary}
            step, state["queue"] = _take_next(db, graph, s, queue)
        state["current"] = step
        _save(s, state)
        db.flush()

    topic = _topic_payload(graph, step["topic_id"])
    progress = study_progress(db, graph, s, step)
    from swe_tutor.engine import catchup

    catchup_info = catchup.progress(db, s, step)

    if (
        step["type"] == "lesson"
        and is_repo_track(graph.topics[step["topic_id"]].track_id)
        and not generate.has_lesson(db, step["topic_id"], step["level"])
    ):
        # Codebase lessons come only from its bank (engine/codebase.py stock shows the gap).
        state = _state(s)
        state["current"] = None
        _save(s, state)
        db.flush()
        return current(db, s)
    if step["type"] == "lesson":
        if step.get("interview") and is_drill_topic(step["topic_id"]):
            from swe_tutor.engine import interview

            interview.taught(db, step["topic_id"])
        edges, reach = mastery.topic_edges_and_reach(db)
        from swe_tutor.vault.notes import read_my_notes

        notes = read_my_notes(graph.topics[step["topic_id"]])
        db.commit()  # never hold a write lock during a Claude call
        # A part coming back after its catch-up shows the very lesson it came from.
        lesson = db.get(Lesson, step["lesson_id"]) if step.get("lesson_id") else None
        if lesson is None:
            prepare.wait_for(prepare.lesson_key(step["topic_id"], step["level"], step.get("reteach")))
            lesson = generate.get_lesson(
                db,
                graph,
                edges,
                step["topic_id"],
                step["level"],
                step.get("style", "worked"),
                notes,
                since=step.get("reteach"),
            )
        if step.get("part") is None and lesson.content.get("parts"):
            step = _lay_out_lesson(s, step, lesson)
            progress = study_progress(db, graph, s, step)
        _write_lesson_to_vault(db, graph, lesson)
        prior = [learner_notes.as_dict(db, n) for n in learner_notes.notes_for(db, step["topic_id"], step["level"])]
        return {
            "type": "lesson",
            "step": step,
            "topic": topic,
            "lesson": lesson.content,
            "lesson_id": lesson.id,
            "style": step.get("style"),
            "progress": progress,
            "catchup": catchup_info,
            "my_notes": prior,
            "video": lesson_video(db, step["topic_id"]),
            "leetcode": leetcode.for_topic(db, step["topic_id"], reach),
        }

    if step["type"] == "leetcode":
        problem = db.get(LeetCodeProblem, step["slug"])
        if problem is None:  # gone from the list since it was planned
            state = _state(s)
            state["current"] = None
            _save(s, state)
            db.flush()
            return current(db, s)
        _, reach = mastery.topic_edges_and_reach(db)
        return {"type": "leetcode", "step": step, "topic": topic, "problem": leetcode.as_dict(problem, reach),
                "progress": progress}

    if step["type"] == "reteach_card":
        card = _reteach_card(db, graph, step)
        if card is None:  # nothing to show again (a codebase topic with no lesson): just the re-test, from tomorrow
            return advance(db, s)
        return {"type": "reteach_card", "step": step, "topic": topic, "card": card, "progress": progress}

    if step["type"] == "explain":
        if not step.get("answered") and explained(db, step["topic_id"]):
            # Queued before you explained this topic (once per topic is enough): skip it.
            state = _state(s)
            state["current"] = None
            _save(s, state)
            db.flush()
            return current(db, s)
        return {
            "type": "explain",
            "step": step,
            "topic": topic,
            "progress": progress,
            "prompt": explain_prompt(graph, step["topic_id"], step["level"]),
        }

    if (
        step.get("item_id")
        and not step.get("served_at")
        and (chosen := db.get(Item, step["item_id"])) is not None
        and chosen.retired
    ):
        # Chosen in advance, then retired (e.g. a kind of question no longer asked): a fresh one instead.
        step = {k: v for k, v in step.items() if k != "item_id"}
        state = _state(s)
        state["current"] = step
        _save(s, state)
        db.flush()
    if step.get("item_id") and not step.get("served_at"):
        # A question chosen in advance (a lesson's check, a catch-up's retry), shown from now.
        step = {**step, "served_at": datetime.now(UTC).isoformat()}
        state = _state(s)
        state["current"] = step
        _save(s, state)
        db.flush()
    if not step.get("item_id"):
        db.commit()
        exclude = session_item_ids(s)
        # Nothing ready and a worker writing it right now: wait for that rather than write it
        # twice. With a question ready, never wait: the worker is only topping up spares for
        # this topic, which can take half a minute (writing, then checking each question).
        if not prepare.readiness(db, graph, [step], exclude)[0]:
            key = prepare.step_key(graph, step)
            prepare.wait_for(key)
            leases.wait_while_held(leases.key_str(key))  # ...or the other machine (Mac or phone) writing it
        if step["type"] == "interview":
            from swe_tutor.engine import interview

            item = interview.resolve(db, graph, s, step, exclude)
        else:
            item = _resolve_item(db, graph, step, exclude)
        if item is None:
            # Nothing could be produced (e.g. generation failed validation): skip the step.
            state = _state(s)
            state["current"] = None
            _save(s, state)
            db.flush()
            return current(db, s)
        from swe_tutor.engine import codebase

        if step["type"] in codebase.EXCHANGE_STEPS and codebase.is_exchange(item):
            step = codebase.as_exchange(step, item)  # an L4+ codebase question with follow-ups
        step = {**step, "item_id": item.id, "served_at": datetime.now(UTC).isoformat()}
        state = _state(s)
        state["current"] = step
        _save(s, state)
        db.flush()
    item = db.get(Item, step["item_id"])
    if step["type"] == "interview":
        from swe_tutor.engine import interview

        return {
            "type": "item",
            "step": step,
            "context": "interview",
            "topic": topic,
            "item": item_payload(item),
            "progress": progress,
            "solution_revealed": bool(step.get("assisted")),
            "source": None,
            "catchup": None,
            "has_lesson": False,
            "has_notes": False,
            "build_topics": [],
            "answer": given_answer(db, s),
            "interview": interview.payload(db, s, step, item),
        }
    # While practising, the lesson for this level can be reopened (not in reviews: those test recall).
    has_lesson = (
        step["type"] in ("practice", "remediation")
        and generate.has_lesson(db, item.topic_id, item.level)
    )
    has_notes = step["type"] in ("practice", "remediation") and bool(
        learner_notes.notes_for(db, item.topic_id, item.level)
    )
    return {
        "type": "item",
        "step": step,
        "context": step["type"],
        "topic": topic,
        "item": item_payload(item),
        "progress": progress,
        "solution_revealed": bool(step.get("assisted")),
        "source": _source(db, item),
        "catchup": catchup_info,
        "has_lesson": has_lesson,
        "has_notes": has_notes,
        "build_topics": [graph.topics[t].name for t in step.get("topics", []) if t in graph.topics],
        "answer": given_answer(db, s),
    }


def _lay_out_lesson(s: StudySession, step: dict[str, Any], lesson) -> dict[str, Any]:
    """Show a lesson part by part: part 1, a check on it, part 2, a check on it, and so on, then
    the block's practice. Each part is one small skill (Math Academy's knowledge points; small
    learner-paced segments are learned better than one long text: Mayer's segmenting principle)."""
    keep = {k: step[k] for k in ("topic_id", "level", "style", "catchup", "interview", "lesson_id", "refresher") if k in step}
    steps: list[dict[str, Any]] = []
    for i, part in enumerate(lesson.content["parts"]):
        if i:
            steps.append({"type": "lesson", **keep, "part": i})
        ids = part.get("item_ids", [])
        if ids:
            steps.append({"type": "check", **keep, "part": i, "item_id": ids[0], "spare": ids[1:2]})
    pretest = next(
        (
            h
            for h in reversed(s.state.get("history", []))
            if h.get("type") == "pretest"
            and (h["topic_id"], h["level"]) == (step["topic_id"], step["level"])
            and h.get("item_id")
        ),
        None,
    )
    if pretest:
        steps.append(
            {
                "type": "check",
                **keep,
                "part": len(lesson.content["parts"]) - 1,
                "item_id": pretest["item_id"],
                "spare": [],
                "pretest": True,
            }
        )
    step = {**step, "part": 0}
    state = _state(s)
    state["current"] = step
    state["queue"] = steps + list(state.get("queue", []))
    _save(s, state)
    return step


def _source(db: Session, item: Item) -> dict[str, Any] | None:
    """The resource a question is about, if it's a question on something you read or watched."""
    r = db.get(Resource, item.resource_id) if item.resource_id else None
    return {"title": r.title, "url": r.url, "kind": r.kind} if r else None


# Rough minutes for steps that only exist once a session is under way (a lesson's later parts
# and their checks), for the "minutes left" shown while you study.
RUNNING_MINUTES = {"check": 2, "testout": 3, "explain": 5, "diagnostic": 1}


def minutes_left(s: StudySession) -> int:
    """About how long the rest of a session takes: you choose sessions by minutes, so that's
    what's shown, not just steps."""
    if s.kind == "diagnostic":
        d = s.state["diagnostic"]
        return max(0, d["max_items"] - len(d["asked"])) * RUNNING_MINUTES["diagnostic"]
    current = s.state.get("current")
    left = list(s.state.get("queue", [])) + ([current] if current else [])

    def minutes(st: dict[str, Any]) -> float:
        if st["type"] == "lesson" and st.get("part") is not None:
            return 2  # one small part of a lesson already laid out
        return RUNNING_MINUTES.get(st["type"]) or _step_minutes(st)

    practice = plan_minutes(left) - sum(_step_minutes(st) for st in left)  # not planned yet, but likely
    return round(sum(minutes(st) for st in left) + practice)


def _progress(s: StudySession, edges: dict[str, int] | None = None) -> dict[str, Any]:
    """How far a session is. A custom one needs `edges` (mastery.topic_edges): only its next levels
    are queued, so what's left comes from its goal."""
    if s.kind == "diagnostic":
        d = s.state["diagnostic"]
        return {
            "done": len(d["asked"]),
            "total": d["max_items"],
            "minutes_left": minutes_left(s),
            "past": len(_past(s)),
        }
    done = len(s.state.get("history", []))
    remaining = len(s.state.get("queue", [])) + (1 if s.state.get("current") else 0)
    out = {"done": done, "total": done + remaining, "minutes_left": minutes_left(s), "past": len(_past(s)),
           "tally": tally(s)}
    if s.kind == "custom" and s.state["custom"]["goal"]:  # (a refresher of a built lesson has none)
        from swe_tutor.engine import custom

        c, edges = s.state["custom"], edges or {}
        out["goal"] = {"total": len(c["goal"]), "left": len(custom.remaining(c, edges))}
        out["minutes_left"] += round(sum(custom.level_minutes(g["level"], g["check"]) for g in custom.ahead(s, edges)))
    from swe_tutor.engine import mock

    if mock.running(s):
        out.update(past=0, mock=mock.clock(s))  # no looking back at marks until the debrief
    if s.kind == "interview":
        # A drill counts its questions, not the technique lessons (and their checks) in between.
        out["questions"] = sum(1 for h in s.state.get("history", []) if h.get("type") == "interview")
    return out


# Steps whose answer moves a level's belief toward learned, so a countdown makes sense beside them.
COUNTDOWN_TYPES = {"practice", "review", "recall", "retest", "retry", "remediation", "check", "coding"}


def level_progress(db: Session, graph: Graph, s: StudySession, step: dict[str, Any] | None) -> dict[str, Any] | None:
    """About how many more right answers the level a step is on needs to be learned
    (mastery.right_to_learn), or None where it doesn't apply: lessons, a diagnostic, interview
    drills, a mock, and topics outside the graph."""
    from swe_tutor.engine import mock

    if (
        not step
        or step.get("type") not in COUNTDOWN_TYPES
        or s.kind in ("diagnostic", "interview")
        or mock.running(s)
        or step.get("topic_id") not in graph.topics
        or not step.get("level")
    ):
        return None
    topic_id, level = step["topic_id"], step["level"]
    rule = award.rules(db, graph, topic_id, level)
    return mastery.right_to_learn(db.get(mastery.Mastery, (topic_id, level)), level,
                                  needs=rule.needs.get(level, mastery.NO_GATE), waits=level in rule.waits, run=rule.run)


# The families a session's remaining steps are summed up in ("what's next").
OUTLOOK_FAMILY = {
    "pretest": "new", "lesson": "new", "try_first": "new",
    "practice": "practice", "check": "practice", "explain": "practice", "testout": "check",
    "review": "review", "recall": "review",
    "retest": "retry", "reteach_card": "retry", "retry": "retry", "remediation": "retry",
    "coding": "coding", "leetcode": "leetcode", "build": "build",
}
QUESTION_TYPES = {"pretest", "try_first", "practice", "check", "review", "recall", "retest", "retry", "remediation",
                  "coding", "testout"}


def outlook(db: Session, graph: Graph, s: StudySession, edges: dict[str, int] | None = None) -> list[dict[str, Any]]:
    """The rest of a session after the step on screen, summed up in blocks for the "what's next"
    line: a new topic (its lesson and questions), more questions on a level, a run of reviews, a
    retry, coding, a build. Practice on levels learned, or right for today, since the plan is left out
    (`current` drops it). A custom session's goal carries on past its queue, so the levels after it follow
    (`edges` given). An estimate: answers change what comes next, so it's recomputed after each one."""
    queue = list(s.state.get("queue", []))
    ids = {st["topic_id"] for st in queue if st.get("topic_id")}
    learned = {
        (m.topic_id, m.level)
        for m in db.scalars(select(mastery.Mastery).where(mastery.Mastery.topic_id.in_(sorted(ids))))
        if mastery.settled(m)
    } if ids else set()
    blocks: list[dict[str, Any]] = []
    for st in queue:
        family = OUTLOOK_FAMILY.get(st["type"], "other")
        key = (st.get("topic_id"), st.get("level"))
        if family in ("new", "practice") and key in learned and _settled_type(st):
            continue
        last = blocks[-1] if blocks else None
        same_topic = last is not None and last["topic_id"] == key[0] and last["level"] == key[1]
        merge = last is not None and (
            (family == "review" and last["kind"] == "review")
            or (same_topic and family == last["kind"] and family not in ("new", "build", "leetcode"))
            or (same_topic and last["kind"] == "new" and family in ("practice", "new"))
        )
        if not merge:
            topic = graph.topics.get(key[0]) if key[0] else None
            last = {"kind": family, "topic_id": None if family == "review" else key[0],
                    "name": None if family == "review" or topic is None else topic.name,
                    "level": None if family == "review" else key[1], "questions": 0, "lesson": False,
                    "minutes": 0.0}
            blocks.append(last)
        last["questions"] += st["type"] in QUESTION_TYPES
        last["lesson"] = last["lesson"] or st["type"] == "lesson"
        last["minutes"] += _step_minutes(st)
    if s.kind == "custom" and edges is not None:
        from swe_tutor.engine import custom

        for g in custom.ahead(s, edges):
            if g["topic_id"] not in graph.topics:
                continue
            base = {"topic_id": g["topic_id"], "name": graph.topics[g["topic_id"]].name, "level": g["level"]}
            if g["check"]:
                blocks.append({**base, "kind": "check", "level": s.state["custom"]["need"][g["topic_id"]],
                               "questions": TESTOUT_QUESTIONS, "lesson": False,
                               "minutes": TESTOUT_QUESTIONS * STEP_MINUTES["practice"]})
            # The question before a new topic's first lesson, then practice (custom.level_minutes).
            before = g["level"] == 1 and not beginner(graph, edges, g["topic_id"])
            blocks.append({**base, "kind": "new", "questions": len(_practice(base)) + before, "lesson": True,
                           "minutes": custom.level_minutes(g["level"])})
    for b in blocks:
        b["minutes"] = round(b["minutes"])
    return blocks


def _settled_type(step: dict[str, Any]) -> bool:
    """The step kinds `_settled` drops once their level is learned (keeping its exceptions)."""
    return (
        step["type"] in ("lesson", "try_first", "practice", "pretest", "check")
        and not step.get("catchup")
        and not step.get("lab")
        and not step.get("refresher")
        and not (step.get("prep") and step.get("item_id"))
        and not step.get("interview")
    )


def study_progress(db: Session, graph: Graph, s: StudySession, step: dict[str, Any] | None) -> dict[str, Any]:
    """`_progress` plus what's only shown while studying: the countdown on the level the step is
    on (`level`) and the rest of the session summed up (`outlook`)."""
    from swe_tutor.engine import mock

    edges = mastery.topic_edges(db, today=True) if s.kind == "custom" else None
    out = _progress(s, edges)
    out["level"] = level_progress(db, graph, s, step)
    if s.kind not in ("diagnostic", "interview") and not mock.running(s):
        out["outlook"] = outlook(db, graph, s, edges)
    return out


# ---------------------------------------------------------------- looking back


def _past(s: StudySession) -> list[dict[str, Any]]:
    """The steps you can go back to: answered questions and lesson parts, oldest first. Not the
    question you're on, once answered (it's still on screen), nor explanations."""
    history = [h for h in s.state.get("history", []) if h.get("attempt_id") or h["type"] == "lesson"]
    cur = s.state.get("current") or {}
    if history and cur.get("attempt_id") and history[-1].get("attempt_id") == cur["attempt_id"]:
        history = history[:-1]
    return history


def past_step(db: Session, s: StudySession, index: int) -> dict[str, Any] | None:
    """A step you've already done, as it was: the question, your answer and its feedback (with the
    note box you were offered), or the lesson part. Read-only: nothing is answered or graded again.
    None when there's no such step."""
    past = _past(s)
    if not 0 <= index < len(past):
        return None
    step = past[index]
    graph = load_graph(db)
    topic = _topic_payload(graph, step["topic_id"])
    where = {"index": index, "count": len(past)}
    if step["type"] == "lesson":
        lesson = generate.cached_lesson(db, step["topic_id"], step["level"], any_format=True, since=step.get("reteach"))
        if lesson is None:
            lesson = generate.cached_lesson(db, step["topic_id"], step["level"], any_format=True)
        return {"type": "lesson", "step": step, "topic": topic, "lesson": lesson.content if lesson else {}, **where}
    attempt = db.get(Attempt, step["attempt_id"])
    item = attempt.item
    feedback = dict(attempt.feedback or {})
    if step["type"] == "pretest":
        # Held back as when you answered it: the lesson answers it, then it's asked again.
        result = {"attempt_id": attempt.id, "score": None, "feedback": {"verdict": "pretest"}}
    else:
        if feedback.get("unfamiliar"):
            feedback = {k: v for k, v in feedback.items() if k not in REVEAL_KEYS}
        mine, why = (
            (None, "")
            if feedback.get("unfamiliar")
            else learner_notes.for_question(db, item, _part_skill(db, item, step))
        )
        missed = (
            attempt.score is not None
            and attempt.score < mastery.CORRECT_SCORE
            and step["type"] != "diagnostic"
            and not feedback.get("unfamiliar")
        )
        result = {
            "attempt_id": attempt.id,
            "score": attempt.score,
            "feedback": feedback,
            "your_note": {**learner_notes.as_dict(db, mine), "match": why} if mine else None,
            "note_prompts": learner_notes.note_prompts(attempt) if missed else [],
        }
    return {
        "type": "item",
        "step": step,
        "context": step["type"],
        "topic": topic,
        "item": item_payload(item),
        "response": {} if attempt.dont_know else attempt.response,
        "result": result,
        **where,
    }


def explain_prompt(graph: Graph, topic_id: str, level: int) -> str:
    t = graph.topics[topic_id]
    subject = subjects.find(graph.tracks[t.track_id].subject_id)
    who = "a junior engineer" if subject.id == subjects.SWE_ID else "someone"
    return (
        f"Explain **{t.name}** to {who} who hasn't met it before. Cover {subject.explain_depth(level)}, "
        f"and include one concrete example. Aim for 100-250 words, in your own words."
    )


# ---------------------------------------------------------------- answering


def _slow(item: Item, duration_ms: int | None) -> bool:
    return duration_ms is not None and duration_ms > 2000 * EXPECTED_SECONDS.get(item.kind, 300)


def submit(
    db: Session,
    s: StudySession,
    response: dict[str, Any],
    confidence: int | None,
    duration_ms: int | None,
    dont_know: bool = False,
    hints_used: int = 0,
    unfamiliar: bool = False,
    refresh_notes: bool = True,
) -> dict[str, Any]:
    """Grade an answer. unfamiliar ("New to me") counts as "I don't know"; the reply then leaves
    out the answer, which comes back after the catch-up. refresh_notes=False leaves updating the
    vault to the caller (the API does it after replying, so you aren't kept waiting for it). The
    reply carries the session's running count (`tally`)."""
    step = copy.deepcopy(s.state.get("current") or {})
    result = _submit(db, s, response, confidence, duration_ms, dont_know, hints_used, unfamiliar, refresh_notes)
    _count_answer(db, s, step.get("type"), result)
    # The countdown and what's next, after this answer: a miss can queue a retry, a learned level
    # drops its remaining practice.
    return {**result, "tally": tally(s), "progress": study_progress(db, load_graph(db), s, step)}


def kept_reply(s: StudySession) -> dict[str, Any] | None:
    """The reply to the current step's answer, if it was answered already: an answer sent again
    (the page's "Try again" while marking, or a resend after a dropped connection) gets the first
    mark back rather than being marked a second time."""
    step = (s.state or {}).get("current") or {}
    return s.state.get("reply") if step.get("answered") and step.get("replied") else None


def given_answer(db: Session, s: StudySession) -> dict[str, Any] | None:
    """Your answer to the question you're on and the marks it got, once it's answered: leaving while
    they're on screen and coming back shows them again, not a blank question."""
    reply = kept_reply(s)
    attempt = db.get(Attempt, reply["attempt_id"]) if reply and reply.get("attempt_id") else None
    if attempt is None:
        return None
    response = attempt.response or {}
    if "exchange" in response:  # an interview's: your main answer (follow-ups come with the marks)
        response = next((t.get("response") or {} for t in response["exchange"] if t.get("by") == "learner"), {})
    return {"response": {} if attempt.dont_know else response, "result": reply}


def keep_reply(s: StudySession, reply: dict[str, Any]) -> None:
    """Kept with the step until the session moves on (a new `current` has no `replied`)."""
    from fastapi.encoders import jsonable_encoder

    state = _state(s)
    if not (state.get("current") or {}).get("answered"):
        return
    state["current"] = {**state["current"], "replied": True}
    state["reply"] = jsonable_encoder(reply)
    _save(s, state)


def tally(s: StudySession) -> dict[str, int]:
    """What the session has added up to so far: right answers and levels learned. Kept in the
    session (not the page), so leaving and resuming carries on from it; a catch-up's steps are the
    session's own, so they count too. It only ever counts up."""
    t = s.state.get("tally") or {}
    return {"right": t.get("right", 0), "learned": len(t.get("learned", []))}


def _count_answer(db: Session, s: StudySession, step_type: str | None, result: dict[str, Any]) -> None:
    from swe_tutor.engine import mock

    if step_type == "explain" or mock.running(s):  # a mock's marks wait for its debrief
        return
    score = result.get("score")
    right = score is not None and score >= mastery.CORRECT_SCORE
    level = (result.get("mastery") or {}).get("level")
    item = db.get(Item, result["item_id"]) if result.get("item_id") else None
    learned = bool(result.get("newly_mastered")) and step_type != "interview" and item is not None and level
    if not right and not learned:
        return
    state = _state(s)
    t = state.setdefault("tally", {"right": 0, "learned": []})
    t["right"] = t.get("right", 0) + right
    if learned and [item.topic_id, level] not in t.setdefault("learned", []):
        t["learned"].append([item.topic_id, level])
    _save(s, state)
    db.flush()


def _submit(
    db: Session,
    s: StudySession,
    response: dict[str, Any],
    confidence: int | None,
    duration_ms: int | None,
    dont_know: bool,
    hints_used: int,
    unfamiliar: bool,
    refresh_notes: bool,
) -> dict[str, Any]:
    dont_know = dont_know or unfamiliar
    state = _state(s)
    step = state.get("current")
    if step is None:
        raise ValueError("No current step to answer")
    graph = load_graph(db)

    if step["type"] == "explain":
        return _submit_explanation(db, s, graph, step, response.get("text", ""), duration_ms)
    if step["type"] == "interview":
        from swe_tutor.engine import interview

        return interview.submit(db, s, step, response, confidence, duration_ms, dont_know, hints_used)

    item = db.get(Item, step["item_id"])
    assisted = bool(step.get("assisted"))
    # Asking the tutor before answering is help, like a hint: an answer it led you to is weaker
    # evidence that you knew it (unguarded AI help during practice lowers later performance:
    # Bastani et al., 2025). In a diagnostic, which infers whole chains of topics from one answer,
    # it counts as "I don't know".
    # Asking what the question means costs nothing (llm/tutor.py help_asked).
    messages, notes = tutor_messages(db, item.id, step.get("served_at")), bool(step.get("notes_opened"))
    taught = bool(messages or notes) and step["type"] == "diagnostic"
    undo = slip.take(db, s, graph, step, item)  # what this answer can change, if it turns out a misread
    db.commit()
    asked = len(messages) if taught or dont_know else tutor.help_asked(item, messages)
    hints_used = min(MAX_HINTS, max(hints_used, asked) + notes)
    outcome = grade.grade(item, response, dont_know=dont_know)
    if step["type"] != "pretest":  # that one's mark is never shown or counted
        outcome = grade.second_mark(item, response, outcome)
    if unfamiliar:
        outcome.feedback["unfamiliar"] = True
    context = "try_first" if step["type"] == "try_first" else step["type"]
    attempt = Attempt(
        item_id=item.id,
        session_id=s.id,
        context=context,
        response=response,
        dont_know=dont_know,
        confidence=confidence,
        duration_ms=duration_ms,
        score=outcome.score,
        feedback=outcome.feedback,
        hints_used=hints_used,
        assisted=assisted,
        graded_by=outcome.graded_by,
    )
    db.add(attempt)
    db.flush()

    effects = _apply_answer(db, s, graph, step, item, attempt, undo, taught=taught)
    if step["type"] == "retry" and step.get("catchup"):
        from swe_tutor.engine import catchup

        catchup.finish(db, step["catchup"])
    if refresh_notes:
        _update_notes(db, graph, item.topic_id)
    if step["type"] not in ("diagnostic", "pretest"):
        _queue_retest(s, step, attempt)
    if step["type"] == "pretest":
        # Held back: the lesson answers it, then it's asked again.
        return {
            "attempt_id": attempt.id,
            "item_id": item.id,
            "score": None,
            "feedback": {"verdict": "pretest"},
            "high_confidence_error": False,
            "tutor_help": hints_used,
            **effects,
        }
    return _reply(db, step, item, attempt, effects, hints_used, unfamiliar)


def _apply_answer(db: Session, s: StudySession, graph: Graph, step: dict[str, Any], item: Item, attempt: Attempt,
                  undo: dict[str, Any] | None, taught: bool = False) -> dict[str, Any]:
    """A marked answer's effects: mastery and reviews (apply_learning), then the session's record of it
    (history, the step answered, and what a silly mistake would put back: `undo`, from slip.take)."""
    effects = apply_learning(db, s, graph, step, item, attempt, taught=taught)
    state = _state(s)
    state.setdefault("history", []).append({**step, "attempt_id": attempt.id, "score": attempt.score})
    state["current"] = {**step, "answered": True, "attempt_id": attempt.id}
    state.pop(slip.UNDO_KEY, None)
    if undo is not None and slip.erasable(attempt):
        state[slip.UNDO_KEY] = {**undo, "attempt_id": attempt.id}
    _save(s, state)
    db.flush()
    return effects


def _reply(db: Session, step: dict[str, Any], item: Item, attempt: Attempt, effects: dict[str, Any], asked: int,
           unfamiliar: bool) -> dict[str, Any]:
    """What the page shows after an answer (a pretest's is held back instead: _submit)."""
    feedback = attempt.feedback or {}
    if unfamiliar:
        feedback = {k: v for k, v in feedback.items() if k not in REVEAL_KEYS}
    confidence = attempt.confidence
    # Your own words, back right after you answer (not when the answer is held back for a catch-up).
    part = None if unfamiliar else _lesson_part(db, item, step)
    mine, why = (None, "") if unfamiliar else learner_notes.for_question(db, item, (part or {}).get("skill", ""))
    effects["your_note"] = {**learner_notes.as_dict(db, mine), "match": why} if mine else None
    missed = attempt.score < mastery.CORRECT_SCORE and step["type"] != "diagnostic" and not unfamiliar
    effects["note_prompts"] = learner_notes.note_prompts(attempt) if missed else []
    # A lesson part's question missed: the one kind of help on that part most likely to help.
    lesson_check = step["type"] == "check" and not step.get("pretest") and part is not None
    effects["help_nudge"] = {"part": step["part"], "kind": lesson_help.nudge(part)} if missed and lesson_check else None

    return {
        "attempt_id": attempt.id,
        "item_id": item.id,
        "score": attempt.score,
        "feedback": feedback,
        "high_confidence_error": (confidence or 0) >= 3 and attempt.score < 0.5,
        "tutor_help": asked,
        "led": asked >= mastery.HINTS_TOO_MANY,  # right, but doesn't show what the level needs to see
        **effects,
    }


def regrade(db: Session, attempt: Attempt, previous: float) -> dict[str, Any] | None:
    """A disputed answer marked again (attempt.score and feedback hold the new mark), made to count as if
    it had been marked so from the start.

    The answer on screen is replayed exactly: what its first mark set off is put back, as a silly mistake
    puts it back (the snapshot slip.take kept), then it's applied at the new mark. Returns the page's new
    reply. An earlier answer can't be replayed (answers since have built on what it set off), so it's
    corrected by its own evidence instead (_regrade_earlier); returns None."""
    s = db.get(StudySession, attempt.session_id) if attempt.session_id else None
    state = (s.state or {}) if s is not None else {}
    snap = state.get(slip.UNDO_KEY)
    if (s is None or snap is None or snap.get("attempt_id") != attempt.id
            or (state.get("current") or {}).get("attempt_id") != attempt.id):
        _regrade_earlier(db, attempt, previous)
        return None
    asked = (state.get("reply") or {}).get("tutor_help", 0)
    slip.put_back(db, snap)
    s.state = copy.deepcopy(snap["state"])
    flag_modified(s, "state")
    step = dict(s.state["current"])
    graph = load_graph(db)
    undo = {k: v for k, v in snap.items() if k != "attempt_id"}
    effects = _apply_answer(db, s, graph, step, attempt.item, attempt, undo)
    _queue_retest(s, step, attempt)
    result = _reply(db, step, attempt.item, attempt, effects, asked, unfamiliar=False)
    _count_answer(db, s, step.get("type"), result)
    reply = {**result, "tally": tally(s), "progress": study_progress(db, graph, s, step)}
    keep_reply(s, reply)  # coming back to the page shows the new mark
    db.flush()
    return reply


def _regrade_earlier(db: Session, attempt: Attempt, previous: float) -> None:
    """An earlier answer marked again: its level is put right (award.revise), and a mark raised out of a
    miss also undoes what the miss set off (rescore.undo_miss_effects)."""
    from swe_tutor.engine import rescore

    award.revise(db, load_graph(db), attempt, previous)
    if attempt.score > previous and attempt.score >= mastery.PARTLY_SCORE:
        rescore.undo_miss_effects(db, [attempt])
    db.flush()


MAX_HINTS = 4


def tutor_messages(db: Session, item_id: int, served_at: str | None) -> list[str]:
    """What you asked the tutor about this question since it was put in front of you."""
    from swe_tutor.db.models import ChatMessage

    q = select(ChatMessage.content).where(ChatMessage.thread == f"item:{item_id}", ChatMessage.role == "user")
    if served_at:
        q = q.where(ChatMessage.created_at >= datetime.fromisoformat(served_at))
    return list(db.scalars(q.order_by(ChatMessage.id)))


def tutor_questions(db: Session, item_id: int, served_at: str | None) -> int:
    return len(tutor_messages(db, item_id, served_at))


# What answering shows that "New to me" holds back until the retry.
REVEAL_KEYS = (
    "correct_cases",
    "case_why",
    "explanation",
    "reference_answer",
    "correct_choice",
    "expected_output",
    "correct_lines",
    "accepted",
    "bug_line",
    "original",
)


def _rate_reviews(db: Session, s: StudySession, step: dict, item: Item, attempt: Attempt) -> str | None:
    """Rate the reviews an answer settles, and return when its level's next one is due. Done before the
    answer moves its level (award.answer): one that loses it drops its review, and the miss has to be in
    the log first."""
    # A contrast stands in for the reviews of every topic in its pair: it rates them all.
    targets = [tuple(u) for u in step.get("units") or []] or [(item.topic_id, item.level)]
    due = None
    for unit in (db.get(ReviewUnit, t) for t in targets):
        if unit is None:
            continue
        # What the schedule expected, kept to compare with what happened (predicted vs actual recall).
        if "predicted_recall" not in (attempt.feedback or {}):
            attempt.feedback = {**(attempt.feedback or {}), "predicted_recall": round(scheduler.retrievability(unit), 3)}
        rating = scheduler.rating_for(
            attempt.score,
            confidence=attempt.confidence,
            hints_used=attempt.hints_used,
            assisted=attempt.assisted,
            slow=_slow(item, attempt.duration_ms),
            kind=item.kind,
        )
        scheduler.review(db, unit, rating)
        due = scheduler._as_utc(unit.due).isoformat()
    if step.get("contrast"):
        from swe_tutor.db.settings_store import set_setting

        set_setting(db, "contrast_log", {**(get_setting(db, "contrast_log") or {}),
                                         step["contrast"]: scheduler.now_utc().isoformat()})
    elif attempt.score < mastery.FORGOTTEN_BELOW and step["type"] == "review" and step.get("phone"):
        _requeue_review(s, step)  # the Mac's missed reviews are re-tested instead (_queue_retest)
    return due


def apply_learning(
    db: Session, s: StudySession, graph: Graph, step: dict, item: Item, attempt: Attempt, taught: bool = False
) -> dict[str, Any]:
    """Update mastery, review schedules and the session queue after an answer. taught: the tutor
    helped with a diagnostic question, so it doesn't show what you already knew."""
    topic_id, level = item.topic_id, item.level
    if step["type"] == "pretest":
        return {"mastery": None, "newly_mastered": False, "knocked_out": []}  # before learning: no evidence
    next_review = _rate_reviews(db, s, step, item, attempt) if step["type"] in ("review", "remediation", "recall") else None
    won = award.answer(db, graph, item, attempt, interview=s.kind == "interview")
    row, after = won.row, mastery.is_mastered(won.row)
    if won.new_concept:  # progress through the level: it doesn't count toward its caps (pace.py, _after_practice)
        attempt.feedback = {**(attempt.feedback or {}), "new_concept": True}
    if step.get("misconception"):
        showed_one = bool((attempt.feedback or {}).get("misconceptions"))
        misconceptions.record_check(db, step["misconception"], attempt.score, showed_one)
    effects: dict[str, Any] = {
        "mastery": {"level": level, "p": round(mastery.mean(row), 3), "mastered": after},
        "newly_mastered": won.newly,
        "knocked_out": [],
    }
    if next_review:
        effects["next_review"] = next_review

    if step["type"] == "diagnostic":
        # A right answer you marked as a guess doesn't show you know it: on a multiple-choice
        # question, a guess is right a quarter of the time, and one answer here settles a chain.
        correct = attempt.score >= mastery.CORRECT_SCORE and not taught and attempt.confidence != 1
        state = _state(s)
        d = state["diagnostic"]
        # A right answer that could be a guess settles only its own topic (diagnostic.settles_chain).
        inferred = diagnostic.record_result(graph, d, topic_id, correct, chain=diagnostic.settles_chain(item.kind))
        for t, lvl in inferred:
            award.place(db, t, lvl)
        state["diagnostic"] = d
        _save(s, state)
        effects["diagnostic"] = diagnostic.summary(graph, d)
        return effects

    if attempt.score >= mastery.CORRECT_SCORE and step["type"] in (
        "review",
        "practice",
        "try_first",
        "remediation",
        "recall",
        "retry",
        "check",
        "retest",
        "build",
        "coding",
        "testout",
    ):
        effects["knocked_out"] = scheduler.knock_out_prerequisites(db, graph, topic_id, level=level)

    if step["type"] in ("practice", "try_first"):
        missed = attempt.dont_know or attempt.score < mastery.PARTLY_SCORE
        # A level right for today can't be learned until a later day: practising it more is waste.
        done = after or mastery.confirming_today(row)
        pause = _after_practice(db, s, graph, topic_id, level, done, step.get("catchup"), missed=missed,
                                new_concept=won.new_concept, attempt_id=attempt.id if step["type"] == "practice" else None)
        if pause:
            effects["pause"] = pause
    if step["type"] == "check":
        effects["pretest_skipped"] = _after_check(db, s, graph, step, attempt, after)
        effects["testout_offer"] = _testout_offer(db, s, graph, step, attempt)
    if step["type"] == "build":
        _after_build(db, graph, step, attempt)
    if step["type"] == "testout":
        effects["testout"] = _after_testout(db, s, graph, step, attempt)
    if item.kind == "delegate":
        _change_it_yourself(s, topic_id, level)
    return effects


def _part_skill(db: Session, item: Item, step: dict[str, Any]) -> str:
    """The lesson part (its skill) a question checks, if it's one of a lesson's questions."""
    return (_lesson_part(db, item, step) or {}).get("skill", "")


def _lesson_part(db: Session, item: Item, step: dict[str, Any]) -> dict[str, Any] | None:
    """The lesson part a question checks, if it's one of a lesson's questions."""
    lesson = generate.cached_lesson(db, item.topic_id, item.level)
    parts = lesson.content.get("parts", []) if lesson else []
    if step.get("type") == "check" and not step.get("pretest") and 0 <= step.get("part", -1) < len(parts):
        return parts[step["part"]]
    return next((p for p in parts if item.id in p.get("item_ids", [])), None)



def _change_it_yourself(s: StudySession, topic_id: str, level: int) -> None:
    """After delegating to an agent, change working code on the same idea yourself, straight away.
    Novices who generated code with AI and then had to modify it by hand kept their learning
    (Kazemitabaar et al., 2023); delegating code while still learning a skill, without that,
    cut later quiz scores sharply (Anthropic, 2026)."""
    state = _state(s)
    state["queue"] = [
        {
            "type": "coding",
            "topic_id": topic_id,
            "level": level,
            "kinds": ["modify"],
            "stage": "modify",
            "after_delegate": True,
        },
        *state.get("queue", []),
    ]
    _save(s, state)


def _requeue_review(s: StudySession, step: dict) -> None:
    """Failed reviews come back once later in the session, with a different question."""
    state = _state(s)
    key = f"{step['topic_id']}:{step['level']}"
    if key in state.get("requeued", []):
        return
    state["requeued"] = state.get("requeued", []) + [key]
    queue = list(state.get("queue", []))
    again = {"type": "review", "topic_id": step["topic_id"], "level": step["level"]}
    if step.get("phone"):  # a phone review's second chance is a phone question too
        again.update(phone=True, kinds=step.get("kinds"))
    queue.insert(min(len(queue), 4), again)
    state["queue"] = queue
    _save(s, state)


def _after_practice(
    db: Session,
    s: StudySession,
    graph: Graph,
    topic_id: str,
    level: int,
    mastered_now: bool,
    catchup_id: int | None = None,
    missed: bool = False,
    new_concept: bool = False,
    attempt_id: int | None = None,
) -> dict[str, Any] | None:
    """After a practice answer: more practice until the level is learned (an easier question after
    a miss), up to MAX_PRACTICE_PER_LEVEL (a first right answer on a key concept isn't counted), then
    the weakest prerequisite.

    A first level is stopped sooner (attempt_id: the practice answer): at its third miss it's explained
    again on a short card, asked EASED_QUESTIONS easier questions, then left until tomorrow (pace.levels
    rests it, so no session today brings it back). A beginner's topic may have no prerequisite to fall
    back on, and more questions on what didn't make sense are only more misses. Returns that, for the page
    to say: {card, questions} at the third miss, {done} after the last question."""
    tag = {"catchup": catchup_id} if catchup_id else {}
    state = _state(s)
    queue = list(state.get("queue", []))
    key = f"{topic_id}:{level}"
    counts = dict(state.get("practice_counts", {}))
    counts[key] = counts.get(key, 0) + (not new_concept)
    state["practice_counts"] = counts
    same = [st for st in queue if st["type"] == "practice" and st["topic_id"] == topic_id and st["level"] == level]
    track_id = graph.topics[topic_id].track_id
    may_stop = level == 1 and attempt_id is not None and not catchup_id and not is_repo_track(track_id)
    pause: dict[str, Any] | None = None

    if mastered_now:
        # Mastered: skip remaining practice. No write-up follows: the level's questions were just
        # answered right, so an essay adds no evidence and, asked seconds after the lesson, tests
        # recall of its wording. The why is asked by targeted questions at spaced reviews instead.
        # (An explain step queued by an older session is still served; see `current`.)
        queue = [st for st in queue if st not in same]
    elif may_stop and key in state.get("stopped", []):
        pause = None if same else {"done": True}
    elif may_stop and missed and _misses(state, topic_id, level) + 1 >= pace.STOP_MISSES:
        state["stopped"] = [*state.get("stopped", []), key]
        queue = [st for st in queue if not (st["type"] in ("practice", "retest") and (st["topic_id"], st["level"]) == (topic_id, level))]
        card = sum(st.get("type") == "reteach_card" for st in [*state.get("history", []), *queue]) < MAX_CARDS
        if card:  # none left: more questions with nothing new said would only be more of the same
            base = {"topic_id": topic_id, "level": level}
            queue[0:0] = [{"type": "reteach_card", **base, "of": attempt_id, "stopped": True},
                          *({"type": "practice", **base, "after_miss": True} for _ in range(EASED_QUESTIONS))]
        pause = {"card": card, "questions": EASED_QUESTIONS if card else 0}
    elif same:
        if missed:  # the next practice question on this level comes easier
            same[0]["after_miss"] = True
        else:
            same[0].pop("after_miss", None)
    else:
        if counts[key] < MAX_PRACTICE_PER_LEVEL:
            queue.insert(0, {"type": "practice", "topic_id": topic_id, "level": level, **tag,
                             **({"after_miss": True} if missed else {})})
        else:
            # Struggling after several attempts: shore up the weakest prerequisite, then move on.
            weakest = _weakest_prereq(db, graph, topic_id)
            if weakest:
                queue[0:0] = [{"type": "remediation", "topic_id": weakest[0], "level": weakest[1], **tag}] * 2
    state["queue"] = queue
    _save(s, state)
    return pause


def _misses(state: dict[str, Any], topic_id: str, level: int) -> int:
    """Practice answers missed on a level so far this session."""
    return sum(
        h.get("type") == "practice" and (h.get("topic_id"), h.get("level")) == (topic_id, level)
        and not h.get("catchup") and h.get("score", 1.0) < mastery.PARTLY_SCORE
        for h in state.get("history", [])
    )


def explained(db: Session, topic_id: str) -> bool:
    """Whether you've explained this topic in your own words. Once per topic: writing the same
    explanation again at each level adds little; spaced questions do the rest."""
    return db.scalar(select(Explanation.id).where(Explanation.topic_id == topic_id).limit(1)) is not None


def _after_build(db: Session, graph: Graph, step: dict, attempt: Attempt) -> None:
    """A build that works exercises every topic in it: credit them (and their due reviews) like
    working on an advanced topic credits its prerequisites. The next build comes BUILD_EVERY
    learned levels later, whatever the result."""
    from swe_tutor.db.settings_store import set_setting

    for t, edge in credit_build(db, graph, step, attempt):
        scheduler.knock_out_prerequisites(db, graph, t, level=edge + 1)
    set_setting(db, "learned_at_last_build", len(learned_levels(db, graph)))


def credit_build(db: Session, graph: Graph, step: dict, attempt: Attempt, at: datetime | None = None) -> list[tuple[str, int]]:
    """Credit a build that works to the other topics in it, each at the level you've reached (at: when it
    was answered, in a replay). Returns the (topic, level) ones credited."""
    if attempt.score < mastery.CORRECT_SCORE:
        return []
    ev = award.evidence_of(graph, attempt.item, attempt)
    edges = mastery.topic_edges(db)
    others = [(t, edges[t]) for t in step["topics"] if t != step["topic_id"] and edges.get(t)]
    for t, edge in others:
        award.credit(db, graph, t, edge, ev, 1.0, at=at)
    return others


def _after_check(db: Session, s: StudySession, graph: Graph, step: dict, attempt: Attempt, mastered: bool) -> bool:
    """A missed check gets the part's second question before moving on; once the lesson is done
    and the level mastered, the block's practice isn't needed. A check answered right drops the
    question from before the lesson when it tests the same idea: asked again seconds after you
    got it right, it adds almost nothing (retrieval helps when spaced, Cepeda et al., 2006), and
    it's the repetition that makes a session feel stuck. Returns whether it was dropped."""
    state = _state(s)
    queue = list(state.get("queue", []))
    skipped = False
    if attempt.score >= mastery.CORRECT_SCORE and not step.get("pretest"):
        answered = db.get(Item, step["item_id"])
        kept = []
        for st in queue:
            pretest = db.get(Item, st["item_id"]) if st.get("pretest") and st.get("item_id") else None
            if (
                pretest is not None
                and (st["topic_id"], st["level"]) == (step["topic_id"], step["level"])
                and learner_notes.same_idea(pretest, answered)
            ):
                skipped = True
                continue
            kept.append(st)
        queue = kept
        state["queue"] = queue
        _save(s, state)
    if attempt.score < mastery.CORRECT_SCORE and step.get("spare"):
        queue.insert(
            0,
            {
                **{k: v for k, v in step.items() if k not in ("served_at", "answered", "attempt_id")},
                "item_id": step["spare"][0],
                "spare": [],
            },
        )
        state["queue"] = queue
        _save(s, state)
        return skipped
    lesson_left = any(
        st["type"] in ("lesson", "check") and (st["topic_id"], st["level"]) == (step["topic_id"], step["level"])
        for st in queue
    )
    if mastered and not lesson_left and not step.get("interview"):
        _after_practice(db, s, graph, step["topic_id"], step["level"], True, step.get("catchup"))
    return skipped


def _weakest_prereq(db: Session, graph: Graph, topic_id: str) -> tuple[str, int] | None:
    best = None
    for e in graph.prereqs.get(topic_id, []):
        m = db.get(mastery.Mastery, (e.prereq_id, e.required_level))
        p = mastery.mean(m) if m else 0.5
        if best is None or p < best[0]:
            best = (p, e.prereq_id, e.required_level)
    return (best[1], best[2]) if best else None


def _submit_explanation(
    db: Session, s: StudySession, graph: Graph, step: dict, text: str, duration_ms: int | None
) -> dict[str, Any]:
    topic = graph.topics[step["topic_id"]]
    level = step["level"]
    if not text.strip():
        result = GradeResult(
            score=0.0,
            verdict="incorrect",
            feedback="No explanation written.",
            rubric_hits=[],
            missing=[],
            misconceptions=[],
        )
    else:
        prompt = (
            f"Topic: {topic.name}\nSummary: {topic.summary}\nKey concepts: {', '.join(topic.key_concepts)}\n"
            f"Depth requested: L{level} - {topic.levels.get(str(level), '')}\n\nLearner's explanation:\n{text}"
        )
        db.commit()
        result = llm.structured("grade_deep", prompts.EXPLAIN_GRADER, prompt, GradeResult, max_tokens=4000, topic=topic.id)
    feedback = result.model_dump()
    db.add(Explanation(topic_id=topic.id, level=level, text=text, score=result.score, feedback=feedback))
    # A good explanation is evidence of understanding at the level it was asked for.
    won = award.record(db, graph, topic.id, level, award.explained(result.score))
    state = _state(s)
    state.setdefault("history", []).append({**step, "score": result.score})
    state["current"] = {**step, "answered": True}
    _save(s, state)
    db.flush()
    _update_notes(db, graph, topic.id)
    return {
        "score": result.score,
        "feedback": feedback,
        "mastery": {"level": level, "p": round(mastery.mean(won.row), 3), "mastered": mastery.is_mastered(won.row)},
        "newly_mastered": won.newly,
        "knocked_out": [],
    }


def open_notes(db: Session, s: StudySession) -> list[dict[str, Any]]:
    """Your notes for the current practice question's topic, up to its level. Looking at them
    before answering counts like a hint: the answer then shows less of what you remember."""
    state = _state(s)
    step = state.get("current")
    if not step or not step.get("item_id") or step["type"] not in ("practice", "remediation"):
        raise ValueError("Notes open during practice questions only")
    if not step.get("answered"):
        state["current"] = {**step, "notes_opened": True}
        _save(s, state)
        db.flush()
    item = db.get(Item, step["item_id"])
    return [learner_notes.as_dict(db, n) for n in learner_notes.notes_for(db, item.topic_id, item.level)]


def reveal_solution(db: Session, s: StudySession) -> dict[str, Any]:
    """Show the model answer before answering; the attempt then counts as assisted."""
    state = _state(s)
    step = state.get("current")
    if not step or not step.get("item_id"):
        raise ValueError("No question to reveal")
    item = db.get(Item, step["item_id"])
    state["current"] = {**step, "assisted": True}
    _save(s, state)
    db.flush()
    return {"reference_answer": item.data.get("reference_answer", ""), "explanation": item.data.get("explanation", "")}


def advance(db: Session, s: StudySession) -> dict[str, Any]:
    state = _state(s)
    step = state.get("current")
    if step and step["type"] in ("lesson", "leetcode", "reteach_card"):
        state.setdefault("history", []).append({**step})
    state["current"] = None
    state.pop(slip.UNDO_KEY, None)  # moved on: the answer can't be erased now
    state.pop("testout_offer", None)
    _save(s, state)
    if step and step.get("revisit") and step.get("catchup"):
        from swe_tutor.engine import catchup

        catchup.finish(db, step["catchup"])  # the lesson part it was for, read again
    db.flush()
    return current(db, s)


def skip(db: Session, s: StudySession, retire: bool = True) -> dict[str, Any]:
    """Skip the current step without answering. retire: it's a bad question, so it leaves the bank;
    otherwise ("Not now") it stays there to be asked another time."""
    state = _state(s)
    step = state.get("current")
    if retire and step and step.get("item_id"):
        item = db.get(Item, step["item_id"])
        if item is not None:
            item.retired = True
    if step and step["type"] == "leetcode":
        _stamp_leetcode(db)  # "not today": it comes back after LEETCODE_EVERY, not next session
    state["current"] = None
    state.pop(slip.UNDO_KEY, None)
    _save(s, state)
    db.flush()
    return current(db, s)


def _levels_moved(db: Session, s: StudySession) -> dict[str, list[dict[str, Any]]]:
    """The levels learned (net of any lost again) and confirmed by a spaced review during the
    session, for its recap: what the session achieved, kept with it rather than in the page."""
    from swe_tutor.db.models import ProgressEvent

    events = db.scalars(
        select(ProgressEvent)
        .where(
            ProgressEvent.at >= s.started_at,
            ProgressEvent.at <= (s.ended_at or datetime.now(UTC)),
            ProgressEvent.estimated.is_(False),
        )
        .order_by(ProgressEvent.at)
    )
    learned: dict[tuple[str, int], None] = {}
    confirmed: dict[tuple[str, int], None] = {}
    for e in events:
        key = (e.topic_id, e.level)
        if e.kind == "learned":
            learned[key] = None
        elif e.kind == "lost":
            learned.pop(key, None)
        elif e.kind == "confirmed":
            confirmed[key] = None
    return {
        "learned": [{"topic_id": t, "level": lvl} for t, lvl in learned],
        "confirmed": [{"topic_id": t, "level": lvl} for t, lvl in confirmed],
    }


def end(db: Session, s: StudySession) -> StudySession:
    first = s.ended_at is None  # ending twice (a double click) mustn't redo the bookkeeping
    if first:
        s.ended_at = datetime.now(UTC)
        from swe_tutor.engine import catchup

        catchup.park_unfinished(db, s)
    graph = load_graph(db)
    attempts = list(db.scalars(select(Attempt).where(Attempt.session_id == s.id)))
    # A question before its lesson is asked expecting not to know: it's not counted as a miss.
    counted = [a for a in attempts if a.context != "pretest" and not a.discounted]
    summary: dict[str, Any] = {
        "questions": len(counted),
        "correct": sum(a.score >= mastery.CORRECT_SCORE for a in counted),
        "topics": sorted({a.item.topic_id for a in attempts}),
        "minutes": max(1, stats.session_minutes(db, s, attempts)),
    }
    if s.kind == "diagnostic":
        summary.update(diagnostic.summary(graph, s.state["diagnostic"]))
    else:
        summary.update(_levels_moved(db, s))
        if first:
            _keep_follow_ups(db, attempts, [h for h in s.state.get("history", []) if h.get("type") == "reteach_card"])
            _return_unreached(db, s)
            misconceptions.record_later()  # the wrong ideas it showed, merged with ones you've shown before
        from swe_tutor.engine import mock

        if mock.is_mock(s):
            summary["mock"] = mock.debrief(db, s)
        elif s.kind == "codebase" and (repo := db.scalar(select(Repo).where(Repo.slug == s.state.get("repo")))):
            # Its end screen's Keep going carries on with the same codebase (and the same kind of session).
            summary["repo"] = {"slug": repo.slug, "name": repo.name, "prep": bool(s.state.get("prep"))}
        elif s.kind == "custom":
            from swe_tutor.engine import custom

            summary["custom"] = custom.recap(db, graph, s)
            from swe_tutor.engine import lesson_build

            if (built := lesson_build.finished(db, s)) is not None:
                summary["custom"]["built"] = built
    s.summary = summary
    db.flush()
    if not caps()["vault"]:
        return s  # the phone's deployment: the Mac writes these notes when it next runs (catch-up sync)
    try:
        from swe_tutor.vault import notes

        vault = notes.get_vault()
        vault.ensure()
        edges = mastery.topic_edges(db)
        touched = set(summary["topics"]) | set(summary.get("known", []))
        for tid in touched:
            notes.write_topic_note(db, graph, tid, vault)
        for track_id in {graph.topics[t].track_id for t in touched}:
            notes.write_track_note(db, graph, track_id, edges, vault)
        notes.write_concept_notes(db, graph, touched, vault)
        notes.write_mistakes_note(db, graph, vault)
        notes.write_curriculum_canvas(db, graph, vault)
        notes.write_dashboard(db, graph, edges, vault)
        notes.write_session_log(db, graph, s, vault)
        if s.kind == "interview":
            from swe_tutor.engine import interview

            if (app := interview.application_of(db, s)) is not None:
                notes.write_interview_note(db, graph, app, vault)
        if s.kind == "codebase":
            from swe_tutor.engine import codebase

            if (repo := codebase.by_slug(db, s.state.get("repo", ""))) is not None:
                notes.write_codebase_note(db, graph, repo, vault)
        from swe_tutor.db.settings_store import get_setting

        if get_setting(db, "vault_git_autocommit"):
            vault.commit(f"tutor: {s.kind} session {s.started_at.astimezone():%Y-%m-%d %H:%M}")
    except OSError:
        pass  # the vault is a projection; never fail a session because of it
    return s


def _write_lesson_to_vault(db: Session, graph: Graph, lesson) -> None:
    """Save the lesson as its own note and link it from the topic note."""
    if not caps()["vault"]:
        return
    try:
        from swe_tutor.vault import notes

        vault = notes.get_vault()
        notes.write_lesson_note(db, graph, lesson, vault)
        notes.write_topic_note(db, graph, lesson.topic_id, vault)
    except OSError:
        pass


def _update_notes(db: Session, graph: Graph, topic_id: str) -> None:
    if not caps()["vault"]:
        return
    try:
        from swe_tutor.vault import notes

        notes.refresh_after_answer(db, graph, topic_id)
    except OSError:
        pass
