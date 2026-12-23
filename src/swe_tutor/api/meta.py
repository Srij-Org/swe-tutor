"""Status, Today, settings, stats and vault endpoints."""

import logging
import re
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.capabilities import caps, cloud
from swe_tutor.config import get_settings
from swe_tutor.curriculum.loader import is_drill_track, is_repo_track
from swe_tutor.curriculum.subjects import ACCENTS, SUBJECT_WEIGHTS, SWE_ID
from swe_tutor.curriculum.subjects import features as subject_features
from swe_tutor.db import meter
from swe_tutor.db.base import get_db
from swe_tutor.db.models import Project, ReviewUnit, StudySession, Subject, Track
from swe_tutor.db.settings_store import DEFAULTS, all_settings, get_setting, set_setting
from swe_tutor.engine import codebase, hard, interview, leetcode, mastery, pace, prepare, project_path, stats
from swe_tutor.engine import session as study
from swe_tutor.engine.frontier import compute_frontier, path_to
from swe_tutor.engine.graph import load_graph
from swe_tutor.llm.client import PRICES, budget_status, claude_ready, llm
from swe_tutor.runner import shell_runner
from swe_tutor.vault import catchup_sync

log = logging.getLogger(__name__)
router = APIRouter()

# "About you" (the learner_profile setting) goes into every system prompt: a paragraph, not an essay.
MAX_PROFILE_CHARS = 2000


def obsidian_uri(rel_path: str) -> str:
    vault = get_settings().vault_name
    return f"obsidian://open?vault={quote(vault)}&file={quote(rel_path.removesuffix('.md'))}"


def obsidian_problem() -> str | None:
    """Why the vault's obsidian:// links would fail on this computer (desktop.obsidian_problem). Nothing
    to check on the phone, or when the vault is named by hand because its folder is elsewhere."""
    from swe_tutor import desktop

    s = get_settings()
    if cloud() or s.vault_name_override:
        return None
    return desktop.obsidian_problem(s.vault_dir)


def served_build() -> str | None:
    """Which build of the pages is being served: the files index.html asks for, whose names change with what's in
    them. A window open since before a rebuild finds it's on another (frontend/src/build.ts)."""
    try:
        page = (get_settings().frontend_dist / "index.html").read_text(encoding="utf-8")
    except OSError:  # none built, or served by someone else (the phone's)
        return None
    return " ".join(re.findall(r'(?:src|href)="(/assets/[^"]+)"', page))


