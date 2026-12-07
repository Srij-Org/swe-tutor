"""Moving a vault into a folder per subject, once (VAULT_VERSION 18).

Before subjects had spaces of their own, the vault's folders (Topics, Lessons, ...) and notes
(00 Dashboard, Mistakes, ...) were at its root, for every subject together. Now each subject has a
folder named for it (notes.subject_folder). This moves each note into its subject's folder, found from
the id the tutor wrote in it (a topic, track, concept or lesson's track); everything else, day logs,
projects, interviews, codebases and anything you added to those folders, was software engineering's.
Your text moves with the notes, and links that named an old place by its path ("[[Tracks/Maths]]",
"[[Mistakes]]") are pointed at the new one. The vault's history (git) is committed before and after.
"""

import logging
import os
import re
from pathlib import Path

import frontmatter
import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.subjects import SWE_ID
from swe_tutor.db.models import Topic, Track
from swe_tutor.vault.writer import FOLDERS, Vault, _atomic_write, _is_tutor_tag, rebuild, record_error

log = logging.getLogger(__name__)

# Notes every subject now has its own of: the old ones (your text in them) become software engineering's.
ROOT_NOTES = ("00 Dashboard.md", "Mistakes.md", "Resources.md", "Curriculum map.canvas")
# The tutor's views, rewritten in each subject's folder: the old ones go to Obsidian's trash.
OLD_BASES = ("Study.base", "Lessons.base")
# [[target, up to its alias or heading; in a table the alias's pipe is escaped ("\\|"), so a
# backslash ends the target too.
_LINK = re.compile(r"(!?\[\[)([^\]|#\\\n]+)")


def legacy(vault: Vault) -> bool:
    """Whether the vault still has notes at its root from before subjects had folders."""
    return any(vault.path(f).is_dir() for f in FOLDERS) or any(vault.path(n).exists() for n in ROOT_NOTES + OLD_BASES)


def _meta(path: Path) -> dict:
    if path.suffix != ".md":
        return {}
    try:
        return frontmatter.load(path).metadata
    except (OSError, yaml.YAMLError, UnicodeDecodeError):
        return {}


def _subject_finder(db: Session):
    from swe_tutor.vault.notes import _concepts

    of_track = {tid: sid or SWE_ID for tid, sid in db.execute(select(Track.id, Track.subject_id))}
    of_topic = {tid: of_track.get(track, SWE_ID) for tid, track in db.execute(select(Topic.id, Topic.track_id))}
    of_concept = {c.id: c.subject for c in _concepts()[0]}

    def find(path: Path) -> str:
        meta = _meta(path)
        if (tid := meta.get("tutor_id")) in of_topic:
            return of_topic[tid]
        if (track := meta.get("tutor_track")) in of_track:
            return of_track[track]
        if (cid := meta.get("concept_id")) in of_concept:
            return of_concept[cid]
        for tag in meta.get("tags") or []:  # a lesson: tagged with its track
            if str(tag).startswith("track/") and str(tag)[6:] in of_track:
                return of_track[str(tag)[6:]]
        return SWE_ID

    return find


def _yours(path: Path) -> bool:
    """Whether a note holds anything you wrote (text outside the tutor's blocks, or tags of your own)."""
    if path.suffix != ".md":
        return True
    try:
        post = frontmatter.load(path)
    except (OSError, yaml.YAMLError, UnicodeDecodeError):
        return True
    return bool(rebuild(post.content, "").strip()) or any(not _is_tutor_tag(str(t)) for t in post.get("tags") or [])


def _move(source: Path, target: Path) -> bool:
    """Move one file. A note the tutor already wrote in the new place (a sync that got there first)
    gives way: it has nothing of yours. One you wrote in is never replaced: the old one stays put."""
    if target.exists() and _yours(target):
        log.warning("vault: %s already exists; %s left where it was", target, source)
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    os.replace(source, target)
    return True


def _drop_empty(folder: Path) -> None:
    for sub in sorted((p for p in folder.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
        if not any(sub.iterdir()):
            sub.rmdir()
    if folder.is_dir() and not any(folder.iterdir()):
        folder.rmdir()


def _relink(vault: Vault, moved: dict[str, str]) -> None:
    """Point links that named a moved note by its old path at its new one, in every note."""

    def fix(m: re.Match) -> str:
        target = m.group(2).strip()
        new = moved.get(target) or moved.get(target.removesuffix(".md"))
        return m.group(1) + new if new else m.group(0)

    for note in vault.root.rglob("*.md"):
        if any(part.startswith(".") for part in note.relative_to(vault.root).parts):
            continue  # .obsidian, .trash
        text = note.read_text(encoding="utf-8")
        if "[[" in text and (fixed := _LINK.sub(fix, text)) != text:
            _atomic_write(note, fixed)


def move_into_subject_folders(db: Session, vault: Vault) -> int:
    """Move the old layout's notes into their subjects' folders. Returns how many moved (0 when the
    vault has none left at its root: nearly always, so it's cheap to call before every sync)."""
    if not legacy(vault):
        return 0
    from swe_tutor.vault.notes import subject_folder

    vault.commit("tutor: before moving notes into a folder per subject")
    find = _subject_finder(db)
    moved: dict[str, str] = {}  # old path -> new, without .md (as links write them)
    try:
        for folder in FOLDERS:
            source = vault.path(folder)
            if not source.is_dir():
                continue
            for path in sorted(p for p in source.rglob("*") if p.is_file()):
                rel = path.relative_to(vault.root).as_posix()
                target = f"{subject_folder(find(path))}/{rel}"
                if _move(path, vault.path(target)):
                    moved[rel.removesuffix(".md")] = target.removesuffix(".md")
            _drop_empty(source)
        for name in ROOT_NOTES:
            if vault.path(name).exists():
                target = f"{subject_folder(SWE_ID)}/{name}"
                if _move(vault.path(name), vault.path(target)):
                    moved[name.removesuffix(".md")] = target.removesuffix(".md")
        for name in OLD_BASES:
            if vault.path(name).exists():
                moved[name] = f"{subject_folder(SWE_ID)}/{name}"  # rewritten there by the next sync
                trash = vault.root / ".trash" / name
                if trash.exists():
                    trash = trash.with_stem(f"{trash.stem} (before subject folders)")
                _move(vault.path(name), trash)
        _relink(vault, moved)
    except OSError as e:
        record_error(e)
        return len(moved)
    vault.commit("tutor: notes moved into a folder per subject")
    log.info("vault: %d notes moved into subject folders", len(moved))
    return len(moved)
