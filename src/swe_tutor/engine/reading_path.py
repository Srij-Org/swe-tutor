"""The reading path (Practice → Codebases): eight chapters of 500 Lines or Less, then one real
repository chosen later. A chapter is a codebase-profile run of one folder. The code is 2015
Python, so the import refuses git history and change tasks (no test env on 3.13)."""

from __future__ import annotations

from functools import lru_cache
from typing import Any

import yaml

from swe_tutor.config import PROJECT_ROOT

PATH = PROJECT_ROOT / "curriculum" / "reading-path.yaml"
# What a chapter is studied as. Navigate is finding your way and what a change would touch.
MODES = ("breakdown", "concepts", "mastery", "navigate", "defend", "critique")
# Git history and explaining code you wrote yourself don't fit a 2015 book chapter.
BANNED_MODES = frozenset({"history", "authorship"})
# change tasks, and the history questions (repo_import.HISTORY_KINDS): why a commit, what reverting
# it breaks, how something evolved.
BANNED_KINDS = frozenset({"change", "commit_why", "revert_impact", "evolution"})
PREFIX = "500lines-"


@lru_cache(maxsize=1)
def _raw() -> dict[str, Any]:
    return yaml.safe_load(PATH.read_text(encoding="utf-8")) or {}


def chapter_id(raw: Any) -> str | None:
    text = str(raw or "").strip()
    return text or None


def known_ids() -> set[str]:
    return {str(c.get("id")) for c in _raw().get("chapters") or [] if isinstance(c, dict)}


def command(chapter: str) -> str:
    """What to say to Claude Code, in this project, to profile one chapter."""
    return f"/codebase-profile reading {chapter}"


def problems(raw: Any, modes: list[str], profile: dict[str, Any], questions: list[dict[str, Any]]) -> list[str]:
    """Why a profile can't be a reading chapter, or [] when it isn't one or it's within the limits."""
    cid = chapter_id(raw)
    if cid is None:
        return []
    if cid not in known_ids():
        return [f"'{cid}' isn't a chapter in curriculum/reading-path.yaml"]
    msgs: list[str] = []
    banned = [m for m in modes if m in BANNED_MODES]
    if banned:
        msgs.append("Git history and Own every line stay off: a chapter is read, traced and defended")
    if profile.get("history"):
        msgs.append("leave history out: a chapter has no git history to replay")
    if profile.get("tests"):
        msgs.append("leave tests out: 2015 Python has no test env here, so there is no change task to run")
    for q in questions:
        if not isinstance(q, dict):
            continue
        kind, mode = str(q.get("kind") or ""), str(q.get("mode") or "")
        if kind in BANNED_KINDS or mode in BANNED_MODES:
            key = q.get("import_key") or "?"
            msgs.append(f"question {key} is a change or a history question: a chapter is read, not edited")
    return msgs


def banned_for(state: dict[str, Any] | None) -> frozenset[str]:
    """Modes a repo that came from the reading path can't be switched on to."""
    return BANNED_MODES if (state or {}).get("reading") else frozenset()


def listing(
    names: dict[str, str], summaries: list[dict[str, Any]], states: dict[int, dict[str, Any]]
) -> dict[str, Any]:
    """The path for the Codebases page. `summaries` are codebase.summary rows; `states` are the
    repos' state by id. A chapter matches `state["reading"]`, or a slug `500lines-<id>`."""
    found: dict[str, tuple[str, str]] = {}
    for s in summaries:
        if s.get("status") != "active":
            continue
        state = states.get(s["id"]) or {}
        cid = chapter_id(state.get("reading"))
        if cid is None and str(s.get("slug") or "").startswith(PREFIX):
            cid = str(s["slug"])[len(PREFIX) :]
        if cid is None or cid in found:
            continue
        topics = (s.get("progress") or {}).get("topics") or {}
        status = "done" if topics.get("total") and topics.get("done", 0) >= topics["total"] else "reading"
        found[cid] = (status, str(s["slug"]))
    opened = False
    chapters = []
    for raw in _raw().get("chapters") or []:
        if not isinstance(raw, dict):
            continue
        cid = str(raw.get("id") or "")
        hit = found.get(cid)
        if hit is not None:
            status, slug = hit
            if status == "reading":
                opened = True
            cmd = f"/codebase-profile update {slug}" if status == "reading" else None
        elif not opened:
            status, slug, cmd, opened = "next", None, command(cid), True
        else:
            status, slug, cmd = "waiting", None, command(cid)
        chapters.append(_chapter(raw, names, status, slug, cmd))
    later = _raw().get("later") or {}
    chapters.append(
        {
            "id": "later",
            "title": str(later.get("title") or "One real repository"),
            "author": "",
            "folder": "",
            "weeks": 0,
            "why": str(later.get("why") or ""),
            "topics": [],
            "command": None,
            "status": "later",
            "slug": None,
        }
    )
    return {"book": str(_raw().get("book") or ""), "url": str(_raw().get("url") or ""), "chapters": chapters}


def _chapter(
    raw: dict[str, Any], names: dict[str, str], status: str, slug: str | None, cmd: str | None
) -> dict[str, Any]:
    topics = [str(t) for t in raw.get("topics") or []]
    return {
        "id": str(raw.get("id") or ""),
        "title": str(raw.get("title") or ""),
        "author": str(raw.get("author") or ""),
        "folder": str(raw.get("folder") or ""),
        "weeks": int(raw.get("weeks") or 0),
        "why": str(raw.get("why") or ""),
        "topics": [{"id": t, "name": names.get(t, t)} for t in topics],
        "command": cmd,
        "status": status,
        "slug": slug,
    }
