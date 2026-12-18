"""Bring the vault up to date with what happened elsewhere (your phone), on the Mac.

Only the Mac writes the Obsidian vault; the phone's deployment changes the shared database. So
the Mac, when it starts and every ten minutes while it runs, rewrites the notes for whatever
changed on the phone since it last looked: topics answered in phone sessions or with notes edited,
their tracks and concepts, the mistakes list, the dashboard, and the study log of each phone
session that ended. The Mac's own answers and sessions aren't redone: it wrote their notes as they
happened, and redoing them reads megabytes from the shared database (Supabase meters it). A
watermark (setting vault_sync) remembers how far it got; ids come from the database's own counters,
so the two machines' clocks don't matter. Notes that come out the same aren't rewritten
(writer._unstamped), so this is cheap when nothing changed.
"""

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item, LearnerNote, ProgressEvent, ReviewLog, StudySession
from swe_tutor.db.settings_store import get_setting, set_setting

log = logging.getLogger(__name__)

# The phone's sessions: only it makes them (api/pocket.py).
PHONE = "pocket"

# Times (note edits, session ends) are re-checked this far back, for clocks a little apart.
OVERLAP = timedelta(minutes=5)


def _max_id(db: Session, model) -> int:
    return db.scalar(select(func.coalesce(func.max(model.id), 0)))


def _since(mark: dict[str, Any], key: str) -> datetime:
    return datetime.fromisoformat(mark[key]) - OVERLAP


def run(db: Session) -> dict[str, int]:
    """Rewrite the notes for changes since the last run. Returns what was written."""
    from swe_tutor.capabilities import caps
    from swe_tutor.engine import mastery
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.vault import notes

    if not caps()["vault"]:
        return {}
    now = datetime.now(UTC)
    current = {"attempt_id": _max_id(db, Attempt), "review_log_id": _max_id(db, ReviewLog),
               "progress_event_id": _max_id(db, ProgressEvent), "at": now.isoformat()}
    mark = get_setting(db, "vault_sync") or {}
    current["conflicts"] = _conflicts(db)
    if not mark:
        set_setting(db, "vault_sync", current)  # first run: the vault already shows everything up to now
        return {}

    # Reviews and levels learned come with an answer, so a phone answer brings its topic.
    topics = set(db.scalars(select(Item.topic_id).join(Attempt, Attempt.item_id == Item.id)
                            .join(StudySession, StudySession.id == Attempt.session_id)
                            .where(Attempt.id > mark["attempt_id"], StudySession.kind == PHONE)))
    # Times are re-checked OVERLAP back, so what the last run already did is skipped by id.
    edited = {(i, str(at)): t for i, t, at in db.execute(select(LearnerNote.id, LearnerNote.topic_id, LearnerNote.updated_at)
                                                       .where(LearnerNote.updated_at >= _since(mark, "at")))}
    current["notes"] = sorted(f"{i}@{at}" for i, at in edited)
    done = set(mark.get("notes", []))
    topics |= {t for (i, at), t in edited.items() if f"{i}@{at}" not in done}
    ended_ids = list(db.scalars(select(StudySession.id).where(StudySession.ended_at >= _since(mark, "at"),
                                                              StudySession.kind == PHONE)))
    current["sessions"] = ended_ids
    new_ids = [i for i in ended_ids if i not in set(mark.get("sessions", []))]
    ended = list(db.scalars(select(StudySession).where(StudySession.id.in_(new_ids)))) if new_ids else []
    if not topics and not ended:
        set_setting(db, "vault_sync", current)
        return {"topics": 0, "sessions": 0}

    graph = load_graph(db)
    topics = {t for t in topics if t in graph.topics}
    vault = notes.get_vault()
    edges = mastery.topic_edges(db)
    for topic_id in topics:
        notes.write_topic_note(db, graph, topic_id, vault)
    for track_id in {graph.topics[t].track_id for t in topics}:
        notes.write_track_note(db, graph, track_id, edges, vault)
    notes.write_concept_notes(db, graph, topics, vault)
    notes.write_mistakes_note(db, graph, vault)
    notes.write_curriculum_canvas(db, graph, vault)
    notes.write_dashboard(db, graph, edges, vault)
    for s in ended:
        notes.write_session_log(db, graph, s, vault)
    if get_setting(db, "vault_git_autocommit"):
        vault.commit(f"tutor: changes from elsewhere {now.astimezone():%Y-%m-%d %H:%M}")
    set_setting(db, "vault_sync", current)
    log.info("vault caught up: %d topics, %d sessions", len(topics), len(ended))
    return {"topics": len(topics), "sessions": len(ended)}


def _conflicts(db: Session) -> list[str]:
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.vault import conflicts, notes

    root = notes.get_vault().root
    # Without the list of real notes the scan finds at least every copy, so when it finds none
    # (nearly always) the topics needn't be fetched from the shared database every ten minutes.
    if not conflicts.scan(root):
        return []
    graph = load_graph(db)
    real = {notes.topic_rel(t) for t in graph.topics.values()}
    return conflicts.scan(root, real)


_caught_up = False


def run_now() -> dict[str, int]:
    """For the timer: its own database session; never fails the caller (the vault is a projection).
    In saver mode (db/meter.py), only once each time the app opens."""
    from swe_tutor.db import meter
    from swe_tutor.db.base import session_scope

    global _caught_up
    if _caught_up and meter.saving():
        return {}
    _caught_up = True
    try:
        with session_scope() as db:
            return run(db)
    except OSError as e:
        from swe_tutor.vault.writer import record_error

        record_error(e)
        return {}


def waiting(db: Session) -> dict[str, Any]:
    """For the phone's Settings: when the Mac last wrote the vault, and how many answers since."""
    mark = get_setting(db, "vault_sync") or {}
    if not mark:
        return {"last_synced_at": None, "answers_waiting": 0, "conflicts": []}
    return {"last_synced_at": mark.get("at"), "conflicts": mark.get("conflicts", []),
            "answers_waiting": db.scalar(select(func.count()).select_from(Attempt).where(
                Attempt.id > mark.get("attempt_id", 0)))}
