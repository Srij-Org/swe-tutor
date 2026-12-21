"""Load curriculum YAML into the database.

The YAML files are the authoring format; the database is what the engine reads. Loading is
idempotent: tracks, topics and prerequisite edges are upserted, and learner data (mastery,
attempts) is never touched.
"""

import logging
from dataclasses import dataclass, field
from pathlib import Path

import yaml
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.subjects import SubjectError, SubjectSpec
from swe_tutor.db.models import Prerequisite, Subject, Topic, Track

log = logging.getLogger(__name__)

# Codebases you study each add a track (engine/codebase.py): `repo-<slug>`, its topics `rp-<slug>-...`.
REPO_TRACK_PREFIX = "repo-"
REPO_TOPIC_PREFIX = "rp-"
# The validated copy of a repo's track the import writes (engine/repo_import.py): only what passed
# its checks reaches the graph, never a file still being written.
IMPORTED_TRACK = "imported-track.yaml"
# Tracks taught only inside interview drills (engine/ladder.py): how to answer, section by section.
# Their topics (`iv-...`) are never started or reviewed in daily sessions and never reach the phone,
# and nothing outside the track may depend on them. Questions and lessons can still be written.
DRILL_TRACKS = frozenset({"interviewing"})
DRILL_TOPIC_PREFIX = "iv-"

# The level wording of a track with no subject of its own: software engineering's.
GENERIC_LEVELS = subjects.SWE_LEVELS


class CurriculumError(ValueError):
    pass


@dataclass
class PrereqSpec:
    prereq_id: str
    required_level: int
    weight: float


@dataclass
class TopicSpec:
    id: str
    track_id: str
    name: str
    summary: str
    target_level: int
    order_index: int
    concepts: list[str]
    levels: dict[str, str]
    prereqs: list[PrereqSpec] = field(default_factory=list)
    files: list[str] = field(default_factory=list)
    lab: str | None = None  # a hands-on lab that practises it (LABS)
    language: str | None = None  # overrides the track's; "none" for a topic with no code in it
    # Topics added after the track files (curriculum research, catch-ups): when, and why.
    added_on: str | None = None
    added_from: str | None = None


@dataclass
class TrackSpec:
    id: str
    name: str
    description: str
    order_index: int
    weight: float
    diagnostic_level: int
    topics: list[TopicSpec]
    language: str | None = None       # the language this track's code is written in
    teaches_language: bool = False    # the one track that teaches it (curriculum/README.md)
    subject: SubjectSpec | None = None  # the subject whose folder it's in (software engineering if none)

    @property
    def subject_id(self) -> str:
        return self.subject.id if self.subject is not None else subjects.SWE_ID


def _parse_prereq(raw: str | dict, default_level: int) -> PrereqSpec:
    if isinstance(raw, dict):
        return PrereqSpec(raw["id"], int(raw.get("level", default_level)), float(raw.get("weight", 0.5)))
    if "@" in raw:
        prereq_id, level = raw.split("@", 1)
        return PrereqSpec(prereq_id.strip(), int(level), 0.5)
    return PrereqSpec(raw.strip(), default_level, 0.5)


def _parse_topic(t: dict, track_id: str, order_index: int, default_target: int, default_required: int,
                 default_levels: dict | None = None, subject: SubjectSpec | None = None,
                 track_language: str | None = None) -> TopicSpec:
    for key in ("id", "name"):
        if key not in t:
            raise CurriculumError(f"topic in track '{track_id}' is missing '{key}'")
    levels = {str(k): str(v) for k, v in (t.get("levels") or {}).items()}
    # A track's own wording for its levels (default_levels), else the generic ladder.
    for lvl, template in (default_levels or {}).items():
        levels.setdefault(str(lvl), str(template).format(name=t["name"]))
    for lvl, template in (subject.levels if subject is not None else GENERIC_LEVELS).items():
        levels.setdefault(str(lvl), template.format(name=t["name"]))
    language = str(t["language"]) if t.get("language") else None
    if language is None and track_language is None and subject is not None and not subject.runs_code:
        language = "none"  # no code in a theory or problems subject unless a track or topic says so
    return TopicSpec(
        id=t["id"],
        track_id=track_id,
        name=str(t["name"]),
        summary=str(t.get("summary", "")),
        target_level=int(t.get("target_level", default_target)),
        order_index=order_index,
        concepts=[str(c) for c in t.get("concepts", [])],
        levels=levels,
        prereqs=[_parse_prereq(p, default_required) for p in t.get("prereqs", [])],
        files=[str(f) for f in t.get("files", [])],
        lab=str(t["lab"]) if t.get("lab") else None,
        language=language,
        added_on=str(t["added"]) if t.get("added") else None,
        added_from=str(t["because"]) if t.get("because") else None,
    )


