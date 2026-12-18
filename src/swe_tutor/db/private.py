"""What quotes a private codebase stays on this Mac.

The Mac's database is the shared Supabase Postgres (docs/PHONE.md), so anything stored in it
leaves the machine. For a codebase marked private (`Repo.private`, engine/codebase.py), everything
that could quote its code is kept instead in a local SQLite file, `data/repos/<slug>/private.db`:
the breakdown, question and lesson text, your answers, the marker's feedback, tutor chats, notes,
kept tutor answers ("Add to the lesson") and explanations. The shared rows keep only ids,
references, hashes, scores and timings.

It's enforced in one place, here, at the ORM, so no code path can write private content to the
shared database by accident:

- before every flush, a guarded row that belongs to a private repo has its content written to the
  local store and replaced by a placeholder naming where it went (`{"private": slug, "ref": ...}`
  in JSON, `[private:<slug>:<ref>]` in text);
- after the flush, and whenever such a row is loaded, its content is filled back in with
  `set_committed_value`, which never counts as a change, so it's never flushed back.

On the phone's deployment there's no local store: a private row stays its placeholder (the phone
never serves codebase questions anyway), and writing one raises rather than leaking it.
"""

import json
import re
import sqlite3
import threading
import uuid
from pathlib import Path
from typing import Any

from sqlalchemy import event, inspect, select
from sqlalchemy.orm import Session, attributes
from sqlalchemy.orm.attributes import set_committed_value

REPO_TRACK_PREFIX = "repo-"
# Fields of a private question's data that stay in the shared database: ids the app queries by,
# never text that could quote the code (not even its key concept, which may name a function).
ITEM_KEEP = ("private", "ref", "import_key", "lesson_id", "part", "retest_of", "sha", "mode")
_TEXT_MARK = re.compile(r"^\[private:([a-z0-9-]+):([A-Za-z0-9:_.-]+)\]$")


class PrivateStoreUnavailable(RuntimeError):
    """A private repo's content was about to be saved where there's no local store (the phone)."""


class LocalStore:
    """A key-value store in one SQLite file, shared by every thread (one connection, one lock)."""

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False, timeout=30)
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("CREATE TABLE IF NOT EXISTS content (ref TEXT PRIMARY KEY, value TEXT NOT NULL)")
        self._conn.commit()

    def get(self, ref: str) -> Any | None:
        with self._lock:
            row = self._conn.execute("SELECT value FROM content WHERE ref = ?", (ref,)).fetchone()
        return json.loads(row[0]) if row else None

    def put(self, ref: str, value: Any) -> None:
        with self._lock:
            self._conn.execute("INSERT OR REPLACE INTO content (ref, value) VALUES (?, ?)", (ref, json.dumps(value)))
            self._conn.commit()

    def refs(self) -> list[str]:
        with self._lock:
            return [r[0] for r in self._conn.execute("SELECT ref FROM content")]

    def close(self) -> None:
        with self._lock:
            self._conn.close()


_stores: dict[Path, LocalStore] = {}
_stores_lock = threading.Lock()


def store_path(slug: str) -> Path | None:
    """The local store's file for a repo; None on the phone's deployment (it has no local disk)."""
    from swe_tutor.config import get_settings

    settings = get_settings()
    if settings.mode == "cloud":
        return None
    return settings.repos_dir / slug / "private.db"


def store_for(slug: str) -> LocalStore | None:
    path = store_path(slug)
    if path is None:
        return None
    with _stores_lock:
        if path not in _stores:
            _stores[path] = LocalStore(path)
        return _stores[path]


def reset_stores() -> None:
    """Close every open store (tests: each has its own data folder)."""
    with _stores_lock:
        for s in _stores.values():
            s.close()
        _stores.clear()


def _new_ref(prefix: str) -> str:
    return f"{prefix}:{uuid.uuid4().hex}"


def text_marker(slug: str, ref: str) -> str:
    return f"[private:{slug}:{ref}]"


def parse_text_marker(text: Any) -> tuple[str, str] | None:
    m = _TEXT_MARK.match(text) if isinstance(text, str) else None
    return (m.group(1), m.group(2)) if m else None


# ---------------------------------------------------------------- which rows are private


def _private_repo(session: Session, slug: str) -> bool:
    from swe_tutor.db.models import Repo

    with session.no_autoflush:
        for obj in session.identity_map.values():
            if isinstance(obj, Repo) and obj.slug == slug:
                return bool(obj.private)
        return bool(session.execute(select(Repo.private).where(Repo.slug == slug)).scalar())


def _topic_slug(session: Session, topic_id: str | None) -> str | None:
    """The private repo a topic belongs to, if any."""
    from swe_tutor.db.models import Topic

    if not topic_id:
        return None
    with session.no_autoflush:
        topic = session.get(Topic, topic_id)
    if topic is None or not topic.track_id.startswith(REPO_TRACK_PREFIX):
        return None
    slug = topic.track_id[len(REPO_TRACK_PREFIX):]
    return slug if _private_repo(session, slug) else None


