"""Subjects: what you're learning, one level above tracks (software engineering, psychology, ...).

A subject is a folder holding `subject.yaml`, `tracks/*.yaml` and, optionally, `concepts.yaml` and
`contrasts.yaml` (curriculum/README.md). The built-in software-engineering subject is the curriculum
folder itself (its `subject.yaml` is optional); other built-in subjects live in
`curriculum/subjects/<id>/`, and the ones the learner adds live in their data folder,
`data/subjects/<id>/`.

A subject's style says how it's practised: `hands-on` (code that runs, maths that's checked) or
`theory` (ideas applied to cases and weighed against evidence, nothing to run). Its wording fills
the placeholders in the system prompts (`fills`), so each subject gets one stable prompt prefix and
the software-engineering subject's prompts read exactly as they always have. No model calls here.
"""

from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

SWE_ID = "swe"
SUBJECT_FILE = "subject.yaml"
SUBJECTS_DIR = "subjects"
STYLES = ("hands-on", "theory")
# Pages and step types only a subject that lists them uses.
FEATURES = ("interviews", "codebases", "projects", "leetcode", "labs")

# What each level means for a topic (its `levels`, unless the track or topic words them itself).
HANDS_ON_LEVELS = {
    1: "Recall: define the key terms and facts about {name}.",
    2: "Explain: explain how {name} works and why, in your own words.",
    3: "Apply: use {name} to solve a concrete problem, or write/trace code with it.",
    4: "Analyse: compare tradeoffs and explain how {name} behaves at scale and under failure.",
    5: "Design: design a solution using {name} under real constraints and justify the choices.",
}
THEORY_LEVELS = {
    1: "Recall: define the key terms, findings and names behind {name}.",
    2: "Explain: explain what {name} says and why, in your own words.",
    3: "Apply: use {name} to explain a new, concrete case or everyday situation.",
    4: "Analyse: weigh the evidence for {name}: how it was studied, its limits and rival explanations.",
    5: "Evaluate: argue a position on {name} from the evidence and answer the strongest objection.",
}
LEVEL_TEMPLATES = {"hands-on": HANDS_ON_LEVELS, "theory": THEORY_LEVELS}

# The depth ladder the writers and graders are given, one line per level.
HANDS_ON_LADDER = (
    "Recall - define key terms and facts.",
    "Explain - explain how it works and why, in your own words.",
    "Apply - use it to solve a concrete problem or write/trace code.",
    "Analyse - compare tradeoffs; reason about behaviour at scale and under failure.",
    "Design - design a solution under real constraints and justify the choices.",
)
THEORY_LADDER = (
    "Recall - define key terms and findings, and who showed them.",
    "Explain - explain what an idea says and why, in your own words.",
    "Apply - use it to explain a new, concrete case or everyday situation.",
    "Analyse - weigh the evidence: how it was studied, its limits, rival explanations.",
    "Evaluate - argue a position from the evidence and answer the strongest objection.",
)
LADDERS = {"hands-on": HANDS_ON_LADDER, "theory": THEORY_LADDER}

# The software-engineering subject, as the prompts have always described it. Its subject.yaml (if
# any) is laid over this.
SWE_BASE: dict[str, Any] = {
    "id": SWE_ID,
    "name": "Software engineering",
    "description": "Becoming a better, well-rounded software engineer, from first programs to systems and AI.",
    "style": "hands-on",
    "field": "software-engineering",
    "goal": "I want to become a better, well-rounded software engineer.",
    "explain": (
        "Explain software concepts from first principles; draw on the learner's background for analogies\n"
        "when they genuinely help; never assume prior programming experience unless the learner's profile\n"
        "shows mastery of the prerequisite topics."
    ),
    "features": list(FEATURES),
    "starts": ["maths", "python", "tooling"],
    "order": 0,
}


class SubjectError(ValueError):
    pass