def parse_track(data: dict, subject: SubjectSpec | None = None) -> TrackSpec:
    for key in ("id", "name", "topics"):
        if key not in data:
            raise CurriculumError(f"track is missing '{key}'")
    default_target = int(data.get("default_target_level", 3))
    default_required = int(data.get("default_required_level", 2))
    default_levels = data.get("default_levels") or None
    language = str(data["language"]) if data.get("language") else None
    topics = [_parse_topic(t, data["id"], i, default_target, default_required, default_levels, subject, language)
              for i, t in enumerate(data["topics"])]
    return TrackSpec(
        id=data["id"],
        name=data["name"],
        description=str(data.get("description", "")).strip(),
        order_index=int(data.get("order", 0)),
        weight=float(data.get("weight", 1.0)),
        diagnostic_level=int(data.get("diagnostic_level", 2)),
        topics=topics,
        language=language,
        teaches_language=bool(data.get("teaches_language", False)),
        subject=subject,
    )


def read_custom_topics(curriculum_dir: Path, additions: Path | None = None) -> list[dict]:
    """Topics added outside the track files: approved curriculum research (curriculum/custom/)
    and, when given, the learner's own additions file (topics created by catch-ups)."""
    entries: list[dict] = []
    paths = sorted((curriculum_dir / "custom").glob("*.yaml"))
    if additions is not None and additions.exists():
        paths.append(additions)
    for path in paths:
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        entries += data.get("topics", [])
    return entries


def merge_custom(tracks: list[TrackSpec], entries: list[dict]) -> list[TrackSpec]:
    """Add custom topics to their tracks. An entry's `required_by: [{id, level}]` makes those
    existing topics depend on it (e.g. a gap found while answering one of their questions).

    Each one is placed where it fits the track's order: after every topic of its track that it
    builds on, and after the track's own topics that sit no deeper in the whole map than it does
    (depth: the longest chain of prerequisites under a topic, across tracks)."""
    by_id = {t.id: t for t in tracks}
    added: list[TopicSpec] = []
    for e in entries:
        track = by_id.get(e.get("track", ""))
        if track is None:
            raise CurriculumError(f"custom topic '{e.get('id')}' names unknown track '{e.get('track')}'")
        added.append(_parse_topic(e, track.id, 0, 3, 2, subject=track.subject, track_language=track.language))
    topics = {t.id: t for track in tracks for t in track.topics} | {t.id: t for t in added}
    for e in entries:
        for req in e.get("required_by", []):
            target = topics.get(req.get("id", ""))
            if target is None:
                raise CurriculumError(f"custom topic '{e.get('id')}' is required by unknown topic '{req.get('id')}'")
            target.prereqs.append(PrereqSpec(e["id"], int(req.get("level", 1)), float(req.get("weight", 0.75))))
    depth = _depths(topics)
    # Where each goes among its track's own topics; several at one place go shallowest first.
    spots: dict[str, list[tuple[int, int, int, TopicSpec]]] = {}
    for n, topic in enumerate(added):
        own = by_id[topic.track_id].topics
        under = _ancestors(topics, topic.id)
        at = max((i + 1 for i, t in enumerate(own) if t.id in under or depth[t.id] <= depth[topic.id]), default=0)
        spots.setdefault(topic.track_id, []).append((at, depth[topic.id], n, topic))
    for track in tracks:
        own = track.topics
        here = sorted(spots.get(track.id, []), key=lambda s: s[:3])
        track.topics = [t for i in range(len(own) + 1) for t in ([s[3] for s in here if s[0] == i] + own[i:i + 1])]
        for i, t in enumerate(track.topics):
            t.order_index = i
    return tracks


def _depths(topics: dict[str, TopicSpec]) -> dict[str, int]:
    """Longest chain of prerequisites under each topic (a cycle, caught by validate, counts as 0)."""
    depth: dict[str, int] = {}

    def visit(tid: str, path: set[str]) -> int:
        if tid in depth:
            return depth[tid]
        if tid in path or tid not in topics:
            return 0
        d = 1 + max((visit(p.prereq_id, path | {tid}) for p in topics[tid].prereqs), default=-1)
        depth[tid] = d
        return d

    for tid in topics:
        visit(tid, set())
    return depth


