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
5 (Oct 2026). The coding block's answers weigh half and a miss there can't unlearn a level
  (mastery.attempt_evidence): levels its misses took away come back. The whole record is
  replayed again, as in version 4.
6 (Dec 2026). A rubric point can be "mostly" met (the idea there, only a detail missing; worth 0.85
  and still met). Past points judged "partly" can't be told apart from a real gap without judging
  them again, so a Claude Code session re-judges them and writes data/rejudged-points.json (the
  points it found mostly met). Those points become "mostly", their answers are re-marked (only ever
  up) and what marking them partly right set off is undone (the review re-rated). Then the levels
  those answers are filed under, and the levels below, take the replayed belief only where it's
  higher: rules added since version 5 aren't all in the replay, so it's trusted only to give more.
7 (Dec 2026). Answers re-judged after version 6 ran (added to the same file) are applied the same
  way. Applying the file is safe to repeat: a point already "mostly" and a score already raised are
  left as they are, so only the new entries change anything.
8 (Dec 2026). Recurring misconceptions are counted fairly (misconceptions.recount): two goes at one
  question are one sighting, and right re-tests since an idea was last seen count towards fixing it.
9 (Dec 2026). A "What does it print?" question's stored output came from running its code as a script,
  even when it asked about something else (what importing the file prints), so a right answer was
  marked wrong. Questions whose stored output and model answer are versions of each other with lines
  missing are retired; past answers giving the model answer are marked right, and what the wrong
  mark set off is undone, as in version 6. New ones like it are dropped (generate.validate_item).
10 (Dec 2026). "What does it print?" answers are compared value by value (runner/outputs.py): a
  difference in layout only is right, 1 for 1.0 or a missing comma partly right, where either could
  score nothing. Past answers are marked again from what was typed (only ever up); what the miss set
  off is undone for those no longer a miss, and levels take the replayed belief where it's higher.
11 (Dec 2026). Right answers that help before answering had turned into misses count as right again: each
  hint cut the score by 20%, and asking what a word meant was a hint. Their hints are counted as now.
12 (Dec 2026). A written answer just short of right is marked twice now and averaged (grade.second_mark).
  Past ones were marked again by the same marker (scripts/grading_audit.py --second-marks), into
  data/second-marks.json. Each takes the average where it's higher, and a review rated on a mark now right is
  rated again. Levels take the replayed belief, but only where these marks are what raises it.