def _item_slug(session: Session, item_id: int | None) -> str | None:
    from swe_tutor.db.models import Item

    if not item_id:
        return None
    with session.no_autoflush:
        item = session.get(Item, item_id)
    return (item.data or {}).get("private") if item is not None else None


def _thread_slug(session: Session, thread: str) -> str | None:
    kind, _, rest = (thread or "").partition(":")
    if kind == "item" and rest.isdigit():
        return _item_slug(session, int(rest))
    if kind == "topic":
        return _topic_slug(session, rest)
    return None


# ---------------------------------------------------------------- the guarded tables
#
# Each guard says, for a row: which repo it's private to (None: not private), how to strip it to a
# placeholder (returning the content to keep locally), and how to fill it back in from that content.


class _Guard:
    fields: tuple[str, ...] = ()

    def slug(self, session: Session, obj: Any) -> str | None:
        raise NotImplementedError

    def loaded_ref(self, obj: Any) -> tuple[str, str] | None:
        raise NotImplementedError

    def strip(self, obj: Any, slug: str) -> tuple[str, dict[str, Any], dict[str, Any]]:
        """(ref, content to keep locally, placeholder values for the shared row)."""
        raise NotImplementedError


class _JsonGuard(_Guard):
    """Rows whose JSON field carries the marker ({"private": slug, "ref": ...})."""

    marker_field = ""
    prefix = ""

    def loaded_ref(self, obj: Any) -> tuple[str, str] | None:
        v = getattr(obj, self.marker_field) or {}
        return (v["private"], v["ref"]) if isinstance(v, dict) and v.get("private") and v.get("ref") else None

    def ref_of(self, obj: Any) -> str:
        v = getattr(obj, self.marker_field) or {}
        return v.get("ref") if isinstance(v, dict) and v.get("ref") else _new_ref(self.prefix)


class _ItemGuard(_JsonGuard):
    fields = ("prompt", "data")
    marker_field = "data"
    prefix = "item"

    def slug(self, session: Session, obj: Any) -> str | None:
        return (obj.data or {}).get("private")

    def strip(self, obj: Any, slug: str):
        data = dict(obj.data or {})
        ref = data.get("ref") or (f"item:{data['import_key']}" if data.get("import_key") else _new_ref("item"))
        data.update(private=slug, ref=ref)
        return ref, {"prompt": obj.prompt, "data": data}, {
            "prompt": "", "data": {k: data[k] for k in ITEM_KEEP if k in data}}


class _LessonGuard(_JsonGuard):
    fields = ("content",)
    marker_field = "content"
    prefix = "lesson"

    def slug(self, session: Session, obj: Any) -> str | None:
        return (obj.content or {}).get("private") or _topic_slug(session, obj.topic_id)

    def strip(self, obj: Any, slug: str):
        ref = self.ref_of(obj)
        content = {**(obj.content or {}), "private": slug, "ref": ref}
        return ref, {"content": content}, {"content": {"private": slug, "ref": ref}}


class _LessonHelpGuard(_JsonGuard):
    fields = ("content", "focus")
    marker_field = "content"
    prefix = "lesson_help"

    def slug(self, session: Session, obj: Any) -> str | None:
        return (obj.content or {}).get("private") or _topic_slug(session, obj.topic_id)

    def strip(self, obj: Any, slug: str):
        ref = self.ref_of(obj)
        content = {**(obj.content or {}), "private": slug, "ref": ref}
        return ref, {"content": content, "focus": obj.focus}, {"content": {"private": slug, "ref": ref}, "focus": ""}


class _AttemptGuard(_JsonGuard):

    fields = ("response", "feedback")
    marker_field = "response"
    prefix = "attempt"

    def slug(self, session: Session, obj: Any) -> str | None:
        return (obj.response or {}).get("private") or _item_slug(session, obj.item_id)

    def strip(self, obj: Any, slug: str):
        ref = self.ref_of(obj)
        feedback = dict(obj.feedback or {})
        keep = {"private": slug, "ref": ref}
        return ref, {"response": {**(obj.response or {}), **keep}, "feedback": feedback}, {
            "response": keep, "feedback": {**keep, **({"verdict": feedback["verdict"]} if "verdict" in feedback else {})}}


class _TextGuard(_Guard):
    """Rows whose text field becomes the marker `[private:<slug>:<ref>]`."""

    text_field = ""
    prefix = ""
    json_fields: tuple[str, ...] = ()
    empty: dict[str, Any] = {}

    def loaded_ref(self, obj: Any) -> tuple[str, str] | None:
        return parse_text_marker(getattr(obj, self.text_field))

    def strip(self, obj: Any, slug: str):
        known = parse_text_marker(getattr(obj, self.text_field))
        ref = known[1] if known else _new_ref(self.prefix)
        content = {f: getattr(obj, f) for f in self.fields}
        return ref, content, {self.text_field: text_marker(slug, ref), **self.empty}


class _ChatGuard(_TextGuard):
    fields = ("content",)
    text_field = "content"
    prefix = "chat"

    def slug(self, session: Session, obj: Any) -> str | None:
        known = parse_text_marker(obj.content)
        return known[0] if known else _thread_slug(session, obj.thread)


