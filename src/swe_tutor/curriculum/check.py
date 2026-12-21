"""Check a subject folder before it joins the curriculum: everything wrong with it, as a list.

Used by the subject builder (llm/subject_builder.py) on its drafts, by the `subject-profile` skill,
and from the shell:

    uv run python -m swe_tutor.curriculum.check data/subjects/<id>

A subject must fit beside every other: its topic ids and names, and its concept ids and names, are
unique across all subjects (names become Obsidian note titles). No model calls.
"""

import sys
from pathlib import Path

import yaml

from swe_tutor.curriculum import contrasts, misbeliefs, subjects
from swe_tutor.curriculum.concepts import Concept
from swe_tutor.curriculum.loader import CurriculumError, TrackSpec, _subject_tracks, read_tracks, validate


def _others(curriculum_dir: Path, data_dir: Path | None, sid: str) -> tuple[list[TrackSpec], list[Concept]]:
    """Every other subject's tracks and concepts (this one left out, wherever it lives)."""
    additions = data_dir / "added-topics.yaml" if data_dir is not None else None
    tracks = [t for t in read_tracks(curriculum_dir, additions=additions) if t.subject_id != sid]
    concepts = [c for s, f, _ in subjects.subject_dirs(curriculum_dir, data_dir)
                if s.id != sid and (f / "concepts.yaml").exists() for c in _concepts(f / "concepts.yaml")]
    return tracks, concepts


def _concepts(path: Path) -> list[Concept]:
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return [
        Concept(str(c["id"]), str(c["name"]), str(c.get("definition", "")), tuple(c.get("topics") or []))
        for c in data.get("concepts") or []
    ]


def check_subject(folder: Path, curriculum_dir: Path, data_dir: Path | None = None) -> list[str]:
    """What's wrong with the subject in `folder`, checked against every other subject. Empty when
    it's ready to add."""
    try:
        spec = subjects.read_subject(folder)
    except (subjects.SubjectError, yaml.YAMLError, TypeError, ValueError) as e:
        return [f"subject.yaml: {e}"]
    if spec.id == subjects.SWE_ID:
        return ["subject.yaml: the id 'swe' is software engineering's"]
    try:
        own = _subject_tracks(folder, spec)
    except (CurriculumError, yaml.YAMLError, KeyError, TypeError, ValueError) as e:
        return [f"tracks: {e}"]
    if not own:
        return ["tracks: no track files in tracks/"]
    try:
        others, other_concepts = _others(curriculum_dir, data_dir, spec.id)
    except (CurriculumError, subjects.SubjectError) as e:
        return [f"another subject is broken, so this one can't be checked: {e}"]
    clash = (
        [
            s
            for s, f, _ in subjects.subject_dirs(curriculum_dir, data_dir)
            if s.id == spec.id and f.resolve() != folder.resolve()
        ]
        if data_dir is not None
        else []
    )
    out = [f"subject.yaml: id '{spec.id}' is already a subject" for _ in clash[:1]]

    # Topics: unique across every subject, prerequisites known, no cycles.
    other_ids = {t.id for tr in others for t in tr.topics}
    other_names = {t.name.lower() for tr in others for t in tr.topics}
    other_tracks = {tr.id for tr in others}
    own_topics = {t.id: t for tr in own for t in tr.topics}
    out += [f"track {tr.id}: id is used by another subject" for tr in own if tr.id in other_tracks]
    seen: set[str] = set()
    for tr in own:
        for t in tr.topics:
            if t.id in other_ids:
                out.append(f"topic {t.id}: id is used by another subject")
            if t.name.lower() in other_names:
                out.append(f"topic {t.id}: name '{t.name}' is used by another subject's topic")
            if t.name.lower() in seen:
                out.append(f"topic {t.id}: name '{t.name}' is used twice")
            seen.add(t.name.lower())
            out += [
                f"topic {t.id}: unknown prerequisite {p.prereq_id}"
                for p in t.prereqs
                if p.prereq_id not in own_topics and p.prereq_id not in other_ids
            ]
    for path in sorted((folder / "tracks").glob("*.yaml")):
        practice = str((yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("practice") or "")
        if practice not in subjects.PRACTICES:
            out.append(f"{path.name}: practice must be one of {', '.join(p for p in subjects.PRACTICES if p)}")
    if not out:
        try:
            validate(others + own)
        except CurriculumError as e:
            out.append(f"tracks: {e}")
    out += [f"starts: {s} isn't one of its tracks" for s in spec.starts if s not in {tr.id for tr in own}]

    # Concepts: every topic belongs to one; ids and names unique; names aren't topic names.
    concepts = _concepts(folder / "concepts.yaml") if (folder / "concepts.yaml").exists() else []
    covered = {t for c in concepts for t in c.topics}
    out += [f"topic {t}: no core concept lists it" for t in own_topics if t not in covered]
    all_names = other_names | {t.name.lower() for t in own_topics.values()}
    taken_ids = {c.id for c in other_concepts}
    taken_names = {c.name.lower() for c in other_concepts}
    seen_ids: set[str] = set()
    for c in concepts:
        if c.id in taken_ids or c.id in seen_ids:
            out.append(f"concept {c.id}: id is used twice or by another subject")
        seen_ids.add(c.id)
        if c.name.lower() in taken_names:
            out.append(f"concept {c.id}: name '{c.name}' is used by another subject's concept")
        if c.name.lower() in all_names:
            out.append(f"concept {c.id}: name '{c.name}' is also a topic name")
        out += [f"concept {c.id}: unknown topic {t}" for t in c.topics if t not in own_topics]

    # Confusable pairs and misconceptions: only this subject's topics.
    if (folder / contrasts.FILE).exists():
        out += [
            f"contrasts: {p}"
            for p in contrasts.problems(contrasts._read_file(folder / contrasts.FILE), set(own_topics))
        ]
    if (folder / misbeliefs.FILE).exists():
        out += [
            f"misconceptions: {p}"
            for p in misbeliefs.problems(misbeliefs._read_file(folder / misbeliefs.FILE), set(own_topics))
        ]
    return out


def main(argv: list[str]) -> int:
    from swe_tutor.config import get_settings

    if not argv:
        print("usage: python -m swe_tutor.curriculum.check <subject folder> [...]")
        return 2
    settings = get_settings()
    failed = 0
    for arg in argv:
        folder = Path(arg)
        found = check_subject(folder, settings.curriculum_dir, settings.data_dir)
        if found:
            failed += 1
            print(f"{folder}: {len(found)} problem{'s' if len(found) != 1 else ''}")
            print("\n".join(f"  - {p}" for p in found))
        else:
            n = sum(len(tr.topics) for tr in _subject_tracks(folder, subjects.read_subject(folder)))
            print(f"{folder}: ok ({n} topics)")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
