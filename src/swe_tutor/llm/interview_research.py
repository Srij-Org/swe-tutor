"""The optional in-app research for an application (the Interviews page's "Research on the web"
button). Profiles usually come from files written outside the app at no API cost
(engine/interview_import.py); this costs credits, so it's non-essential: it stops when the monthly
budget is spent.

Claude searches the web for the company's current process, then the write-up is turned into a
profile and fitted to the curriculum (engine/interview.fit_profile). A reported question whose
source the search never returned loses its source (it shows as unverified), and proposals for
missing skills are checked against the map as curriculum research's are.
"""

from datetime import UTC, datetime
from typing import Any

from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import is_drill_track
from swe_tutor.db.base import session_scope
from swe_tutor.db.models import JobApplication
from swe_tutor.engine import interview
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.resources import WEB_SEARCH_TOOL, _collect_urls
from swe_tutor.llm.schemas import InterviewProfileDraft

SEARCH_TOOL = {**WEB_SEARCH_TOOL, "max_uses": 8}


def research_request(graph: Graph, app: JobApplication, cv: str, exclusions: list[dict[str, Any]]) -> str:
    outline = []
    for track in sorted(graph.tracks.values(), key=lambda t: t.order_index):
        if is_drill_track(track.id):
            continue  # taught only in interview drills
        outline.append(f"{track.name}: " + ", ".join(f"{t} ({graph.topics[t].name})" for t in graph.track_topics(track.id)))
    leave_out = "; ".join(e["label"] for e in exclusions)
    parts = [f"Company: {app.company}", f"Role: {app.role}"]
    if app.job_description.strip():
        parts.append(f"Job description:\n{app.job_description.strip()[:6000]}")
    if cv.strip():
        parts.append(f"The learner's CV (for the level they're applying at only):\n{cv.strip()[:2500]}")
    parts += [f"Not asked in today's interviews (leave out): {leave_out or 'nothing listed'}",
              "Curriculum outline (track: topic ids with names):\n" + "\n".join(outline)]
    return "\n\n".join(parts)


def research(db: Session, graph: Graph, app: JobApplication) -> tuple[dict[str, Any], list[str]]:
    """A fresh profile for the application, and warnings about what was left out."""
    from swe_tutor.config import get_settings
    from swe_tutor.curriculum.concepts import read_concepts
    from swe_tutor.llm import curriculum_research

    request = research_request(graph, app, interview.cv_text(db), interview.exclusions(db))
    db.commit()  # never hold a write lock during a Claude call
    result = llm.text("interview_research", prompts.INTERVIEW_RESEARCHER, [{"role": "user", "content": request}],
                      tools=[SEARCH_TOOL])
    if not result.text.strip():
        raise LLMError("The research came back empty. Try again.")
    seen: set[str] = set()
    _collect_urls([b.model_dump() for b in result.message.content if getattr(b, "type", "") != "text"], seen)
    draft = llm.structured("interview_structure", "Turn the interview research below into the profile. Keep topic "
                           "ids and URLs exactly as written.", result.text, InterviewProfileDraft, max_tokens=12000)
    raw = {
        "summary": draft.summary, "level": draft.level,
        "rounds": [{"type": r.type, "count": r.count, "minutes": r.minutes, "ml": r.ml, "notes": r.notes,
                    "format": {"can_run_code": r.can_run_code, "ai_allowed": r.ai_allowed, "editor": r.editor}}
                   for r in draft.rounds],
        "focus": [f.model_dump() for f in draft.focus],
        "bar": {"coding": draft.bar_coding, "design": draft.bar_design, "knowledge": draft.bar_knowledge},
        "reported": [], "sources": [{"title": "", "url": u, "accessed": ""} for u in draft.sources if u.rstrip("/") in seen],
    }
    warnings = []
    for q in draft.reported:
        entry = q.model_dump()
        if q.source_url.rstrip("/") not in seen:
            entry |= {"source_url": "", "source_title": "unverified"}
            warnings.append(f"'{q.title}': its source wasn't among the search results, so it's marked unverified.")
        if q.leetcode_slug:
            entry["url"] = f"https://leetcode.com/problems/{q.leetcode_slug}/"
        raw["reported"].append(entry)
    fitted = interview.fit_profile(graph, raw)
    settings = get_settings()
    concept_ids = {c.id for c in read_concepts(settings.curriculum_dir, settings.added_topics_path)}
    proposals = curriculum_research.fit(graph, draft.proposals, concept_ids)
    fitted.profile["proposals"] = [{**p.model_dump(), "status": "proposed"} for p in proposals]
    return fitted.profile, warnings + fitted.warnings


def update(app_id: int) -> dict[str, Any]:
    """Research an application and give it the new profile, to check before drills use it. What was left out is returned."""
    with session_scope() as db:
        app = db.get(JobApplication, app_id)
        profile, warnings = research(db, load_graph(db), app)
        db.refresh(app)  # you may have drilled for it meanwhile
        old = {p.get("id"): p.get("status") for p in (app.profile or {}).get("proposals", [])}
        profile["proposals"] = [{**p, "status": old.get(p["id"]) or "proposed"} for p in profile.get("proposals", [])]
        app.profile = profile
        app.researched_at = datetime.now(UTC)
        app.reviewed_at = None
        app.source = "researched"
        # Researched here: a changed import file won't overwrite it.
        app.state = {**(app.state or {}), "edited_in_app": True}
    return {"warnings": warnings}
