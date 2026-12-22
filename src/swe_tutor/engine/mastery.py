"""Learner model: a Beta(alpha, beta) belief per (topic, level).

alpha/beta start at 1/1 (no information). Each graded attempt adds `weight * score` to alpha
and `weight * (1 - score)` to beta. A (topic, level) is mastered when the posterior mean is at
least MASTERY_THRESHOLD and there is at least MIN_EVIDENCE worth of observations. With the
default direct weight of 2.0 that means roughly two clean successes in a row.

The Beta never forgets, so misses from before something clicked would hold a level back long
after you'd learned it. So STREAK_TO_MASTER correct answers in a row also master a level,
whatever came before: the earlier misses are dropped from the belief (learning is a change of
state, as in knowledge tracing). Three in a row is the criterion the research supports: Rawson &
Dunlosky (2011) for initial learning, then one correct answer per spaced review; Kelly et al.
(2015) for N-in-a-row mastery rules in tutoring systems. At L5 an answer is a whole design or
argument, so one takes the level over the line, to wait for a second on another day (award.rules).

The learner's *edge* on a topic is the highest level L such that levels 1..L are all
mastered; the next level up is where learning should happen.
"""

import logging
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session, undefer

from swe_tutor.db.models import Mastery

log = logging.getLogger(__name__)

MASTERY_THRESHOLD = 0.8
MIN_EVIDENCE = 2.0
DIRECT_WEIGHT = 2.0
# Pseudo-counts given to (topic, level) units inferred as known by the diagnostic; enough to
# count as mastered (mean 5/6) but overturned by two failures.
INFERRED_ALPHA = 5.0
# Fraction of a success credited to the levels below the one attempted.
LOWER_LEVEL_SHARE = 0.5
# Fraction of a success credited to a prerequisite, multiplied by the edge weight.
PREREQ_SHARE = 0.25
MAX_LEVEL = 5
# An answer scoring at least this counts as right, everywhere: on screen, in stats and the vault,
# for the streak and for review ratings. Right open answers often lose a few points on wording.
CORRECT_SCORE = 0.8
# Below this, a review counts as forgotten (FSRS "Again"); between it and CORRECT_SCORE, as
# remembered with difficulty ("Hard").
FORGOTTEN_BELOW = 0.6
# From here up to CORRECT_SCORE an answer is "partly right" everywhere: amber on screen, and
# progress for the engine (no streak reset, no re-test, FSRS "Hard"). Below it, a miss.
PARTLY_SCORE = FORGOTTEN_BELOW
STREAK_TO_MASTER = 3
# Kinds whose right answer you produce: written, traced, worked out, run. Picking an option (mcq,
# two_tier, contrast) or arranging and editing given code (parsons, modify, fix) can be right more
# from recognition: in practice they're right much more often than short answers and traces on the
# same levels. A level that offers one of these kinds is learned only once one is answered right
# (Gate.written).
PRODUCED_KINDS = frozenset({"short", "predict_output", "code", "scenario", "design", "explain", "shell", "numeric",
                            "debug", "prompt", "sql", "review_diff", "critique", "argue"})
# Kinds answered by picking, matching or ordering what's on screen.
RECOGNITION_KINDS = frozenset({"mcq", "two_tier", "parsons", "contrast", "locate", "trace"})
# Kinds that use an idea on a case rather than say or recognise it. A level from APPLIED_FROM up
# ("apply") that offers one is learned only once one is answered right (Gate.applied).
APPLIED_KINDS = frozenset({"scenario", "design", "code", "modify", "fix", "debug", "shell", "sql", "numeric",
                           "review_diff", "prompt", "delegate", "critique", "argue"})