@router.get("/status")
def status(db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.vault.writer import vault_error

    s = get_settings()
    try:
        vault_exists = s.vault_dir.exists()
    except OSError:  # e.g. macOS privacy protection on ~/Documents
        vault_exists = False
    return {
        "api_key": bool(s.anthropic_api_key),
        # Claude can be asked: a key, or the Claude subscription chosen (llm/client.py claude_ready).
        "claude_ready": claude_ready(db),
        "vault_dir": str(s.vault_dir),
        "vault_name": s.vault_name,
        "vault_exists": vault_exists,
        "vault_error": vault_error(),
        # Obsidian hasn't opened the vault folder, so its links say "Vault not found".
        "vault_obsidian": obsidian_problem(),
        "onboarded": bool(get_setting(db, "onboarded")),
        "budget": budget_status(),
        "mode": s.mode,
        "capabilities": caps(),
        "vault_sync": catchup_sync.waiting(db),
        # The shared database's free reading allowance this month (db/meter.py); None on this computer's own file.
        "egress": meter.usage(db),
        "build": served_build(),
        # Shell questions need a bash (Git Bash on Windows): Settings says why they're off without one.
        "shell": not cloud() and shell_runner.available(),
        # Pages only some subjects use (interviews, codebases, ...): the ones the subjects you study have.
        "features": subject_features(db),
    }


@router.get("/today")
def today(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Today's page. Reading it starts nothing: it's fetched when you only point at a link to it. Once it's open, it
    asks for its session's questions to be written (POST /prepare)."""
    graph = load_graph(db)
    beliefs = mastery.mastery_map(db)
    edges, reach = mastery.topic_edges_and_reach(db, beliefs)
    now = datetime.now(UTC)
    units = db.query(ReviewUnit)
    if (scoped := graph.scope_topics()) is not None:  # only the subject you're in
        units = units.filter(ReviewUnit.topic_id.in_(scoped))
    due = units.filter(ReviewUnit.due <= now).count()
    due_tomorrow = units.filter(ReviewUnit.due <= now + timedelta(days=1)).count() - due
    goals = [g for g in get_setting(db, "goals") or [] if graph.in_scope(g)]
    has = subject_features(db)  # what isn't the subject you're in's is neither read nor sent
    applications = interview.active(db) if "interviews" in has else []
    steer = interview.steering(db, graph, edges, applications)
    resting, _ = pace.levels(db, edges, now, hard=set(hard.levels(db, beliefs=beliefs)))
    started = study._in_progress_topics(db)
    # A codebase's own topics are started from its page, not suggested here.
    full = [f for f in compute_frontier(graph, edges, started, goals=steer.goals) if not is_repo_track(f.track_id)]
    wip = study.open_topics(db, [f for f in full if (f.topic_id, f.level) not in resting])
    frontier = [
        f
        for f in full
        if (f.topic_id, f.level) not in resting and (f.in_progress or f.topic_id not in steer.held_back)
    ][:6]
    # Phone sessions resume on the phone, interview drills from their application (or Today's drill card).
    open_session = db.scalars(study.in_subject(
        select(StudySession)
        .where(
            StudySession.ended_at.is_(None),
            StudySession.started_at >= now - timedelta(hours=12),
            StudySession.kind.not_in(("pocket", "interview")),
        )
        .order_by(StudySession.started_at.desc()),
        graph,
    )).first()
    diagnosed = sorted(
        {
            s.track_id
            for s in db.scalars(
                select(StudySession).where(StudySession.kind == "diagnostic", StudySession.ended_at.is_not(None))
            )
            if s.track_id
        }
    )
    project = db.scalars(select(Project).where(Project.status == "active")).first() if "projects" in has else None
    next_milestone = next((m for m in project.milestones if m.status != "done"), None) if project else None
    # With no active project, the next one on the path that's open to start.
    path_next = (
        None
        if project or "projects" not in has
        else next(
            (
                p
                for p in project_path.path_status(db, graph, get_settings().curriculum_dir, edges)
                if p["state"] == "available"
            ),
            None,
        )
    )
    return {
        "streak": stats.streak(db),
        "minutes_today": stats.minutes_on(db, datetime.now().astimezone().date()),
        "minutes_this_week": stats.minutes_this_week(db),
        "weekly_target_minutes": get_setting(db, "weekly_target_minutes"),
        "due_reviews": due,
        "due_tomorrow": due_tomorrow,
        # The depth plan's limit on open topics: at it, sessions take started topics deeper.
        "wip": {"open": wip[0], "limit": wip[1], "paused": wip[0] >= wip[1]} if wip else None,
        # Topics parked for you this week, as they'd gone quiet with too many open (engine/pace.py quiet).
        "parked": sorted(({"topic_id": t, "name": graph.topics[t].name} for t, at in pace.parked_for_you(graph).items()
                          if at >= now - timedelta(days=7) and graph.active(t)), key=lambda t: t["name"]),
        "frontier": [
            {
                "topic_id": f.topic_id,
                "name": graph.topics[f.topic_id].name,
                "level": f.level,
                "target": graph.topics[f.topic_id].target_level,
                "testout_level": study.testout_level(graph.topics[f.topic_id], f.level - 1),
                "track": graph.tracks[f.track_id].name,
                "in_progress": f.in_progress,
                "toward_goal": f.toward_goal,
            }
            for f in frontier
        ],
        "goals": [
            {
                "id": g,
                "name": graph.topics[g].name,
                "edge": edges.get(g, 0),
                "target": graph.topics[g].target_level,
                "to_go": len(path_to(graph, edges, g)),
            }
            for g in goals
        ],
        # Interview prep: a drill suggestion per active application (engine/interview.py).
        "interviews": interview.today_cards(db, applications),
        # Codebases you're studying, each with a Study button (engine/codebase.py).
        "codebases": [codebase.summary(db, graph, r, edges) for r in codebase.active(db)]
        if "codebases" in has and not cloud() else [],
        "open_session": {"id": open_session.id, "kind": open_session.kind, **study._progress(open_session, edges)}
        if open_session
        else None,
        "diagnosed_tracks": diagnosed,
        "tracks": [
            {"id": t.id, "name": t.name}
            for t in sorted(graph.shown().tracks.values(), key=lambda t: t.order_index)
            if not is_repo_track(t.id) and not is_drill_track(t.id)
        ],
        "leetcode_due": len(leetcode.due_resolves(db)) if "leetcode" in has else 0,
        "leetcode_next": [leetcode.as_dict(p, reach) for p in leetcode.recommended(db, reach, 3)]
        if "leetcode" in has else [],
        "project": {
            "id": project.id,
            "title": project.title,
            "next_milestone": next_milestone.title if next_milestone else None,
            "milestone_description": next_milestone.description if next_milestone else "",
            "milestone_acceptance": next_milestone.acceptance if next_milestone else [],
            "milestones_done": sum(m.status == "done" for m in project.milestones),
            "milestones_total": len(project.milestones),
        }
        if project
        else None,
        "path_next": {k: path_next[k] for k in ("key", "title", "pitch", "est_hours")} if path_next else None,
        "budget": budget_status(),
        "api_key": claude_ready(db),  # Claude can be asked: a key or the subscription
        "onboarded": bool(get_setting(db, "onboarded")),
        "topics_done": sum(
            1 for t, e in edges.items() if t in graph.shown().topics and e >= graph.topics[t].target_level
        ),
        "topics_total": len(graph.shown().topics),
        "pace": pace.week(db, now),
        "resting": [
            {
                "topic_id": t,
                "name": graph.topics[t].name,
                "level": lvl,
                "until": r.until.isoformat(),
                "reason": r.reason,
            }
            for (t, lvl), r in sorted(resting.items(), key=lambda kv: kv[1].until)
            if t in graph.topics
        ],
    }


@router.get("/pulse")
def pulse(db: Session = Depends(get_db)) -> dict[str, Any]:
    """The few numbers every page shows (the menu, the brain's callouts, the palette), without the rest
    of /today, which only Today needs."""
    graph = load_graph(db)
    edges = mastery.topic_edges(db)
    now = datetime.now(UTC)
    ready = [f for f in compute_frontier(graph, edges) if not is_repo_track(f.track_id)]
    nxt = ready[0] if ready else None
    open_session = db.scalars(study.in_subject(
        select(StudySession)
        .where(
            StudySession.ended_at.is_(None),
            StudySession.started_at >= now - timedelta(hours=12),
            StudySession.kind.not_in(("pocket", "interview")),
        )
        .order_by(StudySession.started_at.desc()),
        graph,
    )).first()
    return {
        "streak": stats.streak(db),
        "minutes_today": stats.minutes_on(db, datetime.now().astimezone().date()),
        "minutes_this_week": stats.minutes_this_week(db),
        "weekly_target_minutes": get_setting(db, "weekly_target_minutes"),
        "onboarded": bool(get_setting(db, "onboarded")),
        "open_session": {"id": open_session.id, "kind": open_session.kind, **study._progress(open_session, edges)}
        if open_session
        else None,
        "ready": len(ready),  # topics you could start or take further now
        "frontier": [
            {
                "topic_id": nxt.topic_id,
                "name": graph.topics[nxt.topic_id].name,
                "level": nxt.level,
                "target": graph.topics[nxt.topic_id].target_level,
                "testout_level": study.testout_level(graph.topics[nxt.topic_id], nxt.level - 1),
                "track": graph.tracks[nxt.track_id].name,
                "in_progress": nxt.in_progress,
                "toward_goal": nxt.toward_goal,
            }
        ]
        if nxt
        else [],
    }


@router.get("/settings")
def read_settings(db: Session = Depends(get_db)) -> dict[str, Any]:
    return {"settings": all_settings(db), "models_available": list(PRICES), "defaults": DEFAULTS}


class SettingsUpdate(BaseModel):
    settings: dict[str, Any]


@router.put("/settings")
def update_settings(body: SettingsUpdate, db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.capabilities import CLOUD_SETTINGS, MacOnly, cloud

    for key, value in body.settings.items():
        if key not in DEFAULTS:
            raise ValueError(f"Unknown setting '{key}'")
        if cloud() and key not in CLOUD_SETTINGS:
            raise MacOnly(f"Changing '{key}'")
        if key in ("subject_settings", "last_subject", meter.KEY):
            raise ValueError(f"'{key}' is kept by the app: change a subject's own settings while in it")
        if key == "subject_budget_usd" and value is not None and not (
            isinstance(value, int | float) and not isinstance(value, bool) and 0 < value <= 10_000
        ):
            raise ValueError("A subject's monthly limit is an amount in dollars, or none")
        if key == "accent" and value is not None and value not in ACCENTS:
            raise ValueError(f"The accent is one of: {', '.join(ACCENTS)}")
        if key == "models":
            unknown = [m for m in value.values() if m not in PRICES]
            if unknown:
                raise ValueError(f"Unknown model(s): {', '.join(unknown)}")
        if key == "claude_backend" and value not in ("api", "subscription"):
            raise ValueError("Claude answers through 'api' or 'subscription'")
        if key == "subscription_fallback" and not isinstance(value, bool):
            raise ValueError("Falling back to API credits is on or off")
        if key == "generation_concurrency" and not (isinstance(value, int) and 1 <= value <= 8):
            raise ValueError("Questions written in parallel must be between 1 and 8")
        if key == "learner_profile" and not (isinstance(value, str) and len(value) <= MAX_PROFILE_CHARS):
            raise ValueError(f"About you can be up to {MAX_PROFILE_CHARS} characters")
        if key == "strong_tracks":
            known = {t.id for t in db.scalars(select(Track))}
            if not isinstance(value, list) or any(t not in known for t in value):
                raise ValueError("Strong tracks must be track ids from the curriculum")
        if key == "active_subjects":
            known = {sub.id for sub in db.scalars(select(Subject))} | {SWE_ID}
            if not isinstance(value, list) or not value or any(sub not in known for sub in value):
                raise ValueError("Choose at least one subject, from the ones you have")
        if key == "subject_weights":
            known = {sub.id for sub in db.scalars(select(Subject))} | {SWE_ID}
            if not isinstance(value, dict) or any(k not in known or v not in SUBJECT_WEIGHTS for k, v in value.items()):
                raise ValueError("Each subject's share of your time is a little, balanced or mostly")
        if key == "reminder_time" and not (isinstance(value, str) and re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", value)):
            raise ValueError("The reminder time is HH:MM, like 19:30")
        if key == "shelved_tracks":
            known = {t.id for t in db.scalars(select(Track))}
            if not isinstance(value, list) or any(t not in known for t in value):
                raise ValueError("Shelved tracks must be track ids from the curriculum")
        if key == "depth_plan":
            from swe_tutor.curriculum import depth

            value = depth.validate(value, {t.id for t in db.scalars(select(Track))})
        set_setting(db, key, value)
        if key == "claude_backend":
            from swe_tutor.llm import claude_code

            claude_code.reset()  # switched (back) on: try the subscription at once
            prepare.preparer.unblock()
        if key == "depth_plan":  # every topic's target follows it
            from swe_tutor.curriculum.loader import load_curriculum

            settings = get_settings()
            load_curriculum(db, settings.curriculum_dir, settings.added_topics_path)
    return {"settings": all_settings(db)}


def _key_changed() -> None:
    get_settings.cache_clear()
    llm.reset()
    prepare.preparer.unblock()  # jobs waiting for a key can run now


def json_only(request: Request) -> None:
    """Only this app's own pages can call a route with this: they send JSON, and a browser won't
    send JSON to another site without a CORS check this server never passes. (A page on another
    site can still send a body with no Content-Type, which FastAPI would read as JSON.)"""
    if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
        raise HTTPException(415, "Send JSON")


@router.get("/settings/claude-code")
def claude_code_status() -> dict[str, Any]:
    """Whether Claude Code is installed and signed in, for "Use my Claude subscription"."""
    from swe_tutor.capabilities import need
    from swe_tutor.llm import claude_code

    need("settings_edit", "Using your Claude subscription")
    return claude_code.status()


@router.post("/settings/reload-key")
def reload_key() -> dict[str, bool]:
    """Re-read .env after the user adds their API key by hand, without restarting."""
    _key_changed()
    return {"api_key": bool(get_settings().anthropic_api_key)}


class ApiKey(BaseModel):
    key: str


def clean_key(raw: str) -> str:
    """The key out of what was pasted: tolerates spaces, quotes and a leading ANTHROPIC_API_KEY=."""
    key = raw.strip().removeprefix("ANTHROPIC_API_KEY=").strip().strip("'\"").strip()
    if not key:
        raise ValueError("Paste your API key first.")
    if not key.startswith("sk-ant-") or not re.fullmatch(r"[A-Za-z0-9_\-]+", key):
        raise ValueError(
            "That doesn't look like an Anthropic API key: they start with sk-ant- and have no spaces. "
            "Copy it again from the Claude Console."
        )
    return key


@router.post("/settings/api-key", dependencies=[Depends(json_only)])
def save_api_key(body: ApiKey) -> dict[str, bool]:
    """Save the key pasted on the Welcome page or in Settings to .env, once Anthropic accepts it,
    so nobody has to find and edit a hidden file. `checked` is false when Anthropic couldn't be
    reached to check it (it's saved anyway)."""
    from swe_tutor.capabilities import need
    from swe_tutor.config import save_api_key as write_key
    from swe_tutor.llm.client import check_key

    need("settings_edit", "Changing the API key")
    key = clean_key(body.key)
    checked = check_key(key)
    write_key(key)
    _key_changed()
    # The key now in .env applies at once, even if this server was started with ANTHROPIC_API_KEY set.
    get_settings().anthropic_api_key = key
    return {"api_key": True, "checked": checked}


class EgressReading(BaseModel):
    used_gb: float = Field(ge=0, le=1000)
    cycle_day: int = Field(ge=1, le=28)


@router.post("/settings/egress", dependencies=[Depends(json_only)])
def record_egress(body: EgressReading, db: Session = Depends(get_db)) -> dict[str, Any] | None:
    """What Supabase's Usage page says this billing month has used: the meter counts on from it."""
    if not meter.metered(db):
        raise ValueError("Your data is a file on this computer: nothing is metered")
    meter.record_reading(db, round(body.used_gb * 10**9), body.cycle_day)
    return meter.usage(db)


class Quit(BaseModel):
    confirm: bool


@router.post("/shutdown", dependencies=[Depends(json_only)])
def shutdown(body: Quit, bg: BackgroundTasks) -> dict[str, bool]:
    """Stop the local server; the Dock launcher starts it again. JSON only (`json_only`), so a page
    on another site can't trigger it."""
    if body.confirm:
        bg.add_task(_stop_server)
    return {"stopping": body.confirm}


def _stop_server() -> None:
    import signal

    # As if Ctrl+C were pressed: uvicorn's own handler shuts down cleanly. Not os.kill(pid, SIGINT),
    # which on Windows ends the process outright.
    signal.raise_signal(signal.SIGINT)


@router.get("/reminder.ics")
def reminder(request: Request, db: Session = Depends(get_db)) -> Response:
    """A daily study reminder for your calendar: it goes off even with the app closed, and a synced
    calendar takes it to your phone (engine/forecast.py reminder_ics)."""
    from swe_tutor.engine import forecast

    ics = forecast.reminder_ics(get_setting(db, "reminder_time") or "19:00", str(request.base_url))
    return Response(
        ics,
        media_type="text/calendar",
        headers={"Content-Disposition": 'attachment; filename="personal-tutor-reminder.ics"'},
    )


@router.get("/stats")
def get_stats(db: Session = Depends(get_db)) -> dict[str, Any]:
    graph = load_graph(db)
    return {
        "calibration": stats.calibration(db),
        "activity": stats.activity(db),
        "retention": stats.retention(db),
        "tracks": stats.track_progress(db, graph.shown()),
        "weak_spots": stats.weak_spots(db, graph.shown()),
        "spend": stats.spend(db),
        "budget": budget_status(),
        "streak": stats.streak(db),
    }


@router.get("/progress")
def get_progress(db: Session = Depends(get_db)) -> dict[str, Any]:
    """The Progress tab: growth, consistency, accuracy, best and worst topics, milestones."""
    return stats.progress(db, load_graph(db).shown())


@router.post("/vault/sync")
def vault_sync(db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.vault.notes import sync_all
    from swe_tutor.vault.writer import record_error, vault_error

    try:
        return sync_all(db, commit=bool(get_setting(db, "vault_git_autocommit")))
    except OSError as e:
        record_error(e)
        raise ValueError(vault_error()) from e


@router.post("/vault/open")
def vault_open(body: dict[str, str]) -> dict[str, str]:
    """Open a note (or the vault) in the Obsidian app."""
    from swe_tutor import desktop

    problem = obsidian_problem()
    if problem:  # opening would only show Obsidian's "Vault not found"
        raise ValueError(problem)
    from swe_tutor import scope
    from swe_tutor.vault import notes

    # The dashboard of the subject you're in (each has its own folder in the vault).
    uri = obsidian_uri(body.get("path") or notes.in_subject(scope.requested(), f"{notes.DASHBOARD}.md"))
    try:
        desktop.open_uri(uri)
    except OSError:  # no app registered for obsidian:// (Obsidian not installed): the page shows the link
        log.warning("couldn't open %s", uri)
    return {"uri": uri}
