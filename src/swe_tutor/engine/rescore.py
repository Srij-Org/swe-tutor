"""Re-score past answers when the rules for judging them change, never against you.

Run once per RESCORE_VERSION on start-up, after a backup of the database:

1 (Oct 2026). Mastery rules got fairer (evidence cap, partly right as progress, one slip
  forgiven): every answer is replayed under them, inside a savepoint that is rolled back, and
  each level the replay learned but your record doesn't is marked learned.
2 (Oct 2026). Maths is quizzed by doing, not prose (generate.kinds_for). Past written maths
  answers are discounted (kept, but no longer evidence anywhere) and their questions retired,
  so they're never asked again; re-tests pointing at them are dropped. Rubric points written
  as optional no longer count against any past answer. Then the replay runs again, without the
  discounted answers: maths levels take the replayed belief wherever it's higher, and any level
  the replay learned is marked learned. Nothing is ever taken away: the replay can't see what
  the diagnostic inferred, so it's only trusted where it gives more.
3 (Oct 2026). A numeric question can contradict itself: its worked solution reaches one value
  and its stored answer says another (3 * 8 * 5 = 120, stored as 240), so a right answer was
  marked wrong. Where the explanation states the worked value too, the stored answer is
  corrected and past answers re-marked, and what the wrong mark set off is undone: the failed
  review is re-rated and its memory unit replayed, and the re-asks it queued are dropped.
  Otherwise the question is retired. "What does it print?" answers that gave the exact output
  and then an explanation are marked right (only the output is marked; grade.output_then_prose).
  Written maths answers given since version 2 (a re-test queued before it, then served) are
  discounted like the rest. Then the replay runs again.
"""

import logging
import sqlite3
from datetime import datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from swe_tutor.db.models import Attempt, Item, Mastery, ReviewLog, ReviewUnit, StudySession
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine.graph import Graph, load_graph

log = logging.getLogger(__name__)

RESCORE_VERSION = 3
# Question kinds that are a poor measure on a track: answers to them are discounted and the
# questions retired. Prose explanations in maths measure writing more than maths.
RETIRED_KINDS = {"maths": ("short",)}


def discount_retired_kinds(db: Session, graph: Graph) -> tuple[int, int]:
    """Discount past answers to retired kinds of question and retire the questions.
    Returns (answers discounted, questions retired)."""
    discounted = retired = 0
    for item in db.scalars(select(Item).where(Item.kind.in_({k for ks in RETIRED_KINDS.values() for k in ks}))):
        topic = graph.topics.get(item.topic_id)
        if topic is None or item.kind not in RETIRED_KINDS.get(topic.track_id, ()):
            continue
        if not item.retired:
            item.retired = True
            retired += 1
        for a in db.scalars(select(Attempt).where(Attempt.item_id == item.id, Attempt.discounted.is_(False))):
            a.discounted = True
            discounted += 1
    db.flush()
    return discounted, retired


def drop_discounted_follow_ups(db: Session) -> None:
    """Re-tests planned for the next session that point at a discounted answer."""
    entries = get_setting(db, "follow_ups") or []
    if not entries:
        return
    gone = set(db.scalars(select(Attempt.id).where(Attempt.discounted.is_(True))))
    set_setting(db, "follow_ups", [e for e in entries if e.get("attempt_id") not in gone])


def ignore_optional_points(db: Session) -> int:
    """Past written answers re-scored without the rubric points written as optional, from the
    per-point judgements saved with them (no Claude calls). Only ever raises a score."""
    from swe_tutor.llm.grade import MISCONCEPTION_CAP, POINT_CREDIT, _verdict, is_optional

    changed = 0
    for a in db.scalars(select(Attempt).where(Attempt.discounted.is_(False))):
        points = (a.feedback or {}).get("points") or []
        required = [p for p in points if not is_optional(p.get("point", ""))]
        if not required or len(required) == len(points):
            continue
        score = sum(POINT_CREDIT.get(p.get("met"), 0.0) for p in required) / len(required)
        if a.feedback.get("misconceptions"):
            score = min(score, MISCONCEPTION_CAP)
        if score > a.score:
            a.score = round(score, 3)
            a.feedback = {**a.feedback, "verdict": _verdict(a.score)}
            flag_modified(a, "feedback")
            changed += 1
    db.flush()
    return changed


