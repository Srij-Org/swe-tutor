"""What a subject brings with it when you start studying it: the ready-made practice of its pages
(LeetCode problems, interview practice) and its notes. A new install has neither until you choose a
subject that uses them. Called on every start, and when a subject is switched on. No model calls."""

import logging
import threading

from sqlalchemy.orm import Session

from swe_tutor.capabilities import cloud
from swe_tutor.config import get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.db.base import session_scope

log = logging.getLogger(__name__)

# Tests switch it off: the notes are written in a thread of their own.
WRITE_NOTES = True
_writing = threading.Lock()  # one full sync at a time: subjects can be switched on seconds apart


def features(db: Session) -> set[str]:
    """The features of every subject you study, whichever one a request is in."""
    return {f for sid in subjects.active(db) for f in subjects.find(sid, db).features}


def load_content(db: Session) -> None:
    """The practice the subjects you study use, brought up to date. What's already there stays when
    a subject is switched off: it's hidden, and your history with it kept."""
    from swe_tutor.engine import interview_import, leetcode, method_import
    from swe_tutor.engine.graph import load_graph

    settings, has = get_settings(), features(db)
    if "leetcode" in has:
        leetcode.load_problems(db, settings.curriculum_dir)
    if "interviews" not in has or cloud():
        return
    # The interview ladder's lessons and practice questions (curriculum/interview/), then your own
    # profiles. Each in a savepoint: a bad file loses only its own import, never the app's start.
    for name, load in (
        ("the interview ladder's content",
         lambda: method_import.import_on_start(db, load_graph(db), settings.curriculum_dir / "interview")),
        ("interview profiles", lambda: interview_import.import_on_start(db, load_graph(db), settings.interviews_dir)),
    ):
        try:
            with db.begin_nested():
                load()
        except Exception:
            log.exception("importing %s failed; nothing was changed", name)


def sync_notes() -> None:
    """Write every note of the subjects you study."""
    from swe_tutor.db import metrics
    from swe_tutor.vault.notes import sync_all

    try:
        with _writing, metrics.source("vault-sync"), session_scope() as db:
            counts = sync_all(db)
        log.info("vault synced: %s", counts)
    except Exception:
        log.exception("vault sync failed")


def write_notes() -> None:
    """A subject just switched on: write its notes in the background."""
    if WRITE_NOTES and not cloud() and get_settings().vault_sync_on_start:
        threading.Thread(target=sync_notes, name="vault-sync", daemon=True).start()