APPLIED_FROM = 3
# The two at once: a whole piece of work, which is what L5 asks for (a design, an argument).
WHOLE_KINDS = PRODUCED_KINDS & APPLIED_KINDS
# From here up a level is learned only with right answers on two different days (gates.py, award.rules).
LATER_DAY_FROM = 4
# A lesson's own questions: they show performance around the teaching more than learning.
LESSON_CONTEXTS = ("try_first", "check")
# This many hints on a right answer, and it doesn't show the idea on its own (attempt_evidence).
HINTS_TOO_MANY = 3
# A concept no valid question could be written on, this many times over, stops holding its level back.
WRITE_TRIES = 2
# Each level's belief holds at most this much evidence (pseudo-answers; an answer weighs
# DIRECT_WEIGHT, so about the last 6 answers). Past it, both counts shrink in proportion: the
# mean is kept, but recent answers move it. You learn: misses from before something clicked
# shouldn't outvote what you can do now (knowledge tracing and Elo-style learner models assume
# the same; Pelánek, 2016).
EVIDENCE_CAP = 12.0


@dataclass(frozen=True)
class Gate:
    """What a level needs besides a belief over the line (engine/gates.py says which apply): a right
    answer outside a lesson, one you produce, one that applies the idea, and a right answer on every key
    concept. Each is shown at the level or deeper (Mastery.practised, produced, applied, covered)."""

    practice: bool = False
    written: bool = False
    applied: bool = False
    concepts: tuple[str, ...] = ()

    def concepts_left(self, row: Mastery | None) -> list[str]:
        covered = (row.covered or {}) if row is not None and self.concepts else {}
        return [c for c in self.concepts if covered.get(c) not in ("right", "waived")]

    def missing(self, row: Mastery | None) -> list[str]:
        """What's still to show, as the countdown names it."""
        return [name for name, wanted, shown in (
            ("concepts", bool(self.concepts_left(row)), False),
            ("applied", self.applied, row is not None and row.applied),
            ("written", self.written, row is not None and row.produced),
            ("practice", self.practice, row is not None and row.practised),
        ) if wanted and not shown]


NO_GATE = Gate()


@dataclass(frozen=True)
class Evidence:
    score: float  # effective score in [0, 1]
    weight: float
    can_unlearn: bool = True  # False: a miss can hold a learned level at the line, never unlearn it
    # False for a lesson's checks and try-first: they show performance just after (or before) the
    # teaching, so they neither build nor break the run of right answers that practice counts.
    streak: bool = True
    produced: bool = False  # a right answer of a kind you produce (PRODUCED_KINDS)
    practised: bool = False  # a right answer outside a lesson (not its checks or try-first)
    applied: bool = False  # a right answer of a kind that applies the idea (APPLIED_KINDS)
    concept: str = ""  # the topic's key concept a right answer was on

    @property
    def whole(self) -> bool:
        """A right answer that's a whole piece of work of your own (WHOLE_KINDS, outside a lesson)."""
        return self.produced and self.practised and self.applied


def attempt_evidence(
    score: float,
    *,
    confidence: int | None = None,
    hints_used: int = 0,
    assisted: bool = False,
    dont_know: bool = False,
    context: str = "practice",
    kind: str | None = None,
    concept: str = "",
) -> Evidence:
    """Turn a graded attempt into evidence for the mastery update.

    - "I don't know" is a clear, honest signal: score 0 at slightly reduced weight (always less
      than a wrong answer in the same place, so try-first and checks halve it too).
    - Seeing the full solution (assisted) caps the score: the learner didn't produce it.
    - A right answer that took hints counts for less (each takes 20% of its weight, down to 30%), but it's
      still right: cutting its score instead turned a right answer into a miss. From HINTS_TOO_MANY hints it
      no longer shows what a level needs to see (Gate): you were led most of the way. Hints never soften a miss.
    - A correct answer given with the lowest confidence may be a guess: less weight.
    - How long an answer took doesn't change it: a slow right answer counts as much as a quick one.
      (Speed only decides whether a review can be rated Easy: scheduler.rating_for.)
    - The coding block's programs use several ideas at once, so one answer says less about the
      level it's filed under: half weight, and a miss can't unlearn a level you've learned.
    - Try-first attempts (before instruction) are low-stakes and weigh less, as do a lesson's
      checks (right after a worked example, they show performance more than learning). Neither
      moves the streak.
    """
    coding = context == "coding"
    lesson = context in LESSON_CONTEXTS
    if dont_know:
        low_stakes = coding or lesson
        return Evidence(0.0, DIRECT_WEIGHT * 0.75 * (0.5 if low_stakes else 1), can_unlearn=not coding,
                        streak=not lesson)
    s = max(0.0, min(1.0, score))
    w = DIRECT_WEIGHT
    if assisted:
        s = min(s, 0.3)
    elif hints_used and s >= CORRECT_SCORE:
        w *= max(0.3, 1 - 0.2 * hints_used)
    if s >= CORRECT_SCORE and confidence == 1:
        w *= 0.7
    if lesson or coding:
        w *= 0.5
    right = s >= CORRECT_SCORE and hints_used < HINTS_TOO_MANY
    return Evidence(s, w, can_unlearn=not coding, streak=not lesson, produced=right and kind in PRODUCED_KINDS,
                    practised=right and not lesson, applied=right and kind in APPLIED_KINDS, concept=concept if right else "")


