"""The one way an answer moves what you've learned.

Whatever shows what you know comes through here: a session's answers, an explanation, a build, an
interview or codebase question, a LeetCode solution, a project review, a mark changed by a dispute, and
the replay of your past record (rescore.replay_all). So all of them follow the same rules, and none can
learn a level that another couldn't:

- a level is learned only with what it asks for besides right answers (gates.py): from L4 that includes
  being right on two days, and a hard one waits until it's right again on a later day (hard.py);
- a right answer lends some of its credit to the levels it builds on;
- a level learned gets its reviews, and one lost gives them up.

How much an answer counts is its source's to say, in the evidence it passes. For work that isn't a
question (an explanation, a LeetCode solution, a milestone) that's said here, so the replay can't give
it another weight.
"""

from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, Mastery, ReviewUnit
from swe_tutor.engine import gates, hard, mastery, scheduler
from swe_tutor.engine.frontier import holds_interview_credit
from swe_tutor.engine.graph import Graph


@dataclass(frozen=True)
class Award:
    """What one answer did to your levels."""

    row: Mastery  # the level it was on
    learned: list[tuple[str, int]]  # every level it learned: its own, ones below it, ones it builds on
    new_concept: bool = False  # the first right answer on one of the level's key concepts

    @property
    def newly(self) -> bool:
        """Whether it learned the level it was on."""
        return (self.row.topic_id, self.row.level) in self.learned


# ---------------------------------------------------------------- what each kind of work counts for


def evidence_of(graph: Graph, item: Item, attempt: Attempt, score: float | None = None) -> mastery.Evidence:
    """What an answered question counts for, at its own mark or at another one (`score`)."""
    return mastery.attempt_evidence(
        attempt.score if score is None else score,
        confidence=attempt.confidence,
        hints_used=attempt.hints_used,
        assisted=attempt.assisted,
        dont_know=attempt.dont_know,
        context=attempt.context,
        kind=item.kind,
        concept=gates.concept_of(graph, item),
    )


def explained(score: float) -> mastery.Evidence:
    """A topic explained in your own words: half an answer."""
    return mastery.Evidence(score, 1.0)


def solved(score: float, used_help: bool) -> mastery.Evidence:
    """A LeetCode solution: a practice answer in code, where looking at hints or solutions is one hint."""
    return mastery.attempt_evidence(score, hints_used=1 if used_help else 0, context="practice", kind="code")


def built(score: float) -> mastery.Evidence:
    """What a milestone's review says of one topic: three quarters of an answer, practised and applied for real."""
    score = max(0.0, min(1.0, score))
    right = score >= mastery.CORRECT_SCORE
    return mastery.Evidence(score, 1.5, practised=right, applied=right)


# ---------------------------------------------------------------- the rules


@dataclass(frozen=True)
class Rules:
    """What learning a level takes besides right answers (mastery.record_direct)."""

    needs: dict[int, mastery.Gate]  # what it and the levels below still have to show
    waits: frozenset[int]  # the levels a right answer now can't finish: they need one on a later day
    confirms: frozenset[int]  # the levels that have been waiting for one now
    run: int  # how many right in a row take it over the line: three, or one design at L5
    hard: bool  # it isn't settling (hard.py), so its first review comes early


def rules(
    db: Session,
    graph: Graph,
    topic_id: str,
    level: int,
    *,
    placing: bool = False,
    ev: mastery.Evidence | None = None,
    question: int | None = None,
    given: datetime | None = None,
    at: datetime | None = None,
) -> Rules:
    """What a right answer at a level is held to. The countdown shown before an answer asks the same thing
    (session.level_progress), so the two never disagree.

    A hard level waits for a right answer on a later day than the one that took it over the line. From L4
    a level has to be right on two days, before or after that (gates.two_days). At L5 that means two whole
    designs, so the first right one takes it over the line: a second the same day couldn't count.

    placing: a diagnostic finds what you knew already, so it asks for nothing more.
    ev, question: the answer's evidence, and the question if it was one (None: a right answer still to come).
    given: when it was answered, if not now (a mark changed later): it's among the stored answers already.
    at: the same in a replay, where the answer is held to the rules there were that day.
    """
    when = at or given or datetime.now(UTC)
    flagged = not placing and _hard(db, topic_id, level, at)
    right = {} if placing else _right_answers(db, graph, topic_id, level, at)
    waits, confirms = set(), set()
    for lv in {level, *right}:
        row = db.get(Mastery, (topic_id, lv))
        since = row.provisional_since if row is not None else None
        waited = since is not None and mastery.later_day(since, when)
        if lv in right:
            this = [(question, when)] if given is None and (ev is None or gates.counts(ev, lv, question)) else []
            enough = gates.two_days([*right[lv], *this], lv, since)
            done = enough and (waited or lv != level or not flagged)
        else:
            done = waited if since is not None else not flagged
        if not done:
            waits.add(lv)
        elif since is not None:
            confirms.add(lv)
    needs = {} if placing else {lv: _gate(graph, topic_id, lv, at) for lv in range(1, level + 1)}
    run = 1 if mastery.MAX_LEVEL in right else mastery.STREAK_TO_MASTER
    return Rules(needs, frozenset(waits), frozenset(confirms), run, flagged)