def fix_contradicting_answers(db: Session) -> list[Attempt]:
    """Numeric questions whose stored answer disagrees with their own worked solution. Two
    sources (the worked solution and the explanation) against one field: the field is corrected
    and past answers re-marked; without the explanation's agreement the question is retired.
    Returns the answers now marked right."""
    from swe_tutor.runner import numeric

    fixed = []
    for item in db.scalars(select(Item).where(Item.kind == "numeric")):
        d = item.data
        worked = numeric.worked_answer_disagrees(d.get("expected_output", ""), d.get("reference_answer", ""))
        if worked is None:
            continue
        if not numeric.mentions(d.get("explanation", ""), worked):
            item.retired = True
            continue
        item.data = {**d, "expected_output": worked, "corrected_from": d.get("expected_output", "")}
        tolerance = d.get("tolerance") or numeric.DEFAULT_TOLERANCE
        for a in db.scalars(select(Attempt).where(Attempt.item_id == item.id)):
            if a.dont_know or a.score >= 1.0 or not numeric.equivalent((a.response or {}).get("text", ""), worked, tolerance):
                continue
            a.score = 1.0
            a.feedback = {**(a.feedback or {}), "verdict": "correct", "expected_output": worked}
            flag_modified(a, "feedback")
            fixed.append(a)
    db.flush()
    return fixed


def credit_explained_outputs(db: Session) -> list[Attempt]:
    """"What does it print?" answers with the exact output, then an explanation: right."""
    from swe_tutor.llm.grade import output_then_prose

    fixed = []
    for a in db.scalars(select(Attempt).join(Item).where(Item.kind == "predict_output", Attempt.score < 1.0)):
        if output_then_prose((a.response or {}).get("output", ""), a.item.data.get("expected_output", "")):
            a.score = 1.0
            a.feedback = {**(a.feedback or {}), "verdict": "correct"}
            flag_modified(a, "feedback")
            fixed.append(a)
    db.flush()
    return fixed


def undo_miss_effects(db: Session, attempts: list[Attempt]) -> None:
    """What marking these answers wrong set off: the review they failed (re-rated, and its memory
    unit replayed from its log), the re-ask later in the same session and the re-tests planned."""
    from swe_tutor.engine.session import _slow

    ids = {a.id for a in attempts}
    for a in attempts:
        topic_id, level = a.item.topic_id, a.item.level
        if a.context in ("review", "recall", "remediation"):
            at = scheduler._as_utc(a.created_at)

            def apart(r: ReviewLog, at: datetime = at) -> float:
                return abs((scheduler._as_utc(r.reviewed_at) - at).total_seconds())

            logs = db.scalars(select(ReviewLog).where(ReviewLog.topic_id == topic_id, ReviewLog.level == level,
                                                      ReviewLog.implicit.is_(False)))
            entry = min(logs, key=apart, default=None)
            unit = db.get(ReviewUnit, (topic_id, level))
            if entry is not None and unit is not None and apart(entry) < 10:
                if entry.rating == int(scheduler.Rating.Again):
                    unit.lapses = max(0, unit.lapses - 1)  # that miss wasn't one
                entry.rating = int(scheduler.rating_for(a.score, confidence=a.confidence, hints_used=a.hints_used,
                                                        assisted=a.assisted, slow=_slow(a.item, a.duration_ms)))
                scheduler.replay(db, unit)
        s = db.get(StudySession, a.session_id) if a.session_id else None
        if s is not None and s.ended_at is None:
            state = dict(s.state)
            queue = [st for st in state.get("queue", []) if st.get("of") != a.id]
            key = f"{topic_id}:{level}"
            if key in state.get("requeued", []):
                again = next((i for i, st in enumerate(queue) if st.get("type") == "review"
                              and (st.get("topic_id"), st.get("level")) == (topic_id, level)), None)
                if again is not None:
                    queue.pop(again)
                state["requeued"] = [k for k in state["requeued"] if k != key]
            state["queue"] = queue
            s.state = state
            flag_modified(s, "state")
    follow_ups = get_setting(db, "follow_ups") or []
    if any(e.get("attempt_id") in ids for e in follow_ups):
        set_setting(db, "follow_ups", [e for e in follow_ups if e.get("attempt_id") not in ids])
    db.flush()