def mean(m: Mastery) -> float:
    return m.alpha / (m.alpha + m.beta)


def evidence(m: Mastery) -> float:
    return m.alpha + m.beta - 2.0


def above_line(m: Mastery | None) -> bool:
    """The belief alone says learned (one waiting for a later day is above the line, not learned)."""
    return m is not None and mean(m) >= MASTERY_THRESHOLD and evidence(m) >= MIN_EVIDENCE


def at_line(m: Mastery | None) -> bool:
    """Over the line, or held just under it until it shows what it still needs (hold_below_line)."""
    return m is not None and mean(m) >= MASTERY_THRESHOLD - 1e-3 and evidence(m) >= MIN_EVIDENCE


def is_mastered(m: Mastery | None) -> bool:
    return above_line(m) and m.provisional_since is None


def confirming_today(m: Mastery | None, at: datetime | None = None) -> bool:
    """A level right for today, waiting for a right answer on a later day (award.rules): nothing more
    today can learn it, so sessions move on from it until then."""
    return above_line(m) and m.provisional_since is not None and not later_day(m.provisional_since, at)


def waiting(db: Session) -> dict[tuple[str, int], Mastery]:
    """Every level over the line that waits for a right answer on a later day, since today or before."""
    rows = db.scalars(select(Mastery).where(Mastery.provisional_since.is_not(None)))
    return {(m.topic_id, m.level): m for m in rows if above_line(m)}


def settled(m: Mastery | None) -> bool:
    """Done for today: learned, or learned today and waiting to be confirmed (`confirming_today`)."""
    return is_mastered(m) or confirming_today(m)


def status(m: Mastery | None) -> str:
    """unknown | learning | confirming (right for today, learned by a right answer on a later day) |
    mastered. Which levels are hard is engine/hard.py's to say."""
    if m is None or evidence(m) < 0.5:
        return "unknown"
    if is_mastered(m):
        return "mastered"
    if above_line(m) and m.provisional_since is not None:
        return "confirming"
    return "learning"


def right_to_learn(row: Mastery | None, level: int, *, needs: Gate = NO_GATE, waits: bool = False,
                   run: int = STREAK_TO_MASTER) -> dict:
    """About how many more right answers a level needs before it counts as learned, for the
    countdown shown while you study.

    Replays clean right answers (full weight, score 1) through the same rule `record_direct`
    applies: the belief crossing the line, or `run` in a row. Real answers can count for
    less (low confidence, hints, a lesson's checks), so it's an estimate, recounted from the
    real belief after every answer.

    gate: what else the level needs (Gate.missing): "concepts" (`concepts_left` key concepts still to
    be right on, at least one answer each), "applied", "written" or "practice" (a right answer of that
    sort), else "later_day": it `waits` for a right answer on a later day (award.rules).
    """
    if is_mastered(row):
        return {"level": level, "learned": True}
    if row is not None and row.provisional_since is not None and above_line(row):
        # Learned today, waiting to be confirmed: nothing more today; one right answer on a later day.
        later = later_day(row.provisional_since)
        return {"level": level, "needed": 1 if later else 0, "streak": row.streak or 0,
                "gate": None if later else "later_day"}
    alpha, beta = (row.alpha, row.beta) if row is not None else (1.0, 1.0)
    streak = (row.streak or 0) if row is not None else 0
    clean = Evidence(1.0, DIRECT_WEIGHT)
    needed = 0
    while needed < run:
        needed += 1
        alpha, beta = _added(alpha, beta, clean)
        if streak + needed >= run:
            break
        if alpha / (alpha + beta) >= MASTERY_THRESHOLD and alpha + beta - 2.0 >= MIN_EVIDENCE:
            break
    missing, left = needs.missing(row), len(needs.concepts_left(row))
    if waits and run == 1:
        missing = []  # one whole piece of work shows the rest: only the later day is left to say
    return {"level": level, "needed": max(needed, left), "streak": streak, "concepts_left": left,
            "gate": missing[0] if missing else "later_day" if waits else None}


