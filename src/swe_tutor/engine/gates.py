"""What each level needs besides right answers, before it counts as learned (mastery.Gate).

Right answers alone can mislead: a lesson's own checks come seconds after the worked example, and
three questions can all be on the same idea. On this app's record up to December 2026, a level's first
written review was right more often with a right written answer behind it (68% of the time, against 51%),
and on ideas already got right at that level (63%, against 43% on the two key concepts in five that had
never been asked about). So a level is learned only with:

- a right practice answer: any right answer outside a lesson's checks and try-first (alone it made no
  difference on that record, 55% against 58%; it costs next to nothing);
- a right answer you produce, where the level offers one (mastery.PRODUCED_KINDS);
- from L3 up, a right answer that applies the idea, where the level offers one (mastery.APPLIED_KINDS);
- up to L4, every key concept of the topic right at least once, in checks, practice, re-tests or reviews;
- at L4 and L5, right answers on two different days: they're meant to show depth, and one good sitting
  isn't that. One right on a single day waits for a right answer on a later day (award.rules).

At L5 a question is a whole design or argument, which uses most of the key concepts at once, so it isn't
asked for each: two right ones learn it, to different questions and with no miss between them.

A right answer at a deeper level shows all of this for the levels below. Levels found in a diagnostic
or a test-out are placed, not learned here, so they don't wait for it; nor do interview drills and codebase
topics, which follow their own rules. Levels learned before these rules stay learned. Whether levels
learned by them last is on the Progress page (stats.lasting), with the aim that says they can stay.
"""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session, undefer

from swe_tutor.curriculum.loader import REPO_TRACK_PREFIX, is_drill_track
from swe_tutor.db.models import Attempt, Item, Mastery, Topic
from swe_tutor.engine import mastery
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import generate, quality
from swe_tutor.llm.generate import kinds_for

# When these came in: the answer you produce first, then the rest, then the two days. A replay (award.rules)
# holds each answer to the ones there were that day.
WRITTEN_SINCE = datetime(2026, 12, 1, tzinfo=UTC)
SINCE = datetime(2026, 12, 18, tzinfo=UTC)
TWO_DAYS_SINCE = datetime(2026, 12, 22, tzinfo=UTC)
# Contexts that say nothing about a level (asked before the lesson, or beside it).
NO_EVIDENCE = ("pretest", "lesson_help")


def concepts(topic: Topic, level: int) -> tuple[str, ...]:
    """The key concepts a level of this topic asks for, one by one."""
    return tuple(topic.key_concepts or ()) if level < mastery.MAX_LEVEL else ()


def _own_rules(graph: Graph, topic_id: str) -> bool:
    """Whether a topic follows rules of its own: an interview drill's or a codebase's."""
    topic = graph.topics.get(topic_id)
    return topic is None or is_drill_track(topic.track_id) or topic.track_id.startswith(REPO_TRACK_PREFIX)


def gate(graph: Graph, topic_id: str, level: int) -> mastery.Gate:
    if _own_rules(graph, topic_id):
        return mastery.NO_GATE
    topic = graph.topics[topic_id]
    applied = level >= mastery.APPLIED_FROM and any(
        k in mastery.APPLIED_KINDS for k in kinds_for(topic.track_id, level, lab=topic.lab))
    return mastery.Gate(practice=True, written=bool(generate.written_kinds(graph, topic_id, level)), applied=applied,
                        concepts=concepts(topic, level))


def right_answers(db: Session, graph: Graph, topic_id: str, level: int,
                  at: datetime | None = None) -> dict[int, list[tuple[int | None, datetime]]]:
    """For each level from LATER_DAY_FROM up to this one, its right answers outside a lesson, there or deeper
    (up to `at`, in a replay), as (question, when): `two_days` says whether they're enough. At L5, only
    whole pieces of work since the last miss. Empty for a level below that, or a topic with rules of its own."""
    if level < mastery.LATER_DAY_FROM or _own_rules(graph, topic_id):
        return {}
    rows = db.execute(
        select(Item.level, Item.id, Item.kind, Attempt.created_at, Attempt.score, Attempt.assisted, Attempt.hints_used)
        .join(Attempt, Attempt.item_id == Item.id)
        .where(Item.topic_id == topic_id, Item.level >= mastery.LATER_DAY_FROM, Attempt.discounted.is_(False),
               Attempt.context.not_in(NO_EVIDENCE + mastery.LESSON_CONTEXTS),
               *([Attempt.created_at <= at] if at is not None else []))
        .order_by(Attempt.created_at, Attempt.id)).all()
    right: dict[int, list] = {lv: [] for lv in range(mastery.LATER_DAY_FROM, level + 1)}
    for asked_at, question, kind, when, score, assisted, hints in rows:
        for lv, found in right.items():
            deepest = lv == mastery.MAX_LEVEL
            if asked_at < lv:
                continue
            if score >= mastery.CORRECT_SCORE and not assisted and hints < mastery.HINTS_TOO_MANY:
                if not deepest or kind in mastery.WHOLE_KINDS:
                    found.append((question, when))
            elif deepest and (assisted or score < mastery.PARTLY_SCORE):
                found.clear()  # a miss: the count starts again
    return right