@dataclass(frozen=True)
class SubjectSpec:
    id: str
    name: str
    description: str
    style: str
    field: str  # the adjective in "a personal <field> tutor"
    goal: str  # the learner's goal when they haven't described themselves
    explain: str  # how to explain ideas to this learner (fills the LEARNER block)
    ladder: tuple[str, ...]  # the five depth-ladder lines
    levels: dict[int, str]  # what each level means for a topic ({name} is the topic's)
    features: tuple[str, ...]
    starts: tuple[str, ...]  # tracks offered as a first step on the Welcome page
    order: int
    data: dict[str, Any]  # the file as written, kept so the phone (no subject files) can rebuild it
    builtin: bool = True  # shipped in curriculum/, rather than added by the learner

    @property
    def theory(self) -> bool:
        return self.style == "theory"

    def has(self, feature: str) -> bool:
        return feature in self.features


def parse_subject(data: dict[str, Any]) -> SubjectSpec:
    """A subject from its subject.yaml, with defaults for everything but its id and name."""
    if data.get("id") == SWE_ID:
        data = {**SWE_BASE, **data}
    for key in ("id", "name"):
        if not str(data.get(key, "")).strip():
            raise SubjectError(f"subject is missing '{key}'")
    sid, name = str(data["id"]).strip(), str(data["name"]).strip()
    style = str(data.get("style", "theory"))
    if style not in STYLES:
        raise SubjectError(f"{sid}: style must be one of {', '.join(STYLES)}")
    field = str(data.get("field") or name.lower())
    features = tuple(str(f) for f in data.get("features", []))
    unknown = [f for f in features if f not in FEATURES]
    if unknown:
        raise SubjectError(f"{sid}: unknown features {', '.join(unknown)} (known: {', '.join(FEATURES)})")
    ladder = tuple(str(line) for line in data.get("ladder") or LADDERS[style])
    if len(ladder) != 5:
        raise SubjectError(f"{sid}: the ladder needs five lines, one per level")
    levels = {**LEVEL_TEMPLATES[style], **{int(k): str(v) for k, v in (data.get("levels") or {}).items()}}
    return SubjectSpec(
        id=sid,
        name=name,
        description=str(data.get("description", "")).strip(),
        style=style,
        field=field,
        goal=str(data.get("goal") or f"I want to understand {name.lower()} well.").strip(),
        explain=str(
            data.get("explain")
            or (
                f"Explain {field} ideas from first principles; draw on the learner's background for analogies\n"
                f"when they genuinely help; never assume prior knowledge of {name.lower()} unless the learner's\n"
                "profile shows mastery of the prerequisite topics."
            )
        ).strip(),
        ladder=ladder,
        levels=levels,
        features=features,
        starts=tuple(str(s) for s in data.get("starts", [])),
        order=int(data.get("order", 0)),
        data=dict(data),
    )


@lru_cache(maxsize=64)
def _read(path: str, _mtime: float) -> SubjectSpec:
    data = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
    try:
        return parse_subject(data)
    except SubjectError as e:
        raise SubjectError(f"{path}: {e}") from e


def read_subject(folder: Path, root: bool = False) -> SubjectSpec:
    """The subject a folder holds. The curriculum root is the software-engineering subject, with or
    without a subject.yaml."""
    path = folder / SUBJECT_FILE
    if not path.exists():
        if root:
            return parse_subject({"id": SWE_ID})
        raise SubjectError(f"{folder}: no {SUBJECT_FILE}")
    spec = _read(str(path), path.stat().st_mtime)
    if root and spec.id != SWE_ID:
        raise SubjectError(f"{path}: the curriculum folder's own subject must have id '{SWE_ID}'")
    return spec


def subject_dirs(curriculum_dir: Path, data_dir: Path | None = None) -> list[tuple[SubjectSpec, Path, bool]]:
    """Every subject's folder: (subject, folder, built in). The curriculum's own subjects first (the
    root, then curriculum/subjects/*), then the learner's (data/subjects/*). A learner's subject
    folder that can't be read is skipped, so one bad draft never stops the app."""
    out: list[tuple[SubjectSpec, Path, bool]] = [(read_subject(curriculum_dir, root=True), curriculum_dir, True)]
    for folder in sorted((curriculum_dir / SUBJECTS_DIR).glob(f"*/{SUBJECT_FILE}")):
        out.append((read_subject(folder.parent), folder.parent, True))
    if data_dir is not None:
        for folder in sorted((data_dir / SUBJECTS_DIR).glob(f"*/{SUBJECT_FILE}")):
            try:
                out.append((replace(read_subject(folder.parent), builtin=False), folder.parent, False))
            except (SubjectError, yaml.YAMLError, TypeError, ValueError):
                continue
    seen: set[str] = set()
    for spec, folder, _ in out:
        if spec.id in seen:
            raise SubjectError(f"{folder}: subject id '{spec.id}' is used twice")
        seen.add(spec.id)
    return out