def get_or_create(db: Session, topic_id: str, level: int) -> Mastery:
    row = db.get(Mastery, (topic_id, level))
    if row is None:
        row = Mastery(topic_id=topic_id, level=level, alpha=1.0, beta=1.0, direct_attempts=0, streak=0, inferred=False,
                      lapsed=False)
        db.add(row)
    return row


def _added(alpha: float, beta: float, ev: Evidence) -> tuple[float, float]:
    """The belief after one piece of evidence, capped at EVIDENCE_CAP (shared by `_add` and the
    countdown in `right_to_learn`, so the two can't drift)."""
    alpha += ev.weight * ev.score
    beta += ev.weight * (1 - ev.score)
    total = alpha + beta - 2.0  # evidence beyond the uniform prior
    if total > EVIDENCE_CAP:
        f = EVIDENCE_CAP / total
        alpha = 1.0 + (alpha - 1.0) * f
        beta = 1.0 + (beta - 1.0) * f
    return alpha, beta


def _add(row: Mastery, ev: Evidence) -> None:
    row.alpha, row.beta = _added(row.alpha, row.beta, ev)
    row.updated_at = datetime.now(UTC)


def is_partly_right(score: float) -> bool:
    """Missed a point or two but not the idea: progress, not a miss (no streak reset, no re-test,
    can't pull a learned level down). Still not "right" anywhere it's shown."""
    return FORGOTTEN_BELOW <= score < CORRECT_SCORE


def _hold_at_threshold(row: Mastery) -> None:
    """Set the belief to just at the mastery line, keeping its successes."""
    row.beta = min(row.beta, row.alpha * (1 - MASTERY_THRESHOLD) / MASTERY_THRESHOLD * (1 - 1e-9))


