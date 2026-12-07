"""Core concepts (each subject's concepts.yaml): cross-cutting ideas that link topics together.

They aren't stored in the database: they only shape the Obsidian vault, where each concept
is a note linked to every topic that uses it. A topic added later (curriculum research) joins
concepts through its own `core_concepts: [concept ids]`, so concepts.yaml stays hand-written.
"""

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.loader import CurriculumError, read_custom_topics


@dataclass(frozen=True)
class Concept:
    id: str
    name: str
    definition: str
    topics: tuple[str, ...]
    # The subject whose concepts.yaml it's in (its notes go in that subject's vault folder).
    subject: str = subjects.SWE_ID


def read_concepts(curriculum_dir: Path, additions: Path | None = None) -> list[Concept]:
    """The core concepts of every subject, with the topics added later that joined them (unknown
    ids are ignored). The learner's own subjects are included when `additions` is given."""
    concepts: list[Concept] = []
    data_dir = additions.parent if additions is not None else None
    for spec, folder, _ in subjects.subject_dirs(curriculum_dir, data_dir):
        path = folder / "concepts.yaml"
        if path.exists():
            concepts += _read(path, path.stat().st_mtime, spec.id)
    if not concepts:
        return []
    joined: dict[str, list[str]] = {}
    for entry in read_custom_topics(curriculum_dir, additions):
        for cid in entry.get("core_concepts", []):
            joined.setdefault(cid, []).append(entry["id"])
    if not joined:
        return concepts
    return [Concept(c.id, c.name, c.definition, c.topics + tuple(t for t in joined.get(c.id, []) if t not in c.topics),
                    c.subject) for c in concepts]


@lru_cache(maxsize=4)
def _read(path: Path, _mtime: float, subject: str) -> list[Concept]:
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return [Concept(c["id"], str(c["name"]), str(c.get("definition", "")), tuple(c.get("topics", [])), subject)
            for c in data.get("concepts", [])]


def validate_concepts(concepts: list[Concept], topic_names: dict[str, str]) -> None:
    """Raise CurriculumError on unknown topics, duplicate concepts, or names clashing with topics."""
    lowered_topics = {n.lower() for n in topic_names.values()}
    seen_ids, seen_names = set(), set()
    for c in concepts:
        if c.id in seen_ids or c.name.lower() in seen_names:
            raise CurriculumError(f"duplicate concept '{c.id}'")
        seen_ids.add(c.id)
        seen_names.add(c.name.lower())
        if c.name.lower() in lowered_topics:
            # Both would become notes with the same title, and links would be ambiguous.
            raise CurriculumError(f"concept name '{c.name}' is also a topic name")
        for t in c.topics:
            if t not in topic_names:
                raise CurriculumError(f"concept '{c.id}' lists unknown topic '{t}'")


def concepts_by_topic(concepts: list[Concept]) -> dict[str, list[Concept]]:
    out: dict[str, list[Concept]] = {}
    for c in concepts:
        for t in c.topics:
            out.setdefault(t, []).append(c)
    return out
