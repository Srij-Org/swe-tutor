"""Common misconceptions about a subject's ideas (each subject's misconceptions.yaml), written by
hand like contrasts.yaml. Not the learner's own wrong ideas, which the grader notices as they come
(engine/misconceptions.py): these are the wrong beliefs most people bring to a topic.

Lessons open by naming and refuting the topic's misconceptions: text that states a misconception,
says it's wrong and explains why changes minds more than text that only explains the right idea
(Schroeder & Kucera, 2022), because the wrong and right ideas have to be active together for the
wrong one to be revised (Kendeou & O'Brien, 2014). Question writers use them for distractors and
two_tier reasons, so choosing the right answer means rejecting the belief.
"""

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

FILE = "misconceptions.yaml"


@dataclass(frozen=True)
class Misbelief:
    id: str
    topics: tuple[str, ...]
    belief: str  # the wrong idea, as someone holding it would say it
    why: str  # why it's wrong: the evidence against it
    correct: str  # what's true instead


def _read_file(path: Path) -> list[Misbelief]:
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return [
        Misbelief(
            id=str(m["id"]),
            topics=tuple(m.get("topics") or []),
            belief=str(m["belief"]).strip(),
            why=str(m.get("why", "")).strip(),
            correct=str(m.get("correct", "")).strip(),
        )
        for m in raw.get("misconceptions", [])
    ]


def _files(curriculum_dir: Path, data_dir: Path | None = None) -> list[Path]:
    from swe_tutor.curriculum import subjects

    return [
        folder / FILE for _, folder, _ in subjects.subject_dirs(curriculum_dir, data_dir) if (folder / FILE).exists()
    ]


def read(curriculum_dir: Path, data_dir: Path | None = None) -> list[Misbelief]:
    """Every subject's misconceptions (the learner's own subjects too, when `data_dir` is given)."""
    return [m for path in _files(curriculum_dir, data_dir) for m in _read_file(path)]


def problems(found: list[Misbelief], topic_ids: set[str]) -> list[str]:
    """What's wrong with them, if anything: an id used twice, no topic or an unknown one, or a
    missing explanation."""
    out, ids = [], set()
    for m in found:
        if m.id in ids:
            out.append(f"{m.id}: id used twice")
        ids.add(m.id)
        if not m.topics:
            out.append(f"{m.id}: names no topic")
        out += [f"{m.id}: unknown topic {t}" for t in m.topics if t not in topic_ids]
        if not (m.belief and m.why and m.correct):
            out.append(f"{m.id}: needs belief, why and correct")
    return out


@lru_cache(maxsize=4)
def _load(files: tuple[tuple[str, float], ...]) -> tuple[Misbelief, ...]:
    return tuple(m for path, _ in files for m in _read_file(Path(path)))


def all_of(curriculum_dir: Path | None = None) -> tuple[Misbelief, ...]:
    """Every subject's misconceptions, re-read when a file changes. Without a folder: the app's
    curriculum and the learner's own subjects."""
    data_dir = None
    if curriculum_dir is None:
        from swe_tutor.config import get_settings

        curriculum_dir, data_dir = get_settings().curriculum_dir, get_settings().data_dir
    return _load(tuple((str(f), f.stat().st_mtime) for f in _files(curriculum_dir, data_dir)))


def for_topic(topic_id: str, curriculum_dir: Path | None = None) -> list[Misbelief]:
    return [m for m in all_of(curriculum_dir) if topic_id in m.topics]