def record_direct(db: Session, topic_id: str, level: int, ev: Evidence, hold: bool = False,
                  waits: Collection[int] = (), confirms: Collection[int] = (), run: int = STREAK_TO_MASTER,
                  gates: Mapping[int, Gate] | None = None, learned_as: str = "learned",
                  at: datetime | None = None) -> Mastery:
    """Record a directly observed attempt at (topic, level). Call it through award.record, which knows the
    rules the level goes by (this only applies the ones it's passed).

    Success also lends partial credit to lower levels of the same topic (the depth ladder is
    cumulative). Failures only count at the level attempted: failing an L4 tradeoff question
    says nothing about whether you can recall the definitions.

    hold: the evidence counts, but no level of the topic that isn't learned yet becomes learned
    by it (it stops just below the line): interview work on a topic whose prerequisites aren't met.

    waits: levels that crossing the line only makes provisional, until a right answer on a later day:
    right in a session is performance, a day later is learning.

    confirms: provisional levels that have waited long enough: a right answer now learns them, whoever
    asks it.

    run: how many right in a row take the level over the line, whatever came before. One (at L5) has to be
    a whole piece of work, and partly right ones after it don't take it back.

    gates: what the levels up to this one need besides right answers (award.rules); a level still
    missing something stops just short of the line. One already over it (learned, or waiting to be
    confirmed) was let through when it crossed, and isn't asked again.

    Every level this moves over the line is recorded (record_event), the one answered and those below;
    learned_as: "inferred" in the diagnostic, which finds what you knew already.

    at: when it was answered, if not now (a replay: rescore.replay_all).
    """
    gates = gates or {}
    with_concepts(db, [topic_id])
    before = {lv: is_mastered(db.get(Mastery, (topic_id, lv))) for lv in range(1, level + 1)}
    below = {lv for lv in before if not above_line(db.get(Mastery, (topic_id, lv)))}
    row = get_or_create(db, topic_id, level)
    was_mastered, was_over = is_mastered(row), above_line(row)
    if ev.score >= CORRECT_SCORE and not hold:
        for lv in confirms:
            db.get(Mastery, (topic_id, lv)).provisional_since = None
    if was_mastered and is_partly_right(ev.score):
        ev = Evidence(CORRECT_SCORE, ev.weight)  # partly right can't pull a learned level below the line
    _add(row, ev)
    row.direct_attempts += 1
    row.inferred = False
    if ev.score >= CORRECT_SCORE:
        row.streak = (row.streak or 0) + ev.streak
        row.lapsed = False
    elif not is_partly_right(ev.score) and ev.streak:
        row.streak = 0
    if row.streak >= run and (run > 1 or ev.whole or was_over) and not is_mastered(row):
        forget_early_misses(row)
    if was_mastered and not is_mastered(row):
        # One slip on a learned level is forgetting, not unlearning: it stays learned (its review
        # comes back soon) unless the next answer misses too.
        if not ev.can_unlearn:
            _hold_at_threshold(row)
        elif not row.lapsed:
            _hold_at_threshold(row)
            row.lapsed = True
        else:
            row.lapsed = False
    if ev.score >= FORGOTTEN_BELOW:
        # Getting a harder level at least partly right shows the easier ones are known: credit
        # them as a success (at reduced weight), not at this level's score, or a run of partly
        # right L3 answers would wear L1 down once old evidence fades.
        for lower in range(1, level):
            lr = get_or_create(db, topic_id, lower)
            _add(lr, Evidence(1.0, ev.weight * LOWER_LEVEL_SHARE))
    show(db, topic_id, level, ev)
    for lv in below:
        r = db.get(Mastery, (topic_id, lv))
        if hold or gates.get(lv, NO_GATE).missing(r):
            hold_below_line(r)
    for lv in waits:
        r = db.get(Mastery, (topic_id, lv))
        if above_line(r) and not before[lv]:
            r.provisional_since = r.provisional_since or at or datetime.now(UTC)
    if not above_line(row):
        row.provisional_since = None  # slipped back: crossing the line again starts the wait again
    for lv, was in before.items():
        if is_mastered(db.get(Mastery, (topic_id, lv))) != was:
            record_event(db, topic_id, lv, "lost" if was else learned_as)
    db.flush()
    return row


def with_concepts(db: Session, topic_ids: list[str]) -> dict[tuple[str, int], Mastery]:
    """These topics' beliefs with the concepts shown on each read too (Mastery.covered), in one query."""
    return {(m.topic_id, m.level): m for m in db.scalars(
        select(Mastery).where(Mastery.topic_id.in_(topic_ids)).options(undefer(Mastery.covered)))}


def show(db: Session, topic_id: str, level: int, ev: Evidence) -> None:
    """Note what a right answer shows, at its level and those below (the depth ladder is cumulative)."""
    if not (ev.produced or ev.practised or ev.applied or ev.concept):
        return
    for lv in range(1, level + 1):
        row = get_or_create(db, topic_id, lv)
        row.produced = row.produced or ev.produced
        row.practised = row.practised or ev.practised
        row.applied = row.applied or ev.applied
        if ev.concept and (row.covered or {}).get(ev.concept) != "right":
            row.covered = {**(row.covered or {}), ev.concept: "right"}


def concepts_right(row: Mastery) -> int:
    """How many key concepts have been answered right here."""
    return sum(v == "right" for v in (row.covered or {}).values())


