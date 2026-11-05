"""Interview prep: applications, their profiles, your CV and the exclusion list (Mac only: none of
these routes are on the phone's allowlist, so the CV and job descriptions never leave the Mac's
API)."""

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.capabilities import need
from swe_tutor.db.base import get_db
from swe_tutor.db.models import JobApplication, LearnerDocument
from swe_tutor.db.settings_store import set_setting
from swe_tutor.engine import interview, mastery
from swe_tutor.engine.graph import load_graph

router = APIRouter()

MAX_TEXT = 60_000


def _app(db: Session, app_id: int) -> JobApplication:
    need("interviews", "Interview prep")
    app = db.get(JobApplication, app_id)
    if app is None:
        raise HTTPException(404, "Application not found")
    return app


@router.get("/interviews")
def list_applications(db: Session = Depends(get_db)) -> dict[str, Any]:
    need("interviews", "Interview prep")
    apps = list(db.scalars(select(JobApplication).order_by(JobApplication.status, JobApplication.created_at.desc())))
    return {"applications": [interview.summary(a) for a in apps],
            "has_cv": bool(interview.cv_text(db).strip()),
            "exclusions": interview.exclusions(db)}


class NewApplication(BaseModel):
    company: str
    role: str
    job_description: str = ""


@router.post("/interviews")
def create_application(body: NewApplication, db: Session = Depends(get_db)) -> dict[str, Any]:
    need("interviews", "Interview prep")
    company, role = " ".join(body.company.split()), " ".join(body.role.split())
    if not company or not role:
        raise HTTPException(422, "An application needs a company and a role.")
    app = JobApplication(company=company[:120], role=role[:160], job_description=body.job_description[:MAX_TEXT],
                         source="manual", profile={}, state={}, debriefs=[])
    db.add(app)
    db.flush()
    return interview.summary(app)


@router.get("/interviews/cv")
def read_cv(db: Session = Depends(get_db)) -> dict[str, Any]:
    need("interviews", "Interview prep")
    doc = db.scalars(select(LearnerDocument).where(LearnerDocument.kind == "cv")).first()
    return {"text": doc.text if doc else "", "updated_at": doc.updated_at.isoformat() if doc else None}


class CVBody(BaseModel):
    text: str