def _ancestors(topics: dict[str, TopicSpec], tid: str) -> set[str]:
    seen: set[str] = set()
    stack = [p.prereq_id for p in topics[tid].prereqs]
    while stack:
        t = stack.pop()
        if t not in seen and t in topics:
            seen.add(t)
            stack.extend(p.prereq_id for p in topics[t].prereqs)
    return seen


def validate(tracks: list[TrackSpec]) -> None:
    """Raise CurriculumError on duplicate ids, unknown prerequisites, bad levels or cycles."""
    topics: dict[str, TopicSpec] = {}
    names: set[str] = set()
    for track in tracks:
        for topic in track.topics:
            if topic.id in topics:
                raise CurriculumError(f"duplicate topic id '{topic.id}'")
            if topic.name.lower() in names:
                # Names become Obsidian note titles, so they must be unique too.
                raise CurriculumError(f"duplicate topic name '{topic.name}'")
            names.add(topic.name.lower())
            if not 1 <= topic.target_level <= 5:
                raise CurriculumError(f"{topic.id}: target_level must be 1-5")
            if topic.lab is not None and topic.lab not in LABS:
                raise CurriculumError(f"{topic.id}: lab must be one of {', '.join(LABS)}")
            topics[topic.id] = topic

    for topic in topics.values():
        if is_drill_topic(topic.id) != is_drill_track(topic.track_id):
            raise CurriculumError(f"{topic.id}: only topics of a drill-only track start with '{DRILL_TOPIC_PREFIX}'")
        for p in topic.prereqs:
            if p.prereq_id not in topics:
                raise CurriculumError(f"{topic.id}: unknown prerequisite '{p.prereq_id}'")
            if p.prereq_id == topic.id:
                raise CurriculumError(f"{topic.id}: topic lists itself as a prerequisite")
            if is_drill_topic(p.prereq_id) and not is_drill_topic(topic.id):
                # It could never be unlocked: drill-only topics aren't taught in daily sessions.
                raise CurriculumError(f"{topic.id}: can't depend on '{p.prereq_id}', which is taught only in drills")
            if not 1 <= p.required_level <= 5:
                raise CurriculumError(f"{topic.id}: required level for {p.prereq_id} must be 1-5")

    # Cycle detection with an iterative DFS (white/grey/black colouring).
    WHITE, GREY, BLACK = 0, 1, 2
    colour = dict.fromkeys(topics, WHITE)
    for start in topics:
        if colour[start] != WHITE:
            continue
        stack: list[tuple[str, int]] = [(start, 0)]
        path: list[str] = []
        while stack:
            node, idx = stack.pop()
            if idx == 0:
                colour[node] = GREY
                path.append(node)
            prereqs = topics[node].prereqs
            if idx < len(prereqs):
                stack.append((node, idx + 1))
                nxt = prereqs[idx].prereq_id
                if colour[nxt] == GREY:
                    cycle = path[path.index(nxt) :] + [nxt]
                    raise CurriculumError("prerequisite cycle: " + " -> ".join(cycle))
                if colour[nxt] == WHITE:
                    stack.append((nxt, 0))
            else:
                colour[node] = BLACK
                path.pop()


def language_gaps(tracks: list[TrackSpec]) -> list[str]:
    """What breaks the language rule (curriculum/README.md, "Adding a programming language"): every
    language a track is written in has exactly one track that teaches it, and every topic in another
    track in that language builds on that track. Added topics (catch-ups, research) are left out:
    they are written to fill a gap and depend on what that gap needs. Empty when the rule holds."""
    problems: list[str] = []
    topics = {t.id: t for track in tracks for t in track.topics}
    teaching: dict[str, list[str]] = {}
    for track in tracks:
        if track.teaches_language:
            if not track.language:
                problems.append(f"track '{track.id}' teaches a language but names none")
            else:
                teaching.setdefault(track.language, []).append(track.id)
    for track in tracks:
        if not track.language or track.teaches_language:
            continue
        found = teaching.get(track.language, [])
        if len(found) != 1:
            problems.append(f"track '{track.id}' is in {track.language}, taught by {len(found)} tracks (needs 1)")
            continue
        for topic in track.topics:
            if topic.added_on or topic.language == "none":
                continue
            seen: set[str] = set()
            stack = [p.prereq_id for p in topic.prereqs]
            while stack:
                t = stack.pop()
                if t in seen or t not in topics:
                    continue
                seen.add(t)
                stack.extend(p.prereq_id for p in topics[t].prereqs)
            if not any(topics[t].track_id == found[0] for t in seen):
                problems.append(f"{topic.id} is in {track.language} but builds on nothing in '{found[0]}'")
    return problems