def not_written(db: Session, topic_id: str, level: int, concept: str) -> None:
    """A question on this concept was asked for and none came out valid. WRITE_TRIES times: it's
    waived, so a level never waits for a question that can't be written."""
    row = get_or_create(db, topic_id, level)
    covered = dict(row.covered or {})
    if covered.get(concept) in ("right", "waived"):
        return
    tries = int(covered.get(concept) or 0) + 1
    if tries >= WRITE_TRIES:
        log.warning("no valid question on %r at %s L%d after %d tries: it no longer holds the level back",
                    concept, topic_id, level, tries)
    row.covered = {**covered, concept: "waived" if tries >= WRITE_TRIES else tries}


def later_day(since: datetime, at: datetime | None = None) -> bool:
    """Whether `at` (now, by default) is on a later day than `since`, in local time."""
    def day(when: datetime) -> date:
        return (when if when.tzinfo else when.replace(tzinfo=UTC)).astimezone().date()

    return day(at or datetime.now(UTC)) > day(since)


def same_day(a: datetime, b: datetime) -> bool:
    return not later_day(a, b) and not later_day(b, a)


def hold_below_line(row: Mastery | None) -> None:
    """Keep a level just short of learned, keeping its successes (record_direct's `hold`)."""
    if row is not None and above_line(row):
        row.beta = max(row.beta, row.alpha * (1 - MASTERY_THRESHOLD) / MASTERY_THRESHOLD * (1 + 1e-6))


def forget_early_misses(row: Mastery) -> None:
    """A streak shows the level is learned: keep the successes, drop the misses from before.

    Leaves the belief at a mean of 5/6 (like a diagnostic inference), so one later slip after a
    long history doesn't undo it, while a slip soon after learning sends you back to practise.
    """
    row.alpha = max(row.alpha, INFERRED_ALPHA)
    row.beta = min(row.beta, row.alpha / INFERRED_ALPHA)  # mean >= 5/6, the inferred level's 5:1
    row.updated_at = datetime.now(UTC)


def credit_prerequisite(db: Session, prereq_id: str, level: int, ev: Evidence, edge_weight: float,
                        needs: Gate = NO_GATE, waits: bool = False) -> None:
    """Implicit credit: working on an advanced topic partially exercises its prerequisites. It never
    shows what the level itself `needs`, so it can't be what learns it while something's missing, nor
    one that `waits` for a right answer of its own on a later day."""
    if ev.score < CORRECT_SCORE:
        return
    row = db.get(Mastery, (prereq_id, level))
    if row is None:
        return  # never credit units the learner hasn't started
    was, was_above = is_mastered(row), above_line(row)
    _add(row, Evidence(ev.score, ev.weight * PREREQ_SHARE * edge_weight))
    if not was_above and above_line(row) and (waits or needs.missing(row)):
        hold_below_line(row)
    if is_mastered(row) and not was:
        record_event(db, prereq_id, level, "learned")


def infer_known(db: Session, topic_id: str, up_to_level: int, tested: bool = False, waits: Collection[int] = (),
                at: datetime | None = None) -> None:
    """Mark levels 1..up_to_level as known. A diagnostic infers it from other topics, so it leaves a level
    with many answers of its own alone; a test-out (`tested`) shows it, whatever came before, except that one
    in `waits` still needs a right answer on a later day (award.place)."""
    for level in range(1, up_to_level + 1):
        row = get_or_create(db, topic_id, level)
        if is_mastered(row) or not (tested or row.alpha < INFERRED_ALPHA):
            continue
        forget_early_misses(row)
        if row.direct_attempts == 0:
            row.inferred = True
        if tested:
            row.provisional_since = (row.provisional_since or at or datetime.now(UTC)) if level in waits else None
        if is_mastered(row):
            record_event(db, topic_id, level, "learned" if tested else "inferred")
    db.flush()


def mark_unfamiliar(db: Session, topic_id: str) -> None:
    """The learner says they've never met this topic's ideas ("New to me").

    Never having met something means no knowledge, the same as a fresh start, not a penalty:
    so levels the diagnostic only inferred go back to uninformed (and their review units are
    dropped: there's nothing to review yet), and learning it then takes the usual couple of
    good answers. Only a topic practised before (so: forgotten) records a failure at L1, at
    half weight.
    """
    practised = any(row.direct_attempts > 0 and not row.inferred
                    for row in db.scalars(select(Mastery).where(Mastery.topic_id == topic_id)))
    forget_inferred(db, topic_id)
    if practised:
        row = get_or_create(db, topic_id, 1)
        row.lapsed = True  # you said so yourself: not a slip to forgive
        record_direct(db, topic_id, 1, Evidence(0.0, DIRECT_WEIGHT / 2))
    db.flush()