def credit_from_history(db: Session, raise_tracks: frozenset[str] = frozenset()) -> list[tuple[str, int]]:
    """Mark learned the levels your (counted) answers earn under the current rules, and on
    `raise_tracks` take the replayed belief wherever it's higher. Returns the levels now learned."""
    from swe_tutor.engine.session import _slow

    graph = load_graph(db)
    savepoint = db.begin_nested()
    for m in db.scalars(select(Mastery).where(Mastery.direct_attempts > 0)):
        m.alpha, m.beta, m.streak, m.direct_attempts, m.lapsed = 1.0, 1.0, 0, 0, False
    db.flush()
    for a in db.scalars(select(Attempt).join(Item).where(Attempt.context != "pretest", Attempt.discounted.is_(False))
                        .order_by(Attempt.created_at)):
        ev = mastery.attempt_evidence(a.score, confidence=a.confidence, hints_used=a.hints_used, assisted=a.assisted,
                                      dont_know=a.dont_know, slow=_slow(a.item, a.duration_ms), context=a.context)
        mastery.record_direct(db, a.item.topic_id, a.item.level, ev)
    replayed = {(m.topic_id, m.level): (m.alpha, m.beta, m.streak, mastery.is_mastered(m), mastery.mean(m))
                for m in db.scalars(select(Mastery))}
    savepoint.rollback()

    credited = []
    for (topic_id, level), (alpha, beta, streak, learned, mean) in sorted(replayed.items()):
        row = mastery.get_or_create(db, topic_id, level)
        was = mastery.is_mastered(row)
        topic = graph.topics.get(topic_id)
        lift = topic is not None and topic.track_id in raise_tracks and mean > mastery.mean(row)
        if was or not (learned or lift):
            continue
        row.alpha, row.beta, row.streak, row.lapsed = alpha, beta, streak, False
        if mastery.is_mastered(row):
            scheduler.ensure_unit(db, topic_id, level)
            mastery.record_event(db, topic_id, level, "learned")
            credited.append((topic_id, level))
    db.flush()
    return credited


def _backup(db_path: Path) -> Path:
    target = db_path.with_name(f"{db_path.name}.before-rescore-{RESCORE_VERSION}-{datetime.now():%Y%m%d-%H%M%S}")
    with sqlite3.connect(db_path) as src, sqlite3.connect(target) as dst:
        src.backup(dst)
    return target


def run_once(db: Session, db_path: Path | None) -> list[tuple[str, int]]:
    """Bring past answers up to the current rules, once per RESCORE_VERSION (after a backup)."""
    done = get_setting(db, "rescore_version") or 0
    if done >= RESCORE_VERSION:
        return []
    if db_path is not None and db_path.exists():
        log.info("backed up the database to %s before re-scoring", _backup(db_path))
    raise_tracks: frozenset[str] = frozenset()
    if done < 2:
        discounted, retired = discount_retired_kinds(db, load_graph(db))
        drop_discounted_follow_ups(db)
        rescored = ignore_optional_points(db)
        log.info("discounted %d answers, retired %d questions, re-scored %d answers without optional points",
                 discounted, retired, rescored)
        raise_tracks = frozenset(RETIRED_KINDS)
    if done < 3:
        discount_retired_kinds(db, load_graph(db))  # written maths answers given since version 2
        drop_discounted_follow_ups(db)
        fixed = fix_contradicting_answers(db) + credit_explained_outputs(db)
        undo_miss_effects(db, fixed)
        log.info("re-marked %d answers marked wrong by a faulty answer key or an added explanation", len(fixed))
        raise_tracks = frozenset(RETIRED_KINDS)
    credited = credit_from_history(db, raise_tracks)
    set_setting(db, "rescore_version", RESCORE_VERSION)
    return credited
