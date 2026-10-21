"""Load curriculum YAML into the database.

The YAML files are the authoring format; the database is what the engine reads. Loading is
idempotent: tracks, topics and prerequisite edges are upserted, and learner data (mastery,
attempts) is never touched.
"""

from dataclasses import dataclass, field
from pathlib import Path

import yaml
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Prerequisite, Topic, Track

GENERIC_LEVELS = {
    1: "Recall: define the key terms and facts about {name}.",
    2: "Explain: explain how {name} works and why, in your own words.",
    3: "Apply: use {name} to solve a concrete problem, or write/trace code with it.",
    4: "Analyse: compare tradeoffs and explain how {name} behaves at scale and under failure.",
    5: "Design: design a solution using {name} under real constraints and justify the choices.",
}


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


@dataclass
class TrackSpec:
    id: str
    name: str
    description: str
    order_index: int
    weight: float
    diagnostic_level: int
    topics: list[TopicSpec]


def _parse_prereq(raw: str | dict, default_level: int) -> PrereqSpec:
    if isinstance(raw, dict):
        return PrereqSpec(raw["id"], int(raw.get("level", default_level)), float(raw.get("weight", 0.5)))
    if "@" in raw:
        prereq_id, level = raw.split("@", 1)
        return PrereqSpec(prereq_id.strip(), int(level), 0.5)
    return PrereqSpec(raw.strip(), default_level, 0.5)


def _parse_topic(t: dict, track_id: str, order_index: int, default_target: int, default_required: int) -> TopicSpec:
    for key in ("id", "name"):
        if key not in t:
            raise CurriculumError(f"topic in track '{track_id}' is missing '{key}'")
    levels = {str(k): str(v) for k, v in (t.get("levels") or {}).items()}
    for lvl, template in GENERIC_LEVELS.items():
        levels.setdefault(str(lvl), template.format(name=t["name"]))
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
    )


def parse_track(data: dict) -> TrackSpec:
    for key in ("id", "name", "topics"):
        if key not in data:
            raise CurriculumError(f"track is missing '{key}'")
    default_target = int(data.get("default_target_level", 3))
    default_required = int(data.get("default_required_level", 2))
    topics = [_parse_topic(t, data["id"], i, default_target, default_required) for i, t in enumerate(data["topics"])]
    return TrackSpec(
        id=data["id"],
        name=data["name"],
        description=str(data.get("description", "")).strip(),
        order_index=int(data.get("order", 0)),
        weight=float(data.get("weight", 1.0)),
        diagnostic_level=int(data.get("diagnostic_level", 2)),
        topics=topics,
    )


def read_custom_topics(curriculum_dir: Path, additions: Path | None = None) -> list[dict]:
    """Topics added outside the track files: approved curriculum research (curriculum/custom/)
    and, when given, the learner's own additions file (topics created by catch-ups)."""
    entries: list[dict] = []
    paths = sorted((curriculum_dir / "custom").glob("*.yaml"))
    if additions is not None and additions.exists():
        paths.append(additions)
    for path in paths:
        data = yaml.safe_load(path.read_text()) or {}
        entries += data.get("topics", [])
    return entries


def merge_custom(tracks: list[TrackSpec], entries: list[dict]) -> list[TrackSpec]:
    """Append custom topics to their tracks. An entry's `required_by: [{id, level}]` makes those
    existing topics depend on it (e.g. a gap found while answering one of their questions)."""
    by_id = {t.id: t for t in tracks}
    for e in entries:
        track = by_id.get(e.get("track", ""))
        if track is None:
            raise CurriculumError(f"custom topic '{e.get('id')}' names unknown track '{e.get('track')}'")
        track.topics.append(_parse_topic(e, track.id, len(track.topics), 3, 2))
    topics = {t.id: t for track in tracks for t in track.topics}
    for e in entries:
        for req in e.get("required_by", []):
            target = topics.get(req.get("id", ""))
            if target is None:
                raise CurriculumError(f"custom topic '{e.get('id')}' is required by unknown topic '{req.get('id')}'")
            target.prereqs.append(PrereqSpec(e["id"], int(req.get("level", 1)), float(req.get("weight", 0.75))))
    return tracks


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
            topics[topic.id] = topic

    for topic in topics.values():
        for p in topic.prereqs:
            if p.prereq_id not in topics:
                raise CurriculumError(f"{topic.id}: unknown prerequisite '{p.prereq_id}'")
            if p.prereq_id == topic.id:
                raise CurriculumError(f"{topic.id}: topic lists itself as a prerequisite")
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


def read_tracks(curriculum_dir: Path, extra_custom: list[dict] | None = None,
                additions: Path | None = None) -> list[TrackSpec]:
    """The curriculum: track files, custom topics, and the learner's additions file if given.

    `additions` is always passed explicitly (never read from settings here), so tests can't
    pick up a learner's real data. Every caller that syncs the database must pass it, or the
    learner's topics would lose their prerequisite edges.
    """
    files = sorted((curriculum_dir / "tracks").glob("*.yaml"))
    if not files:
        raise CurriculumError(f"no track files found in {curriculum_dir / 'tracks'}")
    tracks = []
    for path in files:
        with path.open() as f:
            try:
                tracks.append(parse_track(yaml.safe_load(f)))
            except CurriculumError as e:
                raise CurriculumError(f"{path.name}: {e}") from e
    merge_custom(tracks, read_custom_topics(curriculum_dir, additions) + (extra_custom or []))
    validate(tracks)
    return tracks


def _drop_unused_removed_topics(db: Session, current: set[str]) -> None:
    """Topics no longer in the curriculum (moved or renamed) leave the database if nothing of
    yours refers to them; ones you've studied stay, so your history is never lost."""
    from swe_tutor.db import models

    users = [getattr(models, name) for name in ("Mastery", "ReviewUnit", "Item", "Lesson", "Explanation",
                                                 "Resource", "LeetCodeProblem", "LearnerNote", "ProgressEvent",
                                                 "ReviewLog", "Catchup")]
    for topic in db.scalars(select(Topic).where(Topic.id.not_in(current))):
        if not any(db.scalars(select(m.topic_id).where(m.topic_id == topic.id).limit(1)).first() for m in users):
            db.delete(topic)
    db.flush()


def sync_to_db(db: Session, tracks: list[TrackSpec]) -> dict[str, int]:
    """Upsert tracks/topics and replace prerequisite edges. Returns counts."""
    for track in tracks:
        row = db.get(Track, track.id) or Track(id=track.id)
        row.name = track.name
        row.description = track.description
        row.order_index = track.order_index
        row.weight = track.weight
        row.diagnostic_level = track.diagnostic_level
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
            db.add(t)
    db.flush()

    db.execute(delete(Prerequisite))  # rebuilt below; first, so a removed topic has no links left
    _drop_unused_removed_topics(db, {t.id for track in tracks for t in track.topics})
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
    return {
        "tracks": len(tracks),
        "topics": sum(len(t.topics) for t in tracks),
        "prerequisites": edges,
    }


def load_curriculum(db: Session, curriculum_dir: Path, additions: Path | None = None) -> dict[str, int]:
    return sync_to_db(db, read_tracks(curriculum_dir, additions=additions))