def forget_inferred(db: Session, topic_id: str, from_level: int = 1) -> None:
    """Levels the diagnostic only inferred go back to uninformed, and their review units are
    dropped (there's nothing to review yet). Levels learned by answering are untouched.

    A level that counted as held is recorded as "forgotten": not lost (you never learned it here), but
    held up to now (engine/history.py, brain.history)."""
    from swe_tutor.db.models import ReviewUnit

    for row in db.scalars(select(Mastery).where(Mastery.topic_id == topic_id, Mastery.level >= from_level)):
        if row.inferred:
            if is_mastered(row):
                record_event(db, topic_id, row.level, "forgotten")
            row.alpha, row.beta, row.inferred, row.streak, row.lapsed = 1.0, 1.0, False, 0, False
            row.practised, row.applied, row.covered = False, False, {}
            row.updated_at = datetime.now(UTC)
            unit = db.get(ReviewUnit, (topic_id, row.level))
            if unit is not None:
                db.delete(unit)
    db.flush()


def record_event(db: Session, topic_id: str, level: int, kind: str) -> None:
    """History for the Progress tab and the brain's replay: a level learned, confirmed by its first
    spaced review, lost, inferred by the diagnostic, or (inferred, then given up) forgotten. Whatever
    moves a belief over the line records it, so the history ends at the levels held (history.reconcile)."""
    from swe_tutor.db.models import ProgressEvent

    db.add(ProgressEvent(topic_id=topic_id, level=level, kind=kind, at=datetime.now(UTC)))


Beliefs = dict[tuple[str, int], Mastery]  # by topic and level


def mastery_map(db: Session) -> Beliefs:
    """Every belief. That's the whole table, so code that needs it more than once reads it once and passes
    it on (`beliefs=`)."""
    return {(m.topic_id, m.level): m for m in db.scalars(select(Mastery))}


def edge_level(levels: dict[int, Mastery | None], today: bool = False) -> int:
    """Highest L such that 1..L are all mastered (0 if level 1 isn't). today: a level waiting for a
    later day to be confirmed counts too (`settled`), for planning what's next in a session."""
    edge = 0
    for level in range(1, MAX_LEVEL + 1):
        if (settled if today else is_mastered)(levels.get(level)):
            edge = level
        else:
            break
    return edge


def reach_level(levels: dict[int, Mastery | None]) -> int:
    """Highest mastered level, gaps allowed, once level 1 is (0 if it isn't). Unlike the edge, a
    shaky level in the middle doesn't hide a mastered one above it: what practice gates on."""
    if not is_mastered(levels.get(1)):
        return 0
    return max(level for level in range(1, MAX_LEVEL + 1) if is_mastered(levels.get(level)))


def _by_topic(db: Session, beliefs: Beliefs | None = None) -> dict[str, dict[int, Mastery]]:
    by_topic: dict[str, dict[int, Mastery]] = {}
    for (topic_id, level), m in (mastery_map(db) if beliefs is None else beliefs).items():
        by_topic.setdefault(topic_id, {})[level] = m
    return by_topic


def topic_edges(db: Session, today: bool = False, beliefs: Beliefs | None = None) -> dict[str, int]:
    """Edge level for every topic that has any mastery rows (others are 0); `edge_level`'s today."""
    return {tid: edge_level(levels, today) for tid, levels in _by_topic(db, beliefs).items()}


def topic_edges_and_reach(db: Session, beliefs: Beliefs | None = None) -> tuple[dict[str, int], dict[str, int]]:
    """Edges and reach (`reach_level`) for every topic with mastery rows, from one query."""
    by_topic = _by_topic(db, beliefs)
    return ({tid: edge_level(lv) for tid, lv in by_topic.items()}, {tid: reach_level(lv) for tid, lv in by_topic.items()})
