"""Subjects: what you're learning, one level above tracks (software engineering, psychology, ...).

A subject is a folder holding `subject.yaml`, `tracks/*.yaml` and, optionally, `concepts.yaml` and
`contrasts.yaml` (curriculum/README.md). The built-in software-engineering subject is the curriculum
folder itself (its `subject.yaml` is optional); other built-in subjects live in
`curriculum/subjects/<id>/`, and the ones the learner adds live in their data folder,
`data/subjects/<id>/`.

A subject's style says how it's practised: `hands-on` (doing it, as code that runs), `problems`
(worked problems and proofs: maths, physics) or `theory` (ideas applied to cases and weighed against
evidence). Nothing runs in the last two. Its wording fills
the placeholders in the system prompts (`fills`), so each subject gets one stable prompt prefix and
the software-engineering subject's prompts read exactly as they always have. No model calls here.
"""

from collections.abc import Collection
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import select

SWE_ID = "swe"
SUBJECT_FILE = "subject.yaml"
SUBJECTS_DIR = "subjects"
STYLES = ("hands-on", "problems", "theory")
# Pages and step types only a subject that lists them uses.
FEATURES = ("interviews", "codebases", "projects", "leetcode", "labs")
# How a track of a theory or problems subject is practised (`practice:` in its file): mostly by
# working things out, mostly by argument and proof, or (nothing said) as its style usually is.
PRACTICES = ("", "numbers", "proofs")
SWE_MATHS_TRACKS = frozenset({"maths"})  # software engineering's own: numbers, and numpy at L3

# What each level means for a topic (its `levels`, unless the track or topic words them itself).
# Software engineering words them for code (SWE_BASE); the styles are for any subject.
SWE_LEVELS = {
    1: "Recall: define the key terms and facts about {name}.",
    2: "Explain: explain how {name} works and why, in your own words.",
    3: "Apply: use {name} to solve a concrete problem, or write/trace code with it.",
    4: "Analyse: compare tradeoffs and explain how {name} behaves at scale and under failure.",
    5: "Design: design a solution using {name} under real constraints and justify the choices.",
}
HANDS_ON_LEVELS = {
    1: "Recall: define the key terms and facts about {name}.",
    2: "Explain: explain how {name} works and why, in your own words.",
    3: "Apply: use {name} to do a concrete task.",
    4: "Analyse: compare ways of doing {name} and explain what goes wrong and why.",
    5: "Design: plan a piece of work using {name} under real constraints and justify the choices.",
}
PROBLEMS_LEVELS = {
    1: "Recall: state the definitions, results and notation of {name}.",
    2: "Explain: say why the results of {name} hold and what each condition is for.",
    3: "Apply: solve a problem with {name}, choosing the method yourself.",
    4: "Analyse: compare methods for {name}, find where an argument breaks, and say why.",
    5: "Prove: build a full, rigorous argument about {name}.",
}
THEORY_LEVELS = {
    1: "Recall: define the key terms, findings and names behind {name}.",
    2: "Explain: explain what {name} says and why, in your own words.",
    3: "Apply: use {name} to explain a new, concrete case or everyday situation.",
    4: "Analyse: weigh the evidence for {name}: how it was studied, its limits and rival explanations.",
    5: "Evaluate: argue a position on {name} from the evidence and answer the strongest objection.",
}
LEVEL_TEMPLATES = {"hands-on": HANDS_ON_LEVELS, "problems": PROBLEMS_LEVELS, "theory": THEORY_LEVELS}

