"""Obsidian Bases: live, sortable views over the properties the tutor writes on each note.

Bases is built into Obsidian (no plugin): a `.base` file is YAML naming filters, formulas and
views (table, cards, list, kanban). Topic notes carry status, depth, last studied, next review,
open mistakes and recent accuracy; lesson notes their topic, level, track and skills. These
files are the tutor's: rewritten when BASES_VERSION changes, so edit a copy to make your own.

Views are embedded elsewhere with `![[Study.base#View name]]`; inside an embed, `this` is the
note doing the embedding (a track note shows its own topics). `This topic.base` is for the
right sidebar, where `this` is whichever note is open.

Each subject's folder has its own Study and Lessons views, over its own notes; `This topic.base`
is one, at the vault's root, for every subject.
"""

from typing import Any

import yaml

from swe_tutor.vault.writer import Vault

# 3: a Study and a Lessons view in each subject's folder. 4: how many topics each one unlocks.
BASES_VERSION = 4
MARKER = ".swe-tutor-bases-version"


def _in(folder: str, sub: str) -> str:
    return f'file.inFolder("{folder}/{sub}")'


_TOPIC_FORMULAS = {
    "depth": 'edge + " of " + target_level',
    "right": 'if(right_recent, (right_recent * 100).round() + "%", "")',
    "review_in": 'if(next_review, (date(next_review) - today()).days.round(0), "")',
}
_TOPIC_PROPERTIES = {
    "file.name": {"displayName": "Topic"},
    "track": {"displayName": "Track"},
    "status": {"displayName": "Status"},
    "formula.depth": {"displayName": "Depth"},
    "last_studied": {"displayName": "Last studied"},
    "next_review": {"displayName": "Next review"},
    "formula.review_in": {"displayName": "Review in (days)"},
    "open_mistakes": {"displayName": "To fix"},
    "unlocks": {"displayName": "Unlocks"},
    "formula.right": {"displayName": "Right lately"},
}


def _sort(prop: str, direction: str = "ASC") -> list[dict[str, str]]:
    return [{"property": prop, "direction": direction}]


STUDY: dict[str, Any] = {
    "formulas": _TOPIC_FORMULAS,
    "properties": _TOPIC_PROPERTIES,
    "views": [
        {"type": "table", "name": "Continue", "filters": {"and": ['status == "learning"']},
         "order": ["file.name", "track", "formula.depth", "last_studied", "formula.right", "open_mistakes"],
         "sort": _sort("last_studied", "DESC")},
        {"type": "table", "name": "Due for review",
         "filters": {"and": ['date(next_review) <= today() + "2d"']},
         "order": ["file.name", "track", "next_review", "formula.review_in", "formula.right"],
         "sort": _sort("next_review")},
        {"type": "table", "name": "Needs work", "filters": {"and": ["open_mistakes > 0"]},
         "order": ["file.name", "track", "open_mistakes", "formula.right", "last_studied"],
         "sort": _sort("open_mistakes", "DESC")},
        {"type": "table", "name": "By track", "filters": {"and": ['status != "not started"']},
         "groupBy": {"property": "track", "direction": "ASC"},
         "order": ["file.name", "status", "formula.depth", "unlocks", "last_studied", "formula.right"],
         "sort": _sort("file.name")},
        {"type": "kanban", "name": "Board", "filters": {"and": ['status != "not started"']},
         "groupBy": {"property": "status", "direction": "ASC"},
         "groupOrder": ["to learn", "learning", "at target"],
         "order": ["file.name", "formula.depth"]},
        # Embedded in each track note: `this` is the track note, which every topic in it links to.
        {"type": "table", "name": "This track", "filters": {"and": ["file.hasLink(this.file)"]},
         "order": ["file.name", "status", "formula.depth", "unlocks", "last_studied", "formula.right", "open_mistakes"],
         "sort": _sort("order")},
    ],
}

LESSONS_BASE: dict[str, Any] = {
    "properties": {"file.name": {"displayName": "Lesson"}, "topic": {"displayName": "Topic"},
                   "level": {"displayName": "Level"}, "track": {"displayName": "Track"},
                   "skills": {"displayName": "Skills"}, "created": {"displayName": "Written"}},
    "views": [
        # A list, not cards: lessons have no images, so cards were empty boxes.
        {"type": "list", "name": "Newest", "order": ["file.name", "skills", "created"], "sort": _sort("created", "DESC")},
        {"type": "table", "name": "By track", "groupBy": {"property": "track", "direction": "ASC"},
         "order": ["file.name", "topic", "level", "skills", "created"], "sort": _sort("file.name")},
    ],
}

# For the right sidebar: `this` is the note open in the main area (a topic, or a lesson).
THIS_TOPIC: dict[str, Any] = {
    "filters": {"and": ['file.hasTag("lesson")']},  # a lesson of any subject
    "properties": LESSONS_BASE["properties"],
    "views": [
        {"type": "list", "name": "Lessons on this topic",
         "filters": {"or": ["topic == this", "topic == this.topic"]},
         "order": ["file.name", "level", "skills"], "sort": _sort("level")},
    ],
}

ROOT_FILES = {"This topic.base": THIS_TOPIC}


def subject_files(folder: str) -> dict[str, dict[str, Any]]:
    """A subject's views, over the notes in its folder."""
    return {f"{folder}/Study.base": {"filters": {"and": [_in(folder, "Topics")]}, **STUDY},
            f"{folder}/Lessons.base": {"filters": {"and": [_in(folder, "Lessons")]}, **LESSONS_BASE}}


def render(spec: dict[str, Any]) -> str:
    return "# Written by Personal Tutor (vault/bases.py). Edit a copy: this file is replaced on updates.\n" + \
        yaml.safe_dump(spec, sort_keys=False, allow_unicode=True, width=120)


def write_bases(vault: Vault, folder: str | None = None) -> bool:
    """Write the base files once per BASES_VERSION: the shared ones at the root, or a subject's in
    its folder. Returns True when written."""
    marker = vault.path(f"{folder}/{MARKER}" if folder else MARKER)
    try:
        if int(marker.read_text(encoding="utf-8").strip()) >= BASES_VERSION:
            return False
    except (OSError, ValueError):
        pass
    for name, spec in (subject_files(folder) if folder else ROOT_FILES).items():
        vault.write_file(name, render(spec))
    try:
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(str(BASES_VERSION), encoding="utf-8", newline="\n")
    except OSError:
        return False
    return True