def _hard(db: Session, topic_id: str, level: int, at: datetime | None) -> bool:
    return (at is None or at >= hard.SINCE) and hard.is_hard(db, topic_id, level, at) is not None


def _right_answers(
    db: Session, graph: Graph, topic_id: str, level: int, at: datetime | None
) -> dict[int, list[tuple[int | None, datetime]]]:
    """The right answers behind each level that has to be right on two days (gates.right_answers)."""
    if at is not None and at < gates.TWO_DAYS_SINCE:
        return {}
    return gates.right_answers(db, graph, topic_id, level, at)


def _gate(graph: Graph, topic_id: str, level: int, at: datetime | None) -> mastery.Gate:
    """What a level had to show on that day (gates.py): a written answer first, then the rest."""
    if at is not None and at < gates.WRITTEN_SINCE:
        return mastery.NO_GATE
    gate = gates.gate(graph, topic_id, level)
    return gate if at is None or at >= gates.SINCE else mastery.Gate(written=gate.written)


# ---------------------------------------------------------------- awarding


def answer(
    db: Session, graph: Graph, item: Item, attempt: Attempt, *, interview: bool = False, at: datetime | None = None
) -> Award:
    """A question answered in a session: on its own level, the ones it builds on and, for a codebase's
    question, the curriculum topics it shows.

    interview: asked in an interview session, where a topic that isn't open yet can count but not be learned.
    """
    placing = attempt.context == "diagnostic"
    ev = evidence_of(graph, item, attempt)
    hold = interview and holds_interview_credit(graph, mastery.topic_edges(db), item.topic_id)
    award = record(
        db,
        graph,
        item.topic_id,
        item.level,
        ev,
        hold=hold,
        placing=placing,
        prerequisites=True,
        question=item.id,
        at=at,
    )
    if item.repo_id is not None and not placing:
        from swe_tutor.engine import codebase

        codebase.concept_evidence(db, graph, item, attempt, ev, at=at)
    return award


def record(
    db: Session,
    graph: Graph,
    topic_id: str,
    level: int,
    ev: mastery.Evidence,
    *,
    hold: bool = False,
    placing: bool = False,
    prerequisites: bool = False,
    question: int | None = None,
    at: datetime | None = None,
) -> Award:
    """Count one piece of evidence on a level, under the rules every source shares.

    hold: it counts, but can't learn a level that isn't learned yet (mastery.record_direct).
    prerequisites: whether the topics it builds on get some of the credit (questions give it; an
    explanation, a LeetCode solution or a milestone doesn't).
    question: the item answered, if it was one (at L5 the two days are two questions).
    at: when it happened, in a replay, which moves beliefs only: reviews are left as they are.
    """
    rule = rules(db, graph, topic_id, level, placing=placing, ev=ev, question=question, at=at)
    rows = mastery.with_concepts(db, [topic_id])
    was = {lv for lv in range(1, level + 1) if mastery.is_mastered(rows.get((topic_id, lv)))}
    left = rule.needs.get(level, mastery.NO_GATE).concepts_left(rows.get((topic_id, level)))
    row = mastery.record_direct(
        db,
        topic_id,
        level,
        ev,
        hold=hold,
        waits=rule.waits,
        confirms=rule.confirms,
        run=rule.run,
        gates=rule.needs,
        learned_as="inferred" if placing else "learned",
        at=at,
    )
    held = {lv for lv in range(1, level + 1) if mastery.is_mastered(db.get(Mastery, (topic_id, lv)))}
    learned = [(topic_id, lv) for lv in sorted(held - was)]
    if at is None:
        for lv in sorted(held if level in held else held - was):
            scheduler.ensure_unit(db, topic_id, lv)
        if level in was - held:
            scheduler.drop_unit(db, topic_id, level)  # lost: back to learning it, not more reviews
        if rule.hard and level in held - was:  # its first review comes early
            unit = db.get(ReviewUnit, (topic_id, level))
            if unit is not None:
                unit.due = min(scheduler._as_utc(unit.due), scheduler.now_utc() + hard.FIRST_REVIEW)
    if prerequisites:
        for edge in graph.prereqs.get(topic_id, []):
            if credit(db, graph, edge.prereq_id, edge.required_level, ev, edge.weight, at=at):
                learned.append((edge.prereq_id, edge.required_level))
    return Award(row, learned, new_concept=ev.concept in left)