# The depth ladder the writers and graders are given, one line per level.
SWE_LADDER = (
    "Recall - define key terms and facts.",
    "Explain - explain how it works and why, in your own words.",
    "Apply - use it to solve a concrete problem or write/trace code.",
    "Analyse - compare tradeoffs; reason about behaviour at scale and under failure.",
    "Design - design a solution under real constraints and justify the choices.",
)
HANDS_ON_LADDER = (
    "Recall - define key terms and facts.",
    "Explain - explain how it works and why, in your own words.",
    "Apply - use it to do a concrete task.",
    "Analyse - compare ways of doing it; explain what goes wrong and why.",
    "Design - plan a piece of work under real constraints and justify the choices.",
)
PROBLEMS_LADDER = (
    "Recall - state definitions, results and notation.",
    "Explain - say why a result holds and what each condition is for.",
    "Apply - solve a problem, choosing the method.",
    "Analyse - compare methods, find where an argument breaks, and say why.",
    "Prove - build a full, rigorous argument.",
)
THEORY_LADDER = (
    "Recall - define key terms and findings, and who showed them.",
    "Explain - explain what an idea says and why, in your own words.",
    "Apply - use it to explain a new, concrete case or everyday situation.",
    "Analyse - weigh the evidence: how it was studied, its limits, rival explanations.",
    "Evaluate - argue a position from the evidence and answer the strongest objection.",
)
LADDERS = {"hands-on": HANDS_ON_LADDER, "problems": PROBLEMS_LADDER, "theory": THEORY_LADDER}

# The rest of a subject's wording in the prompts that serve every subject (`fills`). Line breaks are
# part of software engineering's: its prompts read exactly as they always have.
SWE_WORDS = {
    "deep_question": "a tradeoff or a scale/failure scenario, ideally with concrete numbers",
    "contexts": "realistic engineering contexts where natural",
    "newcomer": "a junior\nengineer",
    "newcomers": "junior engineer",
    "sources": "well-known\n  educators and engineering blogs, university courses, respected books",
    "aim": "a better, well-rounded software engineer",
    "worth_knowing": "commands and syntax an engineer uses every day without thinking",
    "experts": "working engineers",
    "expected": (
        "what good software engineers are expected to know today in the area\n"
        "you're asked about (engineering blogs, documentation, well-known roadmaps, job postings)"
    ),
    "depth_needed": "the depth a well-rounded engineer needs",
}
DEEP_QUESTIONS = {
    "hands-on": "a comparison of approaches or something going wrong",
    "problems": "comparing methods, or finding where an argument or a condition fails",
    "theory": "weighing evidence, a limit or a rival explanation",
}
# What a level's own explanation should cover (engine/session.explain_prompt).
SWE_EXPLAIN_DEPTH = {
    2: "how it works and why",
    3: "how you'd use it, with a concrete example",
    4: "the tradeoffs and how it behaves at scale",
    5: "how you'd design with it under real constraints",
}
EXPLAIN_DEPTH = {
    "hands-on": {**SWE_EXPLAIN_DEPTH, 4: "how the ways of doing it compare and what goes wrong", 5: "how you'd plan real work with it"},
    "problems": {2: "why it holds", 3: "how you'd use it to solve a problem", 4: "where it breaks down and why", 5: "how it's proved"},
    "theory": {2: "what it says and why", 3: "how it explains a concrete case", 4: "the evidence for it and its limits",
               5: "where you stand on it and why"},
}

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
    "ladder": list(SWE_LADDER),
    "levels": SWE_LEVELS,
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

    @property
    def runs_code(self) -> bool:
        """Whether its topics may have code in them, without a track or topic saying so."""
        return self.style == "hands-on"

    @property
    def words(self) -> dict[str, str]:
        """Its wording for the placeholders besides its field, explanations and ladder."""
        if self.id == SWE_ID:
            return SWE_WORDS
        sources = " ".join(str(self.data.get("resources") or "").split()).rstrip(".")
        sources = sources or "well-known educators, university courses, respected books"
        return {
            "deep_question": DEEP_QUESTIONS[self.style],
            "contexts": f"realistic situations from {self.name} and everyday life where natural",
            "newcomer": "someone new to\nit",
            "newcomers": "newcomer",
            "sources": sources,
            "aim": f"a lasting understanding of {self.name}",
            "worth_knowing": "terms and methods the field uses all the time",
            "experts": "people who work in the field",
            "expected": (
                "what a good university course and respected textbooks cover today in the\n"
                f"area you're asked about ({sources})"
            ),
            "depth_needed": "the depth a good grounding needs",
        }

    def explain_depth(self, level: int) -> str:
        depths = SWE_EXPLAIN_DEPTH if self.id == SWE_ID else EXPLAIN_DEPTH[self.style]
        return depths.get(level, "the core idea")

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
    folder that can't be read is skipped, so one bad draft never stops the app, and one with a
    ready-made subject's id replaces it: they had theirs before an update brought ours."""
    out: list[tuple[SubjectSpec, Path, bool]] = [(read_subject(curriculum_dir, root=True), curriculum_dir, True)]
    for folder in sorted((curriculum_dir / SUBJECTS_DIR).glob(f"*/{SUBJECT_FILE}")):
        out.append((read_subject(folder.parent), folder.parent, True))
    if data_dir is not None:
        for folder in sorted((data_dir / SUBJECTS_DIR).glob(f"*/{SUBJECT_FILE}")):
            try:
                out.append((replace(read_subject(folder.parent), builtin=False), folder.parent, False))
            except (SubjectError, yaml.YAMLError, TypeError, ValueError):
                continue
    theirs = {spec.id for spec, _, builtin in out if not builtin}
    out = [x for x in out if not (x[2] and x[0].id != SWE_ID and x[0].id in theirs)]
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
    words = {f"{{{{{key}}}}}": text for key, text in spec.words.items()}
    return {"{{field}}": spec.field, "{{explain}}": spec.explain, "{{depth_ladder}}": ladder, **words}