class _NoteGuard(_TextGuard):
    fields = ("text", "check")
    text_field = "text"
    prefix = "note"
    empty = {"check": None}

    def slug(self, session: Session, obj: Any) -> str | None:
        known = parse_text_marker(obj.text)
        return known[0] if known else (_item_slug(session, obj.item_id) or _topic_slug(session, obj.topic_id))


class _ClarificationGuard(_TextGuard):
    fields = ("question", "answer")
    text_field = "answer"
    prefix = "clarification"
    empty = {"question": ""}

    def slug(self, session: Session, obj: Any) -> str | None:
        known = parse_text_marker(obj.answer)
        return known[0] if known else _topic_slug(session, obj.topic_id)


class _ExplanationGuard(_TextGuard):
    fields = ("text", "feedback")
    text_field = "text"
    prefix = "explanation"
    empty = {"feedback": {}}

    def slug(self, session: Session, obj: Any) -> str | None:
        known = parse_text_marker(obj.text)
        return known[0] if known else _topic_slug(session, obj.topic_id)


class _RepoGuard(_Guard):
    """A private repo's breakdown (Repo.profile) lives in its own store."""

    fields = ("profile",)

    def slug(self, session: Session, obj: Any) -> str | None:
        return obj.slug if obj.private else None

    def loaded_ref(self, obj: Any) -> tuple[str, str] | None:
        v = obj.profile or {}
        return (v["private"], v["ref"]) if obj.private and v.get("private") and v.get("ref") else None

    def strip(self, obj: Any, slug: str):
        profile = {k: v for k, v in (obj.profile or {}).items() if k not in ("private", "ref")}
        return "breakdown", {"profile": profile}, {"profile": {"private": slug, "ref": "breakdown"}}


def _guards() -> dict[type, _Guard]:
    from swe_tutor.db.models import (
        Attempt,
        ChatMessage,
        Clarification,
        Explanation,
        Item,
        LearnerNote,
        Lesson,
        LessonHelp,
        Repo,
    )

    return {Item: _ItemGuard(), Lesson: _LessonGuard(), Attempt: _AttemptGuard(), ChatMessage: _ChatGuard(),
            LearnerNote: _NoteGuard(), Clarification: _ClarificationGuard(), Explanation: _ExplanationGuard(),
            LessonHelp: _LessonHelpGuard(), Repo: _RepoGuard()}



_GUARDS: dict[type, _Guard] = {}


def _changed(obj: Any, fields: tuple[str, ...]) -> bool:
    return any(attributes.get_history(obj, f).has_changes() for f in fields)


def _before_flush(session: Session, _ctx, _instances) -> None:
    restore = session.info.setdefault("private_restore", [])
    for obj in list(session.new) + list(session.dirty):
        guard = _GUARDS.get(type(obj))
        if guard is None or not (obj in session.new or _changed(obj, guard.fields)):
            continue
        slug = guard.slug(session, obj)
        if not slug:
            continue
        store = store_for(slug)
        if store is None:
            raise PrivateStoreUnavailable(f"{type(obj).__name__} of private repo '{slug}': no local store here")
        ref, content, placeholder = guard.strip(obj, slug)
        store.put(ref, content)
        for field, value in placeholder.items():
            setattr(obj, field, value)
        restore.append((obj, content))


def _after_flush(session: Session, _ctx) -> None:
    for obj, content in session.info.pop("private_restore", []):
        for field, value in content.items():
            set_committed_value(obj, field, value)


def _fill(obj: Any, *_args) -> None:
    guard = _GUARDS.get(type(obj))
    if guard is None:
        return
    # A row read with only some columns (load_only): reading its marker here would load it, row by
    # row. Its content is filled in when the marker loads (that's a refresh, which comes here too).
    marker = getattr(guard, "marker_field", "") or getattr(guard, "text_field", "")
    if marker and marker in inspect(obj).unloaded:
        return
    found = guard.loaded_ref(obj)
    if not found:
        return
    store = store_for(found[0])
    content = store.get(found[1]) if store is not None else None
    if content is None:
        return  # not on this machine: the placeholder stays
    for field, value in content.items():
        set_committed_value(obj, field, value)


def fill(obj: Any) -> None:
    """Put a private row's content back, for a row whose fields were set from a plain query."""
    _fill(obj)


_installed = False


def install() -> None:
    """Register the guard (once per process; db.base.init_engine calls it)."""
    global _installed
    if _installed:
        return
    _GUARDS.update(_guards())
    event.listen(Session, "before_flush", _before_flush)
    event.listen(Session, "after_flush_postexec", _after_flush)
    for cls in _GUARDS:
        event.listen(cls, "load", _fill)
        event.listen(cls, "refresh", _fill)
    _installed = True


def is_private_placeholder(value: Any) -> bool:
    """A field still holding its placeholder (its content isn't on this machine)."""
    if isinstance(value, dict):
        return bool(value.get("private") and value.get("ref")) and len(value) <= len(ITEM_KEEP)
    return parse_text_marker(value) is not None