def find(subject_id: str | None, db: Any = None) -> SubjectSpec:
    """A subject by id: from its files, else (on the phone, which has no learner files) from the
    database's copy, else the software-engineering subject."""
    from swe_tutor.config import get_settings

    settings = get_settings()
    sid = subject_id or SWE_ID
    try:
        for spec, _, _ in subject_dirs(settings.curriculum_dir, settings.data_dir):
            if spec.id == sid:
                return spec
    except SubjectError:
        pass
    if db is not None and sid != SWE_ID:
        from swe_tutor.db.models import Subject

        row = db.get(Subject, sid)
        if row is not None and row.data:
            return parse_subject(row.data)
    return parse_subject({"id": SWE_ID})


def fills(spec: SubjectSpec) -> dict[str, str]:
    """The subject's wording for each placeholder in the system prompts (llm/prompts.py)."""
    ladder = "Depth ladder used throughout the curriculum:\n" + "\n".join(
        f"L{i} {line}" for i, line in enumerate(spec.ladder, start=1)
    )
    return {"{{field}}": spec.field, "{{explain}}": spec.explain, "{{depth_ladder}}": ladder}


def of_topic(db: Any, topic_id: str | None) -> str:
    """The id of the subject a topic belongs to (software engineering when unknown)."""
    from swe_tutor.db.models import Topic, Track

    topic = db.get(Topic, topic_id) if topic_id else None
    track = db.get(Track, topic.track_id) if topic is not None else None
    return (track.subject_id if track is not None else None) or SWE_ID


def active(db: Any) -> list[str]:
    """The subjects the learner is studying (the `active_subjects` setting): none until they choose."""
    from swe_tutor.db.settings_store import get_setting

    return list(get_setting(db, "active_subjects") or [])


@lru_cache(maxsize=8)
def _theory_tracks(files: tuple[tuple[str, float], ...]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for path, _ in files:
        data = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
        if data.get("id"):
            out[str(data["id"])] = {"practice": str(data.get("practice", "") or "")}
    return out


def theory_tracks() -> dict[str, dict[str, Any]]:
    """The tracks of theory subjects, by id, with how each is practised (`practice: numbers` for a
    track with calculations, such as statistics). Read from the subject files, so question kinds
    can be chosen from a track id alone with no query; re-read when a file changes."""
    from swe_tutor.config import get_settings

    settings = get_settings()
    try:
        found = subject_dirs(settings.curriculum_dir, settings.data_dir)
    except SubjectError:
        return {}
    files = tuple((str(f), f.stat().st_mtime) for spec, folder, _ in found if spec.theory
                  for f in sorted((folder / "tracks").glob("*.yaml")))
    return _theory_tracks(files)


# A subject's share of your time when you study several (the `subject_weights` setting).
SUBJECT_WEIGHTS = (0.5, 1.0, 2.0)  # a little, balanced, mostly
# The accent colours a subject can have, so you can tell at a glance which one you're in (the
# frontend's index.css has their Ember and Ash values). Never green, amber or red: those mean status.
ACCENTS = ("orange", "violet", "blue", "teal", "magenta")


def features(db: Any) -> list[str]:
    """The pages only some subjects use (interviews, codebases, ...) that the subjects you're
    studying have (the subject you're in, when a request is in one: scope.py): the nav shows those. No query beyond the setting, unless a subject's files are
    missing (the phone), when its row is read."""
    from swe_tutor import scope

    studying = active(db)
    asked = scope.requested()  # in one subject's space: only its pages
    out: set[str] = set()
    for sid in [asked] if asked in studying else studying:
        out |= set(find(sid, db).features)
    return sorted(out)