def of_topic(db: Any, topic_id: str | None) -> str:
    """The id of the subject a topic belongs to (software engineering when unknown)."""
    from swe_tutor.db.models import Topic, Track

    topic = db.get(Topic, topic_id) if topic_id else None
    track = db.get(Track, topic.track_id) if topic is not None else None
    return (track.subject_id if track is not None else None) or SWE_ID


def of_topics(db: Any, topic_ids: Collection[str]) -> dict[str, str]:
    """`of_topic` for each of `topic_ids`, in one query."""
    from swe_tutor.db.models import Topic, Track

    found = db.execute(select(Topic.id, Track.subject_id).join(Track, Topic.track_id == Track.id)
                       .where(Topic.id.in_(topic_ids)))
    return dict.fromkeys(topic_ids, SWE_ID) | {tid: sid or SWE_ID for tid, sid in found}


def active(db: Any) -> list[str]:
    """The subjects the learner is studying (the `active_subjects` setting): none until they choose."""
    from swe_tutor.db.settings_store import get_setting

    return list(get_setting(db, "active_subjects") or [])


@lru_cache(maxsize=8)
def _styled_tracks(files: tuple[tuple[str, float, str], ...]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for path, _, style in files:
        data = yaml.safe_load(Path(path).read_text(encoding="utf-8")) or {}
        if data.get("id"):
            out[str(data["id"])] = {"style": style, "practice": str(data.get("practice", "") or "")}
    return out


def paper_tracks() -> dict[str, dict[str, Any]]:
    """The tracks of theory and problems subjects, by id, with their subject's style and how each is
    practised (PRACTICES). Read from the subject files, so question kinds can be chosen from a
    track id alone with no query; re-read when a file changes."""
    from swe_tutor.config import get_settings

    settings = get_settings()
    try:
        found = subject_dirs(settings.curriculum_dir, settings.data_dir)
    except SubjectError:
        return {}
    files = tuple((str(f), f.stat().st_mtime, spec.style) for spec, folder, _ in found if not spec.runs_code
                  for f in sorted((folder / "tracks").glob("*.yaml")))
    return _styled_tracks(files)


def theory_tracks() -> dict[str, dict[str, Any]]:
    return {t: v for t, v in paper_tracks().items() if v["style"] == "theory"}


def problem_tracks() -> dict[str, dict[str, Any]]:
    return {t: v for t, v in paper_tracks().items() if v["style"] == "problems"}


def is_maths(track_id: str) -> bool:
    """Whether a track is written in maths: its notation is shown as maths, its answers get the maths
    keyboard, and on the phone it's only ever multiple choice."""
    return track_id in SWE_MATHS_TRACKS or track_id in problem_tracks()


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
