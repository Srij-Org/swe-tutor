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
4 (Oct 2026). The replay sees everything now: answers with the credit they pass to
  prerequisites, what each diagnostic inferred, test-outs, "New to me", explanations, LeetCode
  and project reviews (replay_all). So it's trusted both ways: every level takes the belief your
  whole record earns under today's rules, learned or not. Where an earlier version discounted an
  answer, what that answer did is undone too (a written maths answer that lost a level). Levels
  with nothing to replay are left alone.
"""

import logging
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from swe_tutor.db.models import (
    Attempt,
    Catchup,
    Explanation,
    Item,
    LeetCodeProblem,
    Mastery,
    Milestone,
    ReviewLog,
    ReviewUnit,
    StudySession,
)
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine.graph import Graph, load_graph

log = logging.getLogger(__name__)

RESCORE_VERSION = 4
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


def _replay_events(db: Session) -> list[tuple[datetime, int, str, Any]]:
    """Everything that moved a belief, oldest first: (when, order within that moment, what, data)."""
    events: list[tuple[datetime, int, str, Any]] = []
    for a in db.scalars(select(Attempt).join(Item).where(Attempt.context != "pretest", Attempt.discounted.is_(False))):
        events.append((scheduler._as_utc(a.created_at), 1, "answer", a))
    for e in db.scalars(select(Explanation)):
        events.append((scheduler._as_utc(e.created_at), 1, "explanation", e))
    for p in db.scalars(select(LeetCodeProblem).where(LeetCodeProblem.status == "solved",
                                                      LeetCodeProblem.topic_id.is_not(None))):
        if p.solved_at is not None:
            events.append((scheduler._as_utc(p.solved_at), 1, "leetcode", p))
    for c in db.scalars(select(Catchup)):  # "New to me": what it taught was unfamiliar
        for topic_id in {con["topic_id"] for con in c.concepts if con.get("unknown") and con.get("topic_id")}:
            events.append((scheduler._as_utc(c.created_at), 0, "unfamiliar", topic_id))
    for s in db.scalars(select(StudySession).where(StudySession.kind == "diagnostic")):
        d = (s.state or {}).get("diagnostic") or {}
        times = [scheduler._as_utc(t) for t in db.scalars(select(Attempt.created_at).where(
            Attempt.session_id == s.id, Attempt.context == "diagnostic"))]
        if d.get("known") and times:
            events.append((max(times), 2, "inferred", (d["known"], d.get("probe_level", 1))))
    events.sort(key=lambda e: (e[0], e[1]))
    # Project reviews carry no time of their own: they come last.
    for m in db.scalars(select(Milestone)):
        for ev in (m.review or {}).get("topic_evidence", []):
            events.append((datetime.max, 3, "milestone", ev))
    return events


def replay_all(db: Session, graph: Graph) -> dict[tuple[str, int], dict[str, Any]]:
    """The belief at every level your whole record earns under today's rules, replayed in a
    savepoint that is rolled back (nothing is changed). The same updates as when it happened:
    session.apply_learning for answers, diagnostic and test-out inferences, "New to me"."""
    from swe_tutor.engine.session import TESTOUT_QUESTIONS, _slow

    events = _replay_events(db)
    savepoint = db.begin_nested()
    for m in db.scalars(select(Mastery)):
        db.delete(m)
    db.flush()
    testouts: dict[tuple, list[Attempt]] = {}
    for _, _, kind, x in events:
        if kind == "answer":
            topic_id, level = x.item.topic_id, x.item.level
            ev = mastery.attempt_evidence(x.score, confidence=x.confidence, hints_used=x.hints_used,
                                          assisted=x.assisted, dont_know=x.dont_know, slow=_slow(x.item, x.duration_ms),
                                          context=x.context)
            mastery.record_direct(db, topic_id, level, ev)
            for edge in graph.prereqs.get(topic_id, []):
                mastery.credit_prerequisite(db, edge.prereq_id, edge.required_level, ev, edge.weight)
            if x.context == "testout":  # all of a test-out right: the levels up to it are known
                answered = testouts.setdefault((x.session_id, topic_id), [])
                answered.append(x)
                if len(answered) == TESTOUT_QUESTIONS and all(a.score >= mastery.CORRECT_SCORE for a in answered):
                    for lvl in range(1, level + 1):
                        mastery.infer_known(db, topic_id, lvl)
        elif kind == "explanation":
            mastery.record_direct(db, x.topic_id, x.level, mastery.Evidence(x.score, 1.0))
        elif kind == "leetcode":
            mastery.record_direct(db, x.topic_id, 3, mastery.attempt_evidence(x.review.get("score", 0.0)))
        elif kind == "unfamiliar":
            if x in graph.topics:
                mastery.mark_unfamiliar(db, x)
        elif kind == "inferred":
            known, level = x
            for topic_id in known:
                if topic_id in graph.topics:
                    mastery.infer_known(db, topic_id, level)
        elif kind == "milestone" and x.get("topic_id") in graph.topics and 1 <= x.get("level", 0) <= 5:
            mastery.record_direct(db, x["topic_id"], x["level"],
                                  mastery.Evidence(max(0.0, min(1.0, x.get("score", 0.0))), 1.5))
    replayed = {(m.topic_id, m.level): {"alpha": m.alpha, "beta": m.beta, "streak": m.streak,
                                        "direct_attempts": m.direct_attempts, "lapsed": m.lapsed, "inferred": m.inferred}
                for m in db.scalars(select(Mastery))}
    savepoint.rollback()
    return replayed


def adopt_replay(db: Session, graph: Graph) -> tuple[list[tuple[str, int]], list[tuple[str, int]]]:
    """Every level takes its replayed belief (replay_all). Returns (levels now learned, levels no
    longer learned)."""
    learned, lost = [], []
    for (topic_id, level), values in sorted(replay_all(db, graph).items()):
        row = mastery.get_or_create(db, topic_id, level)
        was = mastery.is_mastered(row)
        for name, value in values.items():
            setattr(row, name, value)
        now = mastery.is_mastered(row)
        if now:
            scheduler.ensure_unit(db, topic_id, level)
        if now != was:
            mastery.record_event(db, topic_id, level, "learned" if now else "lost")
            (learned if now else lost).append((topic_id, level))
    db.flush()
    return learned, lost


def _backup(db_path: Path) -> Path:
    """A copy of the database before re-scoring: the SQLite file itself, or, when the data is
    in the shared Postgres, a SQLite snapshot of it in data/backups."""
    from swe_tutor.db.base import get_engine

    stamp = f"before-rescore-{RESCORE_VERSION}-{datetime.now():%Y%m%d-%H%M%S}"
    engine = get_engine()
    if engine.dialect.name != "sqlite":
        from swe_tutor.db.snapshot import backups_dir, export_sqlite

        return export_sqlite(engine, backups_dir() / f"{stamp}.db")
    target = db_path.with_name(f"{db_path.name}.{stamp}")
    with sqlite3.connect(db_path) as src, sqlite3.connect(target) as dst:
        src.backup(dst)
    return target


def run_once(db: Session, db_path: Path | None) -> list[tuple[str, int]]:
    """Bring past answers up to the current rules, once per RESCORE_VERSION (after a backup)."""
    done = get_setting(db, "rescore_version") or 0
    if done >= RESCORE_VERSION:
        return []
    if db_path is not None and (db_path.exists() or db.get_bind().dialect.name != "sqlite"):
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
    if done < 4:
        credited, lost = adopt_replay(db, load_graph(db))
        log.info("replayed your whole record: %d levels now learned, %d no longer: %s", len(credited), len(lost), lost)
    else:
        credited = credit_from_history(db, raise_tracks)
    set_setting(db, "rescore_version", RESCORE_VERSION)
    return credited