def _subject_tracks(folder: Path, subject: SubjectSpec) -> list[TrackSpec]:
    tracks = []
    for path in sorted((folder / "tracks").glob("*.yaml")):
        with path.open(encoding="utf-8") as f:
            try:
                tracks.append(parse_track(yaml.safe_load(f), subject))
            except CurriculumError as e:
                raise CurriculumError(f"{subject.id}/{path.name}: {e}") from e
    return tracks


def _make_way(tracks: list[TrackSpec], own: list[TrackSpec]) -> None:
    """Rename a ready-made subject's topics whose names one of the learner's own already has (names
    are unique: each is a note). Theirs were checked against ours when written, so a clash means an
    update brought ours later, and it's ours that moves."""
    taken = {t.name.lower() for track in own for t in track.topics}
    for track in tracks:
        if track.subject is None or track.subject_id == subjects.SWE_ID or not track.subject.builtin:
            continue
        for t in track.topics:
            if t.name.lower() in taken:
                name = f"{t.name} ({track.subject.name})"
                t.levels = {k: v.replace(t.name, name) for k, v in t.levels.items()}
                t.name = name


def read_tracks(curriculum_dir: Path, extra_custom: list[dict] | None = None,
                additions: Path | None = None) -> list[TrackSpec]:
    """The curriculum: every subject's track files, custom topics, and the learner's additions file
    if given.

    `additions` is always passed explicitly (never read from settings here), so tests can't
    pick up a learner's real data. Every caller that syncs the database must pass it, or the
    learner's topics would lose their prerequisite edges. Its folder also holds the subjects the
    learner added (`subjects/`) and the codebases they study (`repos/`, repo_tracks).
    """
    data_dir = additions.parent if additions is not None else None
    try:
        found = subjects.subject_dirs(curriculum_dir, data_dir)
    except SubjectError as e:
        raise CurriculumError(str(e)) from e
    tracks: list[TrackSpec] = []
    for subject, folder, builtin in found:
        if builtin:
            tracks += _subject_tracks(folder, subject)
    if not tracks:
        raise CurriculumError(f"no track files found in {curriculum_dir / 'tracks'}")
    for subject, folder, builtin in found:
        if builtin:
            continue
        # A subject the learner added that doesn't fit is left out with a warning, never stopping the app.
        try:
            own = _subject_tracks(folder, subject)
            _make_way(tracks, own)
            validate(tracks + own)
        except (CurriculumError, yaml.YAMLError, KeyError, TypeError, ValueError) as e:
            log.warning("subject %s left out of the curriculum: %s", subject.id, e)
            continue
        tracks += own
    merge_custom(tracks, read_custom_topics(curriculum_dir, additions) + (extra_custom or []))
    validate(tracks)
    if additions is not None:
        tracks += repo_tracks(additions.parent / "repos", tracks)
    return tracks


def read_subjects(curriculum_dir: Path, additions: Path | None = None) -> list[SubjectSpec]:
    """Every subject, in order: the curriculum's, then the learner's that could be read."""
    found = subjects.subject_dirs(curriculum_dir, additions.parent if additions is not None else None)
    return sorted((s for s, _, _ in found), key=lambda s: (s.order, s.id))


# Hands-on labs (Practice -> Labs): a topic's `lab:` says its questions are done for real.
LABS = {"sql": "SQL", "git": "Git", "debug": "Debugging and incidents", "security": "Security", "torch": "PyTorch"}


def is_repo_track(track_id: str | None) -> bool:
    return bool(track_id) and track_id.startswith(REPO_TRACK_PREFIX)


def is_drill_track(track_id: str | None) -> bool:
    return track_id in DRILL_TRACKS


def is_drill_topic(topic_id: str | None) -> bool:
    """A topic taught only inside interview drills (by its id, so no graph is needed)."""
    return bool(topic_id) and topic_id.startswith(DRILL_TOPIC_PREFIX)


def repo_track_id(slug: str) -> str:
    return f"{REPO_TRACK_PREFIX}{slug}"


def check_repo_track(track: TrackSpec, slug: str) -> None:
    """A repo's track must be named for it, and so must its topics (so they can't clash with the
    curriculum's or another repo's)."""
    if track.id != repo_track_id(slug):
        raise CurriculumError(f"the track id must be '{repo_track_id(slug)}'")
    for t in track.topics:
        if not t.id.startswith(f"{REPO_TOPIC_PREFIX}{slug}-"):
            raise CurriculumError(f"topic '{t.id}' must start with '{REPO_TOPIC_PREFIX}{slug}-'")


