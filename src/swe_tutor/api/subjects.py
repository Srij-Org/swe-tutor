"""Your subjects: which you study, and new ones drafted by Claude (llm/subject_builder.py)."""

from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from swe_tutor.config import get_settings
from swe_tutor.curriculum.subjects import SWE_ID
from swe_tutor.db.base import get_db
from swe_tutor.db.models import Subject, Topic, Track
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.llm import subject_builder as builder

router = APIRouter()


def _draft(slug: str) -> Path:
    folder = builder.drafts_dir(get_settings().data_dir) / slug
    if builder.slugify(slug) != slug or not folder.is_dir():
        raise builder.DraftError("No such draft")
    return folder


@router.get("/subjects")
def list_subjects(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Every subject you have, which you're studying, and the drafts waiting to be added."""
    active = list(get_setting(db, "active_subjects") or [SWE_ID])
    counts = dict(
        db.execute(
            select(Track.subject_id, func.count(Topic.id))
            .join(Topic, Topic.track_id == Track.id)
            .group_by(Track.subject_id)
        ).all()
    )
    rows = sorted(db.scalars(select(Subject)), key=lambda s: (s.order_index, s.id))
    weights = get_setting(db, "subject_weights") or {}
    tracks = {t.id: t for t in db.execute(select(Track.id, Track.name, Track.description)).all()}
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
                "weight": weights.get(s.id, 1.0),
                "features": list((s.data or {}).get("features") or []),
                # Where a beginner starts: the Welcome page offers these.
                "starts": [
                    {"id": t, "name": tracks[t].name, "description": tracks[t].description}
                    for t in (s.data or {}).get("starts") or []
                    if t in tracks
                ],
            }
            for s in rows
        ],
        "drafts": drafts,
    }


class ActiveBody(BaseModel):
    active: bool


@router.put("/subjects/{subject_id}")
def set_active(subject_id: str, body: ActiveBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Start or stop studying a subject. Stopping keeps everything you learned: its reviews wait."""
    if db.get(Subject, subject_id) is None:
        raise builder.DraftError("No such subject")
    active = [s for s in get_setting(db, "active_subjects") or [SWE_ID] if s != subject_id]
    if body.active:
        active.append(subject_id)
    if not active:
        raise builder.DraftError("Keep at least one subject to study")
    set_setting(db, "active_subjects", active)
    db.commit()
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
    return out