@router.put("/interviews/cv")
def save_cv(body: CVBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    need("interviews", "Interview prep")
    doc = db.scalars(select(LearnerDocument).where(LearnerDocument.kind == "cv")).first()
    if doc is None:
        doc = LearnerDocument(kind="cv")
        db.add(doc)
    doc.text = body.text[:MAX_TEXT]
    doc.updated_at = datetime.now(UTC)
    db.flush()
    return {"text": doc.text, "updated_at": doc.updated_at.isoformat()}


class ExclusionsBody(BaseModel):
    exclusions: list[dict[str, Any]]


@router.put("/interviews/exclusions")
def save_exclusions(body: ExclusionsBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """What today's interviews don't ask: left out of interview questions, and (for the listed
    topics you haven't started) held back from daily sessions while an application is active."""
    need("interviews", "Interview prep")
    fitted = interview.fit_exclusions(load_graph(db), body.exclusions)
    set_setting(db, "interview_exclusions", fitted)
    return {"exclusions": fitted}


def detail(db: Session, app: JobApplication) -> dict[str, Any]:
    graph = load_graph(db)
    edges = mastery.topic_edges(db)
    profile = app.profile or {}
    focus = [{**f, "name": graph.topics[f["topic_id"]].name, "track": graph.tracks[graph.topics[f["topic_id"]].track_id].name,
              "edge": edges.get(f["topic_id"], 0), "target": graph.topics[f["topic_id"]].target_level}
             for f in profile.get("focus", []) if f["topic_id"] in graph.topics]
    from swe_tutor.db.models import StudySession

    drill = db.scalars(select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind == "interview")).first()
    return {**interview.summary(app), "job_description": app.job_description, "profile": profile, "focus": focus,
            "researched_at": app.researched_at.isoformat() if app.researched_at else None,
            "reviewed_at": app.reviewed_at.isoformat() if app.reviewed_at else None,
            "debriefs": app.debriefs or [], "edited_in_app": bool((app.state or {}).get("edited_in_app")),
            "readiness": interview.readiness(graph, app, edges), "history": interview.history(db, app),
            "due": interview.due_resolves(db, app),
            "open_session_id": drill.id if drill and (drill.state.get("interview") or {}).get("application_id") == app.id
            else None}


@router.get("/interviews/{app_id}")
def read_application(app_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    return detail(db, _app(db, app_id))


class ApplicationUpdate(BaseModel):
    company: str | None = None
    role: str | None = None
    job_description: str | None = None
    profile: dict[str, Any] | None = None
    reviewed: bool | None = None
    status: str | None = None


@router.patch("/interviews/{app_id}")
def update_application(app_id: int, body: ApplicationUpdate, db: Session = Depends(get_db)) -> dict[str, Any]:
    app = _app(db, app_id)
    warnings: list[str] = []
    if body.company is not None and body.company.strip():
        app.company = " ".join(body.company.split())[:120]
    if body.role is not None and body.role.strip():
        app.role = " ".join(body.role.split())[:160]
    if body.job_description is not None:
        app.job_description = body.job_description[:MAX_TEXT]
    if body.profile is not None:
        fitted = interview.fit_profile(load_graph(db), body.profile)
        app.profile, warnings = fitted.profile, fitted.warnings
        # An imported profile you've changed keeps your changes when its file changes.
        app.state = {**(app.state or {}), "edited_in_app": True}
    if body.reviewed is not None:
        app.reviewed_at = datetime.now(UTC) if body.reviewed else None
    if body.status is not None:
        if body.status not in interview.STATUSES:
            raise HTTPException(422, f"Status must be one of {', '.join(interview.STATUSES)}.")
        app.status = body.status
        app.archived_at = datetime.now(UTC) if body.status == "archived" else None
    db.flush()
    return {**detail(db, app), "warnings": warnings}


@router.post("/interviews/import")
def import_profiles(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Import the profile files in data/interviews/profiles/ (no API calls): new applications,
    changed profiles, and starter questions not imported before."""
    need("interviews", "Interview prep")
    from swe_tutor.config import get_settings
    from swe_tutor.engine import interview_import

    d = get_settings().interviews_dir
    report = interview_import.import_profiles(db, load_graph(db), d / "profiles", d / "inbox")
    return {**report.as_dict(), "folder": str(d)}


class ProposalsBody(BaseModel):
    approve: list[str] = []
    dismiss: list[str] = []


@router.post("/interviews/{app_id}/proposals")
def decide_proposals(app_id: int, body: ProposalsBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Add approved missing skills to your curriculum (and this application's focus); dismiss others."""
    app = _app(db, app_id)
    added = interview.decide_proposals(db, app, body.approve, body.dismiss)
    return {**detail(db, app), "added": added}


@router.post("/interviews/{app_id}/drill")
def start_drill(app_id: int, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Start an open-ended drill for the application (an open drill ends first)."""
    from swe_tutor.engine import prepare

    app = _app(db, app_id)
    try:
        s = interview.start_drill(db, app)
    except ValueError as e:
        raise HTTPException(409, str(e)) from e
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id}


class DebriefBody(BaseModel):
    held_on: str = ""
    questions: list[dict[str, Any]]


@router.post("/interviews/{app_id}/debriefs")
def add_debrief(app_id: int, body: DebriefBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """After a real interview: log what you were asked. It joins the profile and comes up next in drills."""
    app = _app(db, app_id)
    try:
        interview.add_debrief(app, body.held_on, body.questions)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    db.flush()
    return detail(db, app)


@router.post("/interviews/{app_id}/research")
def research(app_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Research the company's current interviews on the web (uses API credits; stops when the
    monthly budget is spent). The new profile needs checking before drills use it."""
    from swe_tutor.llm import interview_research

    app = _app(db, app_id)
    profile, warnings = interview_research.research(db, load_graph(db), app)
    old = {p.get("id"): p.get("status") for p in (app.profile or {}).get("proposals", [])}
    profile["proposals"] = [{**p, "status": old.get(p["id"]) or "proposed"} for p in profile.get("proposals", [])]
    app.profile = profile
    app.researched_at = datetime.now(UTC)
    app.reviewed_at = None
    app.source = "researched"
    # Researched here: a changed import file won't overwrite it.
    app.state = {**(app.state or {}), "edited_in_app": True}
    db.flush()
    return {**detail(db, app), "warnings": warnings}