def repo_tracks(repos_dir: Path, base: list[TrackSpec]) -> list[TrackSpec]:
    """Each imported repo's track. One that no longer fits the curriculum (say a topic it needs was
    removed) is left out with a warning, rather than stopping the app from starting."""
    out: list[TrackSpec] = []
    if not repos_dir.is_dir():
        return out
    for path in sorted(repos_dir.glob(f"*/{IMPORTED_TRACK}")):
        slug = path.parent.name
        try:
            track = parse_track(yaml.safe_load(path.read_text(encoding="utf-8")) or {})
            check_repo_track(track, slug)
            validate(base + out + [track])
        except (CurriculumError, yaml.YAMLError, KeyError, TypeError, ValueError) as e:
            log.warning("codebase %s left out of the curriculum: %s", slug, e)
            continue
        out.append(track)
    return out


def _drop_unused_removed_topics(db: Session, current: set[str]) -> None:
    """Topics no longer in the curriculum (moved or renamed) leave the database if nothing of
    yours refers to them; ones you've studied stay, so your history is never lost."""
    from swe_tutor.db import models

    users = [getattr(models, name) for name in ("Mastery", "ReviewUnit", "Item", "Lesson", "Explanation",
                                                 "Resource", "LeetCodeProblem", "LearnerNote", "ProgressEvent",
                                                 "ReviewLog", "Catchup", "Clarification")]
    for topic in db.scalars(select(Topic).where(Topic.id.not_in(current))):
        if not any(db.scalars(select(m.topic_id).where(m.topic_id == topic.id).limit(1)).first() for m in users):
            db.delete(topic)
    db.flush()


def sync_to_db(db: Session, tracks: list[TrackSpec]) -> dict[str, int]:
    """Upsert subjects/tracks/topics and replace prerequisite edges. Returns counts."""
    seen: dict[str, SubjectSpec] = {}
    for track in tracks:
        spec = track.subject or subjects.parse_subject({"id": subjects.SWE_ID})
        seen.setdefault(spec.id, spec)
    for spec in seen.values():
        srow = db.get(Subject, spec.id) or Subject(id=spec.id)
        srow.name = spec.name
        srow.description = spec.description
        srow.style = spec.style
        srow.order_index = spec.order
        srow.builtin = spec.builtin
        srow.data = spec.data
        db.add(srow)
    for track in tracks:
        row = db.get(Track, track.id) or Track(id=track.id)
        row.subject_id = track.subject_id
        row.name = track.name
        row.description = track.description
        row.order_index = track.order_index
        row.weight = track.weight
        row.diagnostic_level = track.diagnostic_level
        row.language = track.language
        row.teaches_language = track.teaches_language
        db.add(row)
        for topic in track.topics:
            t = db.get(Topic, topic.id) or Topic(id=topic.id)
            t.track_id = track.id
            t.name = topic.name
            t.summary = topic.summary
            t.levels = topic.levels
            t.key_concepts = topic.concepts
            t.target_level = topic.target_level
            t.order_index = topic.order_index
            t.files = topic.files
            t.added_on = topic.added_on
            t.added_from = topic.added_from
            t.lab = topic.lab
            t.language = topic.language
            db.add(t)
    db.flush()

    db.execute(delete(Prerequisite))  # rebuilt below; first, so a removed topic has no links left
    db.info["curriculum_changed"] = True  # a bulk delete passes no flush: the graph's kept rows go too
    from swe_tutor.engine.graph import forget_curriculum

    forget_curriculum()
    _drop_unused_removed_topics(db, {t.id for track in tracks for t in track.topics})
    # A track that was removed or renamed, once none of its topics are left.
    for row in db.scalars(select(Track).where(Track.id.not_in([t.id for t in tracks]))):
        if db.scalars(select(Topic.id).where(Topic.track_id == row.id).limit(1)).first() is None:
            db.delete(row)
    db.flush()
    edges = 0
    for track in tracks:
        for topic in track.topics:
            for p in topic.prereqs:
                db.add(
                    Prerequisite(
                        topic_id=topic.id,
                        prereq_id=p.prereq_id,
                        required_level=p.required_level,
                        weight=p.weight,
                    )
                )
                edges += 1
    db.flush()
    from swe_tutor.curriculum import depth

    depth.apply(db, tracks)  # the learner's T-shape over the curriculum's targets
    return {
        "tracks": len(tracks),
        "topics": sum(len(t.topics) for t in tracks),
        "prerequisites": edges,
    }


def load_curriculum(db: Session, curriculum_dir: Path, additions: Path | None = None) -> dict[str, int]:
    return sync_to_db(db, read_tracks(curriculum_dir, additions=additions))