def counts(ev: mastery.Evidence, level: int, question: int | None) -> bool:
    """Whether a right answer is one of those a level's days are counted in (as `right_answers` picks them),
    or work that isn't a question, up to L4."""
    return ev.whole if level == mastery.MAX_LEVEL else ev.practised or question is None


def two_days(right: list[tuple[int | None, datetime]], level: int, waiting_since: datetime | None = None) -> bool:
    """Whether right answers (`right_answers`) came on two different days, and at L5 on two questions too:
    the same design twice is one design.

    waiting_since: when the level went over the line. Work that isn't a question here (an explanation, a
    project) can take it there, so that day counts even with no right answer on it."""
    if waiting_since is not None and not any(mastery.same_day(waiting_since, when) for _, when in right):
        right = [*right, (None, waiting_since)]
    return any(mastery.later_day(a, b) and (level < mastery.MAX_LEVEL or q != r) for q, a in right for r, b in right)


def aimed(step: dict) -> bool:
    """Whether a step's question should be on a concept still to show: not one already chosen, one that
    tells ideas apart, a tracing drill or a phone review (only what's in its stock)."""
    return step["type"] in ("practice", "review") and not any(
        step.get(k) for k in ("item_id", "resource_id", "contrast", "drill", "phone"))


def to_show(db: Session, graph: Graph, steps: list[dict]) -> dict[tuple[str, int], list[str]]:
    """The key concepts still to show at each level these steps practise or review (levels with none left
    out), in one query: what their questions should be on. A review of a level learned before it needed
    them all fills its gaps."""
    wanted = {(st["topic_id"], st["level"]) for st in steps if aimed(st)}
    wants = {key: g for key in wanted if (g := gate(graph, *key)).concepts}
    if not wants:
        return {}
    rows = mastery.with_concepts(db, sorted({t for t, _ in wants}))
    return {key: left for key, g in wants.items() if (left := g.concepts_left(rows.get(key)))}


def concept_of(graph: Graph, item: Item) -> str:
    """The key concept a question tests, in its topic's own words ('' if it names none)."""
    topic = graph.topics.get(item.topic_id)
    return quality.match((item.data or {}).get("key_concept") or "", topic.key_concepts or []) if topic else ""


def _evidence(score, confidence, hints, assisted, dont_know, context, kind, concept) -> mastery.Evidence:
    return mastery.attempt_evidence(score, confidence=confidence, hints_used=hints, assisted=assisted,
                                    dont_know=dont_know, context=context, kind=kind, concept=concept)


def _shown(db: Session, *where) -> list[tuple[str, int, mastery.Evidence]]:
    """What past right answers show: (topic, level, evidence), reading only the columns it takes."""
    rows = db.execute(
        select(Item.topic_id, Item.level, Topic.key_concepts, Item.data["key_concept"].as_string(), Attempt.score,
               Attempt.confidence, Attempt.hints_used, Attempt.assisted, Attempt.dont_know, Attempt.context, Item.kind)
        .join(Item, Item.id == Attempt.item_id).join(Topic, Topic.id == Item.topic_id)
        .where(Attempt.score >= mastery.CORRECT_SCORE, Attempt.discounted.is_(False),
               Attempt.context.not_in(NO_EVIDENCE), *where)
        .order_by(Attempt.id))
    return [(t, lv, _evidence(*rest, quality.match(named or "", known or []))) for t, lv, known, named, *rest in rows]


def credit_tagged(db: Session, item_ids: list[int]) -> None:
    """Answered questions whose key concept has just been worked out: the right answers count for it."""
    for topic_id, level, ev in _shown(db, Item.id.in_(item_ids)):
        mastery.show(db, topic_id, level, ev)


def backfill(db: Session) -> int:
    """Once: what your history already shows at each level (practised, applied, concepts). No level
    is learned or lost by it. Returns how many levels had something to show."""
    from swe_tutor.db.settings_store import get_setting, set_setting

    if get_setting(db, "gates_backfilled"):
        return 0
    have = {(m.topic_id, m.level): m for m in db.scalars(select(Mastery).options(undefer(Mastery.covered)))}
    touched = set()
    for topic_id, level, ev in _shown(db):
        if (topic_id, level) in have:
            mastery.show(db, topic_id, level, ev)
            touched.add((topic_id, level))
    set_setting(db, "gates_backfilled", True)
    db.flush()
    return len(touched)
