"""Your subjects: which you study, and new ones drafted by Claude (llm/subject_builder.py)."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from swe_tutor.capabilities import cloud
from swe_tutor.config import get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.subjects import ACCENTS, SWE_ID
from swe_tutor.db.base import get_db
from swe_tutor.db.models import ReviewUnit, Setting, Subject, Topic, Track
from swe_tutor.db.settings_store import DEFAULTS, get_setting, set_setting
from swe_tutor.engine import switch_on
from swe_tutor.engine.frontier import is_unlocked, missing_prereqs
from swe_tutor.engine.graph import curriculum_graph
from swe_tutor.llm import subject_builder as builder

router = APIRouter()


def _draft(slug: str) -> Path:
    folder = builder.drafts_dir(get_settings().data_dir) / slug
    if builder.slugify(slug) != slug or not folder.is_dir():
        raise builder.DraftError("No such draft")
    return folder


def accent_of(subject_id: str, own: dict[str, Any], position: int, named: str | None = None) -> str:
    """A subject's accent colour: the one you chose, else the one its file names, else its own
    (software engineering's orange; the others the next presets, in their order after it), so
    each space looks like itself."""
    for accent in (own.get("accent"), named):
        if accent in ACCENTS:
            return accent
    return ACCENTS[0] if subject_id == SWE_ID else ACCENTS[1 + (position - 1) % (len(ACCENTS) - 1)]


@router.get("/subjects")
def list_subjects(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Every subject you have: which you're studying, how many reviews wait in each (the header's
    switcher), its accent and whether you've been welcomed to it; and the drafts waiting to be added."""
    # Every setting this needs in one query: software engineering's own are the plain rows.
    keys = ("active_subjects", "subject_settings", "shelved_tracks", "accent", "onboarded")
    stored = {s.key: s.value for s in db.scalars(select(Setting).where(Setting.key.in_(keys)))}
    active = list(stored.get("active_subjects", DEFAULTS["active_subjects"]) or [])
    own = {**(stored.get("subject_settings") or {}),
           SWE_ID: {k: stored[k] for k in ("accent", "onboarded") if k in stored}}
    due = dict(
        db.execute(
            select(Track.subject_id, func.count(ReviewUnit.topic_id.distinct()))
            .join(Topic, Topic.track_id == Track.id)
            .join(ReviewUnit, ReviewUnit.topic_id == Topic.id)
            .where(ReviewUnit.due <= datetime.now(UTC), Track.id.not_in(stored.get("shelved_tracks") or []))
            .group_by(Track.subject_id)
        ).all()
    )
    counts = dict(
        db.execute(
            select(Track.subject_id, func.count(Topic.id))
            .join(Topic, Topic.track_id == Track.id)
            .group_by(Track.subject_id)
        ).all()
    )
    rows = sorted(db.scalars(select(Subject)), key=lambda s: (s.order_index, s.id))
    # A subject that names its accent has no place in the count, so adding one never recolours the others.
    named = {s.id: (s.data or {}).get("accent") for s in rows}
    place = {s: i for i, s in enumerate(s.id for s in rows if named[s.id] not in ACCENTS)}
    tracks = {t.id: t for t in db.execute(select(Track.id, Track.name, Track.description)).all()}
    # Only a subject's welcome says what opens a locked start, so only one waiting for it looks.
    waiting = any(not (own.get(s) or {}).get("onboarded") for s in active)
    graph = curriculum_graph(db) if waiting else None

    def opens_after(track_id: str) -> list[str]:
        first = graph.track_topics(track_id) if graph else []
        if any(is_unlocked(graph, {}, t) for t in first):
            return []
        return [graph.topics[t].name for t, _ in missing_prereqs(graph, {}, first[0])] if first else []

    drafts_dir = builder.drafts_dir(get_settings().data_dir)
    drafts = []
    for folder in sorted(drafts_dir.glob("*/")) if drafts_dir.is_dir() else []:
        try:
            status = builder.read_status(folder)
        except builder.DraftError:
            continue
        drafts.append(
            {"slug": folder.name, "state": status.get("state"), "what": status.get("request", {}).get("what", "")}
        )
    return {
        "subjects": [
            {
                "id": s.id,
                "name": s.name,
                "description": s.description,
                "style": s.style,
                "builtin": s.builtin,
                "active": s.id in active,
                "topics": counts.get(s.id, 0),
                # Topics with a review due now (as a session counts them: one per topic).
                "due": due.get(s.id, 0),
                "accent": accent_of(s.id, own.get(s.id) or {}, place.get(s.id, 0), named[s.id]),
                "onboarded": bool((own.get(s.id) or {}).get("onboarded", False)),
                "features": list((s.data or {}).get("features") or []),
                # Where a beginner starts: the Welcome page offers these.
                "starts": [
                    {"id": t, "name": tracks[t].name, "description": tracks[t].description, "opens_after": opens_after(t)}
                    for t in (s.data or {}).get("starts") or []
                    if t in tracks
                ],
            }
            for s in rows
        ],
        "drafts": drafts,
    }


def _set_up(db: Session) -> bool:
    """Whether you've been through a subject's welcome: until then a choice can be undone, leaving none."""
    own = get_setting(db, "subject_settings") or {}
    row = db.get(Setting, "onboarded")  # software engineering's own is the plain row
    return bool(row and row.value) or any(s.get("onboarded") for s in own.values())


class ActiveBody(BaseModel):
    active: bool


@router.put("/subjects/{subject_id}")
def set_active(subject_id: str, body: ActiveBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Start or stop studying a subject. Stopping keeps everything you learned: its reviews wait."""
    if db.get(Subject, subject_id) is None:
        raise builder.DraftError("No such subject")
    active = [s for s in subjects.active(db) if s != subject_id]
    if body.active:
        active.append(subject_id)
    if not active and _set_up(db):
        raise builder.DraftError("Keep at least one subject to study")
    set_setting(db, "active_subjects", active)
    db.flush()
    if body.active and not cloud():
        switch_on.load_content(db)
    db.commit()
    if body.active:
        switch_on.write_notes()
    return {"active_subjects": active}


class DraftBody(BaseModel):
    what: str
    why: str = ""
    known: str = ""
    depth: Literal["light", "standard", "deep"] = "standard"


@router.get("/subjects/estimate")
def estimate(depth: Literal["light", "standard", "deep"] = "standard") -> dict[str, Any]:
    """Roughly what drafting a subject costs, shown before you start."""
    return builder.estimate(depth)


@router.post("/subjects/drafts")
def start_draft(body: DraftBody) -> dict[str, Any]:
    """Start drafting a subject. Poll GET /subjects/drafts/<slug> until it's ready (a minute or two)."""
    settings = get_settings()
    slug = builder.start(settings.data_dir, settings.curriculum_dir, body.what, body.why, body.known, body.depth)
    return builder.preview(builder.drafts_dir(settings.data_dir) / slug)


@router.get("/subjects/drafts/{slug}")
def get_draft(slug: str) -> dict[str, Any]:
    return builder.preview(_draft(slug))


class DraftChange(BaseModel):
    name: str | None = None
    remove_topic: str | None = None
    depth: Literal["lighter", "deeper"] | None = None


@router.patch("/subjects/drafts/{slug}")
def change_draft(slug: str, body: DraftChange) -> dict[str, Any]:
    """Rename it, take a topic out, or make every topic lighter or deeper."""
    settings, folder = get_settings(), _draft(slug)
    if body.name is not None:
        builder.rename(folder, body.name, settings.curriculum_dir, settings.data_dir)
    if body.remove_topic:
        builder.remove_topic(folder, body.remove_topic, settings.curriculum_dir, settings.data_dir)
    if body.depth:
        builder.change_depth(folder, body.depth, settings.curriculum_dir, settings.data_dir)
    return builder.preview(folder)


@router.delete("/subjects/drafts/{slug}")
def delete_draft(slug: str) -> dict[str, bool]:
    builder.discard(_draft(slug))
    return {"ok": True}


@router.post("/subjects/drafts/{slug}/add")
def add_draft(slug: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Add the draft to your subjects and start studying it."""
    settings = get_settings()
    out = builder.add(db, _draft(slug), settings.curriculum_dir, settings.data_dir)
    db.commit()
    switch_on.write_notes()
    return out
