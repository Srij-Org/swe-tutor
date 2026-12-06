"""Confusable ideas practised side by side (each subject's contrasts.yaml): the `contrast` question kind.

A pair has an anchor topic its questions belong to, the topics whose reviews it stands in for, and
the 2-3 labels to tell apart. engine/session.py contrast_reviews schedules them; llm/generate.py
tells the writer which labels a topic's contrast questions use (one pair per anchor, so a topic's
contrast questions always mean the same pair).
"""

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

FILE = "contrasts.yaml"


@dataclass(frozen=True)
class Pair:
    id: str
    anchor: str
    topics: tuple[str, ...]
    labels: tuple[str, ...]
    confused: str


def _files(curriculum_dir: Path, data_dir: Path | None = None) -> list[Path]:
    from swe_tutor.curriculum import subjects

    return [folder / FILE for _, folder, _ in subjects.subject_dirs(curriculum_dir, data_dir) if (folder / FILE).exists()]


def read(curriculum_dir: Path, data_dir: Path | None = None) -> list[Pair]:
    """Every subject's pairs (the learner's own subjects too, when `data_dir` is given)."""
    return [p for path in _files(curriculum_dir, data_dir) for p in _read_file(path)]


def _read_file(path: Path) -> list[Pair]:
    raw = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return [
        Pair(
            id=p["id"],
            anchor=p["anchor"],
            topics=tuple(p["topics"]),
            labels=tuple(p["labels"]),
            confused=p.get("confused", ""),
        )
        for p in raw.get("pairs", [])
    ]


def problems(pairs: list[Pair], topic_ids: set[str]) -> list[str]:
    """What's wrong with the pairs, if anything: unknown topics, an anchor outside its topics or
    used twice, a duplicate id, or not 2-3 labels."""
    out, anchors, ids = [], set(), set()
    for p in pairs:
        if p.id in ids:
            out.append(f"{p.id}: id used twice")
        ids.add(p.id)
        out += [f"{p.id}: unknown topic {t}" for t in p.topics if t not in topic_ids]
        if p.anchor not in p.topics:
            out.append(f"{p.id}: anchor {p.anchor} isn't one of its topics")
        if p.anchor in anchors:
            out.append(f"{p.id}: {p.anchor} already anchors a pair")
        anchors.add(p.anchor)
        if not 2 <= len(p.labels) <= 3 or len(set(p.labels)) != len(p.labels):
            out.append(f"{p.id}: needs 2-3 different labels")
    return out


@lru_cache(maxsize=4)
def _load(files: tuple[tuple[str, float], ...]) -> tuple[Pair, ...]:
    return tuple(p for path, _ in files for p in _read_file(Path(path)))


def pairs(curriculum_dir: Path | None = None) -> tuple[Pair, ...]:
    """Every subject's pairs, re-read when a file changes. Without a folder: the app's curriculum
    and the learner's own subjects."""
    data_dir = None
    if curriculum_dir is None:
        from swe_tutor.config import get_settings

        curriculum_dir, data_dir = get_settings().curriculum_dir, get_settings().data_dir
    return _load(tuple((str(f), f.stat().st_mtime) for f in _files(curriculum_dir, data_dir)))


def for_anchor(topic_id: str, curriculum_dir: Path | None = None) -> Pair | None:
    return next((p for p in pairs(curriculum_dir) if p.anchor == topic_id), None)