def credit(
    db: Session,
    graph: Graph,
    topic_id: str,
    level: int,
    ev: mastery.Evidence,
    weight: float,
    *,
    at: datetime | None = None,
) -> bool:
    """Part of a right answer's credit, for a level its work builds on (mastery.credit_prerequisite).
    Returns whether that learned it."""
    was = mastery.is_mastered(db.get(Mastery, (topic_id, level)))
    right = _right_answers(db, graph, topic_id, level, at).get(level)
    waits = right is not None and not gates.two_days([*right, (None, at or datetime.now(UTC))], level)
    mastery.credit_prerequisite(db, topic_id, level, ev, weight, _gate(graph, topic_id, level, at), waits)
    learned = not was and mastery.is_mastered(db.get(Mastery, (topic_id, level)))
    if learned and at is None:
        scheduler.ensure_unit(db, topic_id, level)
    return learned


def place(db: Session, topic_id: str, level: int, *, tested: bool = False, at: datetime | None = None) -> None:
    """You know this level and those below it already: a diagnostic works it out from other topics, or a
    test-out passed (`tested`) shows it, whatever they were still missing. Then only a hard level waits for
    a right answer on a later day."""
    waits = {level} if tested and _hard(db, topic_id, level, at) else ()
    mastery.infer_known(db, topic_id, level, tested=tested, waits=waits, at=at)
    if at is None:
        for lv in range(1, level + 1):
            if mastery.is_mastered(db.get(Mastery, (topic_id, lv))):
                scheduler.ensure_unit(db, topic_id, lv)


# ---------------------------------------------------------------- putting a belief right


def revise(db: Session, graph: Graph, attempt: Attempt, previous: float) -> None:
    """An answer from before, marked again (`attempt.score` is its new mark): its evidence at its level is
    swapped for the new mark's, at the weight it counted for. Its streak and the credit it lent other
    levels and topics stay as they were: answers since have moved them."""
    item, placing = attempt.item, attempt.context == "diagnostic"
    was, now = evidence_of(graph, item, attempt, previous), evidence_of(graph, item, attempt)
    rule = rules(db, graph, item.topic_id, item.level, placing=placing, question=item.id, given=attempt.created_at)
    mastery.with_concepts(db, [item.topic_id])
    row = mastery.get_or_create(db, item.topic_id, item.level)
    before, since = mastery.is_mastered(row), row.provisional_since
    row.alpha = max(1.0, row.alpha - was.weight * was.score + now.weight * now.score)
    row.beta = max(1.0, row.beta - was.weight * (1 - was.score) + now.weight * (1 - now.score))
    mastery.show(db, item.topic_id, item.level, now)
    if since is None:
        since = attempt.created_at if item.level in rule.waits else None
    elif now.score >= mastery.CORRECT_SCORE and item.level in rule.confirms:
        since = None  # it was the right answer on another day that the level was waiting for
    settle(db, row, before, rule.needs.get(item.level, mastery.NO_GATE), since, "inferred" if placing else "learned")


def settle(
    db: Session,
    row: Mastery,
    was: bool,
    needs: mastery.Gate,
    waiting_since: datetime | None,
    learned_as: str = "learned",
) -> None:
    """After a belief is put right in place (a mark changed later, a replay adopted) rather than moved by an
    answer. A level that wasn't learned (`was`) stays short of the line while it's missing something. One
    already waiting for a later day was let through when it crossed, so it isn't asked again: it still
    waits. What changed goes in its history, and its reviews follow."""
    if not was:
        if row.provisional_since is None and needs.missing(row):
            mastery.hold_below_line(row)
        row.provisional_since = waiting_since if mastery.above_line(row) else None
    now = mastery.is_mastered(row)
    if now and not was:
        mastery.record_event(db, row.topic_id, row.level, learned_as)
        scheduler.ensure_unit(db, row.topic_id, row.level)
    elif was and not now:
        mastery.record_event(db, row.topic_id, row.level, "lost")
        scheduler.drop_unit(db, row.topic_id, row.level)