"""

import logging
import re
import sqlite3
from datetime import UTC, datetime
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
    LeetCodeSubmission,
    Mastery,
    Milestone,
    ProgressEvent,
    ReviewLog,
    ReviewUnit,
    StudySession,
)
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import award, gates, mastery, scheduler
from swe_tutor.engine.graph import Graph, load_graph

log = logging.getLogger(__name__)

RESCORE_VERSION = 12
REJUDGED_FILE = "rejudged-points.json"
SECOND_MARKS_FILE = "second-marks.json"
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


def fix_contradicting_outputs(db: Session) -> list[Attempt]:
    """"What does it print?" questions whose stored output and model answer differ only by missing
    lines (a model answer in prose isn't a contradiction): the question is retired, and past answers
    giving the model answer are marked right. Returns those answers."""
    from swe_tutor.llm.grade import _lcs, _normalise_output, output_then_prose

    fixed = []
    for item in db.scalars(select(Item).where(Item.kind == "predict_output")):
        stored = _normalise_output(item.data.get("expected_output") or "")
        model = _normalise_output(re.sub(r"```\w*", "", item.data.get("reference_answer") or ""))
        if not stored or not model or stored.split() == model.split() or output_then_prose(model, stored):
            continue
        a_lines, b_lines = stored.splitlines(), model.splitlines()
        if _lcs(a_lines, b_lines) < min(len(a_lines), len(b_lines)):
            continue
        item.retired = True
        for a in db.scalars(select(Attempt).where(Attempt.item_id == item.id, Attempt.discounted.is_(False))):
            if a.dont_know or a.score >= 1.0 or _normalise_output((a.response or {}).get("output", "")) != model:
                continue
            a.score = 1.0
            a.feedback = {**(a.feedback or {}), "verdict": "correct", "expected_output": model}
            flag_modified(a, "feedback")
            fixed.append(a)
    db.flush()
    return fixed


def remark_outputs(db: Session) -> list[Attempt]:
    """Past "What does it print?" answers marked again under today's rules (grade.mark_output), only
    ever up. Returns the answers raised."""
    from swe_tutor.llm.grade import _verdict, mark_output

    raised = []
    for a in db.scalars(select(Attempt).join(Item).where(Item.kind == "predict_output", Attempt.score < 1.0,
                                                         Attempt.dont_know.is_(False), Attempt.discounted.is_(False))):
        given = (a.response or {}).get("output") or ""
        if not given.strip():
            continue
        match = mark_output(given, a.item.data.get("expected_output") or "")
        if match.score <= a.score:
            continue
        a.score = match.score
        a.feedback = {**(a.feedback or {}), "verdict": _verdict(match.score),
                      **({"output_note": match.note} if match.note else {})}
        flag_modified(a, "feedback")
        raised.append(a)
    db.flush()
    return raised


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
                own = entry in scheduler.own_log(db, unit)  # not from before the level was lost and learned again
                if own and entry.rating == int(scheduler.Rating.Again):
                    unit.lapses = max(0, unit.lapses - 1)  # that miss wasn't one
                entry.rating = int(scheduler.rating_for(a.score, confidence=a.confidence, hints_used=a.hints_used,
                                                        assisted=a.assisted, slow=_slow(a.item, a.duration_ms),
                                                        kind=a.item.kind))
                if own:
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


def apply_rejudged_points(db: Session, path: Path) -> list[Attempt]:
    """Points re-judged as mostly met ({"attempts": [{"id", "points": [index, ...], "why"}]}): only a
    point stored as "partly" changes, and an answer's score only rises. Returns the answers raised."""
    import json

    from swe_tutor.llm.grade import MISCONCEPTION_CAP, POINT_CREDIT, _verdict, is_optional

    if not path.exists():
        return []
    raised = []
    for entry in json.loads(path.read_text(encoding="utf-8")).get("attempts", []):
        a = db.get(Attempt, entry.get("id"))
        if a is None or a.discounted or not (a.feedback or {}).get("points"):
            continue
        points = [dict(p) for p in a.feedback["points"]]
        for i in entry.get("points", []):
            if 0 <= i < len(points) and points[i].get("met") == "partly":
                points[i]["met"] = "mostly"
        required = [p for p in points if p.get("asked", True) and not is_optional(p.get("point", ""))]
        if not required:
            continue
        score = sum(POINT_CREDIT.get(p.get("met"), 0.0) for p in required) / len(required)
        if a.feedback.get("misconceptions"):
            score = min(score, MISCONCEPTION_CAP)
        if round(score, 3) > a.score:
            a.score = round(score, 3)
            met = [p["point"] for p in points if p.get("met") in ("yes", "mostly")]
            a.feedback = {**a.feedback, "points": points, "verdict": _verdict(a.score), "rubric_hits": met,
                          "missing": [p["point"] for p in points if p["point"] not in met and p.get("asked", True)]}
            flag_modified(a, "feedback")
            raised.append(a)
    db.flush()
    return raised


def apply_second_marks(db: Session, path: Path) -> list[Attempt]:
    """Past near misses take the average of their two marks ({"attempts": [{"id", "first", "second",
    "feedback"}]}) where that's higher. One whose mark has changed since the second was made, by a dispute
    say, is left alone. Returns the answers raised."""
    import json

    from swe_tutor.llm.grade import Outcome, averaged

    if not path.exists():
        return []
    entries = {e["id"]: e for e in json.loads(path.read_text(encoding="utf-8")).get("attempts", [])}
    raised = []
    for a in db.scalars(select(Attempt).where(Attempt.id.in_(entries)).order_by(Attempt.id)):
        entry = entries[a.id]
        if a.disputed or a.discounted or a.score != entry["first"]:
            continue
        both = averaged(Outcome(a.score, "claude", a.feedback or {}), Outcome(entry["second"], "claude", entry["feedback"]))
        if both.score > a.score:
            a.score, a.feedback = both.score, {**(a.feedback or {}), **both.feedback}
            flag_modified(a, "feedback")
            raised.append(a)
    db.flush()
    return raised


def count_help_again(db: Session) -> list[Attempt]:
    """Right answers that help before answering used to turn into misses (each hint cut the score by 20%,
    and asking what a word meant was a hint): their hints counted as they are now, only ever down. Returns them."""
    from swe_tutor.db.models import ChatMessage
    from swe_tutor.llm import tutor

    lost = [a for a in db.scalars(select(Attempt).where(
                Attempt.hints_used > 0, Attempt.score >= mastery.CORRECT_SCORE, Attempt.assisted.is_(False),
                Attempt.dont_know.is_(False), Attempt.discounted.is_(False),
                Attempt.context.not_in(("interview", "diagnostic", *gates.NO_EVIDENCE))))
            if a.score * max(0.3, 1 - 0.2 * a.hints_used) < mastery.CORRECT_SCORE]
    counted = {}  # all asked before any row changes: a changed one would lock SQLite while Claude answers
    for a in lost:
        at = scheduler._as_utc(a.created_at)
        before = [scheduler._as_utc(t) for t in db.scalars(select(Attempt.created_at).where(
            Attempt.item_id == a.item_id, Attempt.id < a.id))]
        asked = [text for text, sent in db.execute(
            select(ChatMessage.content, ChatMessage.created_at).where(
                ChatMessage.thread == f"item:{a.item_id}", ChatMessage.role == "user").order_by(ChatMessage.id))
                 if max(before, default=datetime.min.replace(tzinfo=at.tzinfo)) < scheduler._as_utc(sent) < at]
        other = max(0, a.hints_used - len(asked))  # notes opened
        counted[a.id] = min(a.hints_used, tutor.help_asked(a.item, asked) + other)
    for a in lost:
        a.hints_used = counted[a.id]
    db.flush()
    return lost


def _believed(values: dict[str, Any]) -> float:
    return values["alpha"] / (values["alpha"] + values["beta"])


def raise_levels(db: Session, graph: Graph, attempts: list[Attempt],
                 before: dict[tuple[str, int], dict[str, Any]] | None = None) -> list[tuple[str, int]]:
    """The levels these answers are filed under (and those below) take the replayed belief where
    it's higher, never lower. One still missing something isn't learned by it, and one waiting for a
    right answer on a later day still waits (award.settle). before: the replay from before these answers
    changed. What it already gave (a higher belief, a wait over) came from something else, so it's left
    out. Returns the levels now learned."""
    touched = sorted({(a.item.topic_id, lv) for a in attempts for lv in range(1, a.item.level + 1)})
    if not touched:
        return []
    for a in attempts:
        mastery.show(db, a.item.topic_id, a.item.level, award.evidence_of(graph, a.item, a))
    replayed = replay_all(db, graph)
    learned = []
    for topic_id, level in touched:
        values = replayed.get((topic_id, level))
        row = mastery.get_or_create(db, topic_id, level)
        if values is None or _believed(values) <= mastery.mean(row):
            continue
        was, since = mastery.is_mastered(row), values["provisional_since"]
        if earlier := (before or {}).get((topic_id, level)):
            if _believed(values) <= _believed(earlier):
                continue
            if earlier["provisional_since"] is None:
                since = since or row.provisional_since
        row.alpha, row.beta = values["alpha"], values["beta"]
        row.streak = max(row.streak or 0, values["streak"])
        award.settle(db, row, was, gates.gate(graph, topic_id, level), since)
        if mastery.is_mastered(row) and not was:
            learned.append((topic_id, level))
    db.flush()
    return learned


def _steps(db: Session) -> tuple[dict[int, str], dict[int, dict[str, Any]]]:
    """What an answer's own row doesn't say about how it was asked: each session's kind, and the step behind
    each interview answer and build (its rung on the ladder, a build's topics)."""
    kinds = {s_id: kind for s_id, kind in db.execute(select(StudySession.id, StudySession.kind))}
    asked_in = select(Attempt.session_id).where(Attempt.context.in_(("interview", "build")))
    states = db.scalars(select(StudySession.state).where(StudySession.id.in_(asked_in)))
    return kinds, {h["attempt_id"]: h for state in states for h in (state or {}).get("history", []) if h.get("attempt_id")}


def _replay_events(db: Session) -> list[tuple[datetime, int, str, Any]]:
    """Everything that moved a belief, oldest first: (when, order within that moment, what, data)."""
    events: list[tuple[datetime, int, str, Any]] = []
    # Not pretests (asked before learning) or help checks (lesson_help.CHECK_CONTEXT: no mastery evidence).
    for a in db.scalars(select(Attempt).join(Item).where(Attempt.context.not_in(("pretest", "lesson_help")),
                                                         Attempt.discounted.is_(False))):

        events.append((scheduler._as_utc(a.created_at), 1, "answer", a))
    for e in db.scalars(select(Explanation)):
        events.append((scheduler._as_utc(e.created_at), 1, "explanation", e))
    solutions = db.execute(select(LeetCodeProblem.topic_id, LeetCodeSubmission)
                           .join(LeetCodeSubmission, LeetCodeSubmission.slug == LeetCodeProblem.slug)
                           .where(LeetCodeProblem.topic_id.is_not(None))).all()
    for topic_id, sub in solutions:
        events.append((scheduler._as_utc(sub.submitted_at), 1, "leetcode", (topic_id, sub.review, sub.used_help)))
    kept = {sub.slug for _, sub in solutions}
    for p in db.scalars(select(LeetCodeProblem).where(LeetCodeProblem.status == "solved",
                                                      LeetCodeProblem.topic_id.is_not(None))):
        if p.solved_at is not None and p.slug not in kept:  # solved before each submission was kept
            events.append((scheduler._as_utc(p.solved_at), 1, "leetcode", (p.topic_id, p.review, False)))
    for c in db.scalars(select(Catchup)):  # "New to me": what it taught was unfamiliar
        for topic_id in {con["topic_id"] for con in c.concepts if con.get("unknown") and con.get("topic_id")}:
            events.append((scheduler._as_utc(c.created_at), 0, "unfamiliar", topic_id))
    for e in db.scalars(select(ProgressEvent).where(ProgressEvent.kind == "forgotten")):  # a guess given up
        events.append((scheduler._as_utc(e.at), 0, "forgotten", (e.topic_id, e.level)))
    for s in db.scalars(select(StudySession).where(StudySession.kind == "diagnostic")):
        d = (s.state or {}).get("diagnostic") or {}
        times = [scheduler._as_utc(t) for t in db.scalars(select(Attempt.created_at).where(
            Attempt.session_id == s.id, Attempt.context == "diagnostic"))]
        if d.get("known") and times:
            events.append((max(times), 2, "inferred", (d["known"], d.get("probe_level", 1))))
    for m in db.scalars(select(Milestone)):  # its last review: the ones before it weren't kept
        review = m.review or {}
        # Older reviews carry no time of their own: they come last.
        at = datetime.fromisoformat(review["reviewed_at"]) if review.get("reviewed_at") else datetime.now(UTC)
        events += [(at, 3, "milestone", ev) for ev in review.get("topic_evidence", [])]
    events.sort(key=lambda e: (e[0], e[1]))
    return events


def _shared(db: Session) -> bool:
    return db.get_bind().dialect.name != "sqlite"


def replay_all(db: Session, graph: Graph) -> dict[tuple[str, int], dict[str, Any]]:
    """The belief at every level your whole record earns. Everything goes the way it went when it happened
    (engine/award.py), each answer held to the rules there were that day; diagnostic and test-out inferences
    and "New to me" too. Nothing is changed. The shared database's is replayed on a copy in memory: it's
    thousands of small queries, each a trip across the network there (13 minutes in all, for 1,350 answers)."""
    if not _shared(db):
        return _replay(db, graph)
    from swe_tutor.db.copy import in_memory

    with in_memory(db) as copy:
        return _replay(copy, graph)


def _replay(db: Session, graph: Graph) -> dict[tuple[str, int], dict[str, Any]]:
    """replay_all, in a savepoint that is rolled back."""
    from swe_tutor.engine import interview, leetcode
    from swe_tutor.engine.session import TESTOUT_QUESTIONS, credit_build

    events, (kinds, steps) = _replay_events(db), _steps(db)
    savepoint = db.begin_nested()
    for m in db.scalars(select(Mastery)):
        db.delete(m)
    db.flush()
    testouts: dict[tuple, list[Attempt]] = {}
    for at, _, kind, x in events:
        if kind == "answer" and x.context == "interview":
            interview.credit_answer(db, graph, steps.get(x.id, {}), x.item, x, at=at)
        elif kind == "answer":
            topic_id, level = x.item.topic_id, x.item.level
            award.answer(db, graph, x.item, x, interview=kinds.get(x.session_id) == "interview", at=at)
            if x.context == "build" and x.id in steps:
                credit_build(db, graph, steps[x.id], x, at=at)
            if x.context == "testout":  # all of a test-out right: the levels up to it are known
                answered = testouts.setdefault((x.session_id, topic_id), [])
                answered.append(x)
                if len(answered) == TESTOUT_QUESTIONS and all(a.score >= mastery.CORRECT_SCORE for a in answered):
                    award.place(db, topic_id, level, tested=True, at=at)
        elif kind == "explanation":
            award.record(db, graph, x.topic_id, x.level, award.explained(x.score), at=at)
        elif kind == "leetcode":
            topic_id, review, used_help = x
            score = max(0.0, min(1.0, (review or {}).get("score", 0.0)))
            award.record(db, graph, topic_id, leetcode.LEVEL, award.solved(score, used_help), at=at)
        elif kind == "unfamiliar":
            if x in graph.topics:
                mastery.mark_unfamiliar(db, x)
        elif kind == "forgotten":
            mastery.forget_inferred(db, *x)
        elif kind == "inferred":
            known, level = x
            for topic_id in known:
                if topic_id in graph.topics:
                    award.place(db, topic_id, level, at=at)
        elif kind == "milestone" and x.get("topic_id") in graph.topics and 1 <= x.get("level", 0) <= 5:
            award.record(db, graph, x["topic_id"], x["level"], award.built(x.get("score", 0.0)), at=at)
    replayed = {(m.topic_id, m.level): {"alpha": m.alpha, "beta": m.beta, "streak": m.streak,
                                        "direct_attempts": m.direct_attempts, "lapsed": m.lapsed, "inferred": m.inferred,
                                        "provisional_since": m.provisional_since}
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
        award.settle(db, row, was, gates.gate(graph, topic_id, level), values["provisional_since"])
        now = mastery.is_mastered(row)
        if now != was:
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


def run_once(db: Session, db_path: Path | None, rejudged: Path | None = None,
             second_marks: Path | None = None) -> list[tuple[str, int]]:
    """Bring past answers up to the current rules, once per RESCORE_VERSION (after a backup).
    rejudged: the re-judged points file (default data/rejudged-points.json); second_marks: past near
    misses' second marks (default data/second-marks.json)."""
    done = get_setting(db, "rescore_version") or 0
    if done >= RESCORE_VERSION:
        return []
    if db_path is not None and (db_path.exists() or _shared(db)):
        log.info("backed up the database to %s before re-scoring", _backup(db_path))
    if done < 2:
        discounted, retired = discount_retired_kinds(db, load_graph(db))
        drop_discounted_follow_ups(db)
        rescored = ignore_optional_points(db)
        log.info("discounted %d answers, retired %d questions, re-scored %d answers without optional points",
                 discounted, retired, rescored)
    if done < 3:
        discount_retired_kinds(db, load_graph(db))  # written maths answers given since version 2
        drop_discounted_follow_ups(db)
        fixed = fix_contradicting_answers(db) + credit_explained_outputs(db)
        undo_miss_effects(db, fixed)
        log.info("re-marked %d answers marked wrong by a faulty answer key or an added explanation", len(fixed))
    credited: list[tuple[str, int]] = []
    if done < 5:  # versions 4 and 5: the whole record, replayed under the rules of the time
        credited, lost = adopt_replay(db, load_graph(db))
        log.info("replayed your whole record: %d levels now learned, %d no longer: %s", len(credited), len(lost), lost)
    if done < 7:  # versions 6 and 7: points re-judged as mostly met (repeating it is safe)
        from swe_tutor.config import get_settings

        raised = apply_rejudged_points(db, rejudged or get_settings().data_dir / REJUDGED_FILE)
        undo_miss_effects(db, [a for a in raised if a.score >= mastery.CORRECT_SCORE])
        learned = raise_levels(db, load_graph(db), raised)
        credited += [lv for lv in learned if lv not in credited]
        log.info("re-marked %d answers with points re-judged as mostly met: %d levels now learned: %s",
                 len(raised), len(learned), learned)
    if done < 8:
        from swe_tutor.engine import misconceptions

        dropped, fixed = misconceptions.recount(db)
        log.info("recurring misconceptions recounted: %d seen in one question only, %d already put right", dropped, fixed)
    if done < 9:
        remarked = fix_contradicting_outputs(db)
        undo_miss_effects(db, remarked)
        learned = raise_levels(db, load_graph(db), remarked)
        credited += [lv for lv in learned if lv not in credited]
        log.info("re-marked %d answers to output questions with a wrong stored output", len(remarked))
    if done < 10:
        before = {a_id: score for a_id, score in db.execute(
            select(Attempt.id, Attempt.score).join(Item).where(Item.kind == "predict_output"))}
        raised = remark_outputs(db)
        undo_miss_effects(db, [a for a in raised if before[a.id] < mastery.PARTLY_SCORE <= a.score])
        learned = raise_levels(db, load_graph(db), raised)
        credited += [lv for lv in learned if lv not in credited]
        log.info("re-marked %d output answers value by value (%d no longer a miss): %d levels now learned: %s",
                 len(raised), sum(a.score >= mastery.PARTLY_SCORE for a in raised), len(learned), learned)
    if done < 11:
        db.commit()  # Claude is asked what the messages were for: nothing is held locked meanwhile
        helped = count_help_again(db)
        learned = raise_levels(db, load_graph(db), helped)
        credited += [lv for lv in learned if lv not in credited]
        log.info("counted %d right answers again that help had turned into misses: %d levels now learned: %s",
                 len(helped), len(learned), learned)
    if done < 12:
        from swe_tutor.config import get_settings

        marks = second_marks or get_settings().data_dir / SECOND_MARKS_FILE
        graph = load_graph(db)
        before = replay_all(db, graph) if marks.exists() else {}
        raised = apply_second_marks(db, marks)
        undo_miss_effects(db, [a for a in raised if a.score >= mastery.CORRECT_SCORE])
        learned = raise_levels(db, graph, raised, before)
        credited += [lv for lv in learned if lv not in credited]
        log.info("raised %d past near misses to the average of two marks (%d now right): %d levels now learned: %s",
                 len(raised), sum(a.score >= mastery.CORRECT_SCORE for a in raised), len(learned), learned)
    set_setting(db, "rescore_version", RESCORE_VERSION)
    return credited
