"""Recurring misconceptions: a wrong idea you keep coming back to gets checked until it's fixed.

Marking writes the misconceptions an answer shows into its feedback. After a session they're read
here (all answers since the last read, so the phone's sessions are picked up by the Mac's next
one): the same idea in other words is merged into one row (Claude decides, llm/misconception_match.py),
a new idea is kept as it is. From its second time an idea gets its own spaced checks: a re-test of
the latest answer that showed it, whose question is written to test that misconception
(generate.retest_request). A right check moves the next one further out; two right in a row count
it as fixed; a miss starts again. Seen again after being fixed, it's reopened.

Re-testing a corrected error is what makes the correction stick (Metcalfe, 2017), and an error
that comes back after feedback is the kind most worth re-testing over spaced intervals.
Codebase and interview answers are left out (a private codebase's code must never be stored here).
"""

import logging
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Misconception
from swe_tutor.engine import mastery, scheduler
from swe_tutor.engine.graph import Graph
from swe_tutor.llm.client import LLMError

log = logging.getLogger(__name__)

CHECK_GAPS = (timedelta(days=1), timedelta(days=3))  # after a miss (or its second sighting), then after a right check
RIGHTS_TO_FIX = 2
MAX_CHECKS = 2  # in one daily session
CHUNK = 50  # answers read per step of a catch-up


def _wrong_ideas(a: Attempt, graph: Graph) -> list[str]:
    item = a.item
    if a.score >= mastery.CORRECT_SCORE or a.discounted or item.repo_id is not None or item.application_id is not None:
        return []
    if item.topic_id not in graph.topics:
        return []
    return [t.strip() for t in (a.feedback or {}).get("misconceptions") or [] if isinstance(t, str) and t.strip()]


def _seen(row: Misconception, a: Attempt) -> None:
    now = scheduler.now_utc()
    row.count += 1
    row.last_seen, row.last_attempt_id = now, a.id
    if row.fixed_at is not None:  # back again: reopened
        row.fixed_at, row.rights, row.due = None, 0, now + CHECK_GAPS[0]
    elif row.due is None:
        row.due = now + CHECK_GAPS[0]


def record(db: Session, graph: Graph, attempts: list[Attempt]) -> None:
    """Keep the wrong ideas these answers show, merging repeats. One Claude call per topic, and none
    for a topic with nothing kept yet. If Claude can't be asked, that topic's ideas are skipped (never
    kept as duplicates)."""
    from swe_tutor.llm import misconception_match

    by_topic: dict[str, list[tuple[Attempt, str]]] = {}
    for a in sorted(attempts, key=lambda a: a.id):
        for text in _wrong_ideas(a, graph):
            by_topic.setdefault(a.item.topic_id, []).append((a, text))
    for topic_id, found in by_topic.items():
        kept = list(
            db.scalars(select(Misconception).where(Misconception.topic_id == topic_id).order_by(Misconception.id))
        )
        if kept:
            try:
                matches = misconception_match.match(
                    graph.topics[topic_id].name, [(m.id, m.text) for m in kept], [t for _, t in found]
                )
            except LLMError as e:
                log.info("misconceptions on %s not read: %s", topic_id, e)
                continue
        else:
            matches = [misconception_match.Match() for _ in found]
        by_id = {m.id: m for m in kept}
        rows: list[Misconception | None] = []
        for (a, text), m in zip(found, matches, strict=True):
            row = (
                by_id.get(m.existing)
                if m.existing is not None
                else (rows[m.earlier] if m.earlier is not None and m.earlier < len(rows) else None)
            )
            if row is not None:
                _seen(row, a)
            else:
                row = Misconception(
                    topic_id=topic_id,
                    level=a.item.level,
                    text=text,
                    count=1,
                    last_attempt_id=a.id,
                    first_seen=scheduler.now_utc(),
                    last_seen=scheduler.now_utc(),
                    rights=0,
                )
                db.add(row)
            rows.append(row)
        db.flush()


def record_pending(db: Session, graph: Graph, commit: bool = False) -> int:
    """Read every answer since the last read (the setting `misconceptions_through`), CHUNK at a time.
    commit: commit before each chunk's Claude calls (a background job: never hold a write lock while
    Claude answers). Returns how many answers were read."""
    from swe_tutor.db.settings_store import get_setting, set_setting

    read = 0
    while True:
        through = get_setting(db, "misconceptions_through") or 0
        chunk = list(db.scalars(select(Attempt).where(Attempt.id > through).order_by(Attempt.id).limit(CHUNK)))
        if not chunk:
            return read
        if commit:
            db.commit()
        record(db, graph, chunk)
        set_setting(db, "misconceptions_through", chunk[-1].id)
        db.flush()
        if commit:
            db.commit()
        read += len(chunk)


def record_later() -> None:
    """Queue reading new answers' misconceptions (a preparation worker; tests drain it by hand)."""
    from swe_tutor.engine import prepare

    prepare.preparer.submit(("misconceptions",), _record_job, prepare.PRIORITY_PLANNED)


def _record_job() -> None:
    from swe_tutor.db.base import session_scope
    from swe_tutor.engine.graph import load_graph

    with session_scope() as db:
        record_pending(db, load_graph(db), commit=True)


def check_steps(db: Session, graph: Graph, retested: set[int]) -> list[dict]:
    """Up to MAX_CHECKS due checks, oldest due first: re-tests of the latest answer that showed each
    misconception. `retested`: answers already re-tested in this plan (a follow-up), left out."""
    now = scheduler.now_utc()
    steps = []
    for row in db.scalars(
        select(Misconception)
        .where(Misconception.due.is_not(None), Misconception.fixed_at.is_(None))
        .order_by(Misconception.due, Misconception.id)
    ):
        if scheduler._as_utc(row.due) > now or row.topic_id not in graph.topics or row.last_attempt_id in retested:
            continue
        steps.append(
            {
                "type": "retest",
                "topic_id": row.topic_id,
                "level": row.level,
                "of": row.last_attempt_id,
                "reason": "misconception",
                "misconception": row.id,
            }
        )
        retested.add(row.last_attempt_id)
        if len(steps) == MAX_CHECKS:
            break
    return steps


def record_check(db: Session, misconception_id: int, score: float) -> None:
    """A check answered: right moves the next one further out (fixed after RIGHTS_TO_FIX in a row);
    a miss starts again a day later."""
    row = db.get(Misconception, misconception_id)
    if row is None or row.fixed_at is not None:
        return
    now = scheduler.now_utc()
    if score >= mastery.CORRECT_SCORE:
        row.rights += 1
        if row.rights >= RIGHTS_TO_FIX:
            row.fixed_at, row.due = now, None
        else:
            row.due = now + CHECK_GAPS[min(row.rights, len(CHECK_GAPS) - 1)]
    else:
        row.rights, row.due = 0, now + CHECK_GAPS[0]
    db.flush()

