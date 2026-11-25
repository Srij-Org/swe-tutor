"""The phone's deployment (TUTOR_MODE=cloud, on Vercel): how it starts and what guards its API.

It starts light: no migrations, curriculum sync or re-scoring (the Mac does those to the shared
database), no worker threads, no vault. Every API request passes `guard`:
1. only the phone's routes exist (capabilities.CLOUD_ROUTES); the rest answer 403;
2. sign-in: the cookie from api/auth, except for signing in itself and the health check;
   scheduled calls (Vercel cron, Supabase pg_cron) carry the cron secret instead;
3. a change (anything but GET) must come from this site's own pages (Origin), so another site
   can't make a signed-in browser do it;
4. the shared database must be at this code's migration or later (the Mac migrates it).
"""

import hmac
import logging
import os
import time
from typing import Any

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from swe_tutor.capabilities import cloud_allows
from swe_tutor.config import get_settings
from swe_tutor.db.base import init_engine, session_scope

log = logging.getLogger(__name__)

router = APIRouter()

PUBLIC = {"/api/login", "/api/health", "/api/auth"}
# The sign-out epoch and the schema check are re-read at most this often (seconds) per instance.
RECHECK = 60.0
_cache: dict[str, Any] = {"epoch": None, "epoch_at": 0.0, "schema": None, "schema_at": 0.0}


def startup() -> None:
    settings = get_settings()
    os.environ["TZ"] = settings.timezone  # "today", streaks and the study log are in your time zone
    if hasattr(time, "tzset"):  # Unix only; the phone runs on Linux, but tests may run on Windows
        time.tzset()
    init_engine(settings.db_url, migrate=False, serverless=True)
    from swe_tutor.engine import scheduler

    try:
        with session_scope() as db:
            scheduler.load_parameters(db)
        log.info("phone deployment ready: schema %s", _schema_state(force=True))
    except Exception:  # noqa: BLE001  (a paused or unreachable database: /api/health says so)
        log.exception("couldn't reach the shared database at startup")


def _schema_state(force: bool = False) -> str:
    if force or time.monotonic() - _cache["schema_at"] > RECHECK or _cache["schema"] != "current":
        from swe_tutor.db.base import get_engine
        from swe_tutor.db.migrate import current_revision
        from swe_tutor.db.schema_head import schema_state

        _cache["schema"] = schema_state(current_revision(get_engine()))
        _cache["schema_at"] = time.monotonic()
    return _cache["schema"]


def _epoch() -> int:
    if _cache["epoch"] is None or time.monotonic() - _cache["epoch_at"] > RECHECK:
        from swe_tutor.db.settings_store import get_setting

        with session_scope() as db:
            _cache["epoch"] = int(get_setting(db, "auth_epoch") or 0)
        _cache["epoch_at"] = time.monotonic()
    return _cache["epoch"]


def forget_epoch() -> None:
    _cache["epoch"] = None


def cron_ok(request: Request) -> bool:
    secret = get_settings().cron_secret
    given = request.headers.get("authorization", "")
    return bool(secret) and hmac.compare_digest(given, f"Bearer {secret}")


def _same_origin(request: Request) -> bool:
    origin = request.headers.get("origin")
    if origin is None:
        return False
    host = request.headers.get("x-forwarded-host") or request.headers.get("host", "")
    return origin in (f"https://{host}", f"http://{host}") and (origin.startswith("https://") or host.startswith(
        ("localhost", "127.0.0.1", "testserver")))


def _deny(status: int, code: str, detail: str) -> JSONResponse:
    return JSONResponse({"detail": detail, "code": code}, status_code=status)


def install(app: FastAPI) -> None:
    from swe_tutor.api import auth

    app.include_router(auth.router, prefix="/api")
    app.include_router(router, prefix="/api")

    @app.middleware("http")
    async def guard(request: Request, call_next):
        path, method = request.url.path, request.method
        if not path.startswith("/api/"):
            return await call_next(request)
        if not cloud_allows(method, path):
            return _deny(403, "mac_only", "That needs your computer: it isn't available on the phone.")
        settings = get_settings()
        if path != "/api/health" and not (settings.session_secret and settings.auth_password_hash):
            return _deny(503, "setup", "Sign-in isn't set up: add TUTOR_SESSION_SECRET and TUTOR_AUTH_PASSWORD_HASH to "
                                       "this deployment's environment variables (docs/PHONE.md).")
        if path.startswith("/api/cron/"):
            if not cron_ok(request):
                return _deny(401, "cron", "Scheduled calls need the cron secret.")
        else:
            if path not in PUBLIC:
                epoch = await run_in_threadpool(_epoch)
                if not auth.cookie_valid(request.cookies.get(auth.COOKIE), epoch):
                    return _deny(401, "auth", "Sign in first.")
            if method != "GET" and not _same_origin(request):
                return _deny(403, "origin", "That request didn't come from this site.")
        if path != "/api/health" and await run_in_threadpool(_schema_state) == "behind":
            return _deny(503, "schema", "The database is waiting for an update from your computer: start SWE "
                                        "Tutor on your computer once, then try again.")
        response = await call_next(request)
        if path in ("/api/logout-all",):
            forget_epoch()
        return response


@router.get("/health")
def health() -> dict[str, Any]:
    """Up, and can reach the database (Supabase pauses a free project after a week unused)."""
    from sqlalchemy import text

    try:
        with session_scope() as db:
            db.execute(text("SELECT 1"))
        return {"ok": True, "schema": _schema_state()}
    except Exception as e:  # noqa: BLE001
        log.warning("database unreachable: %s", e)
        return JSONResponse({"ok": False, "detail": "The database can't be reached (if it's been a week, Supabase "
                                                    "may have paused it: restore it from its dashboard)."},
                            status_code=503)


@router.get("/cron/daily")
def cron_daily() -> dict[str, Any]:
    """Once a day (Vercel cron): keep the database awake and tidy up."""
    from swe_tutor.api.auth import prune_attempts
    from swe_tutor.db import leases

    with session_scope() as db:
        prune_attempts(db)
    return {"leases_pruned": leases.prune()}


# The tick plans again within the same few hours only if something changed: reviews come due as the
# day goes on, so each window gets one look even when nothing else happens.
TICK_WINDOW_HOURS = 3


def tick_mark(db) -> dict[str, Any]:
    """What the next phone session's plan depends on, in a few tiny queries: new answers, questions
    and sessions, a session ending, and the time of day (in windows)."""
    from datetime import datetime

    from sqlalchemy import func, select

    from swe_tutor.db.models import Attempt, Item, StudySession

    now = datetime.now().astimezone()
    ended = db.scalar(select(func.max(StudySession.ended_at)))
    return {"attempt": db.scalar(select(func.coalesce(func.max(Attempt.id), 0))),
            "item": db.scalar(select(func.coalesce(func.max(Item.id), 0))),
            "session": db.scalar(select(func.coalesce(func.max(StudySession.id), 0))),
            "ended": ended.isoformat() if ended else "",
            "window": f"{now.date().isoformat()} {now.hour // TICK_WINDOW_HOURS}"}


@router.post("/cron/tick")
def cron_tick() -> dict[str, Any]:
    """Every few minutes (Supabase pg_cron): collect overnight phone questions, then make sure the
    next phone session's questions are written. Planning reads much of the database, which the free
    plan counts as egress, so a tick where nothing changed since the last one stops here."""
    from swe_tutor.db.settings_store import get_setting, set_setting
    from swe_tutor.engine import prepare
    from swe_tutor.llm import batch

    collected = batch.collect_batches(scope="phone", budget_s=120.0)
    with session_scope() as db:
        if not collected and get_setting(db, "cloud_tick_mark") == tick_mark(db):
            return {"collected": 0, "prepared": 0, "unchanged": True}
    prepared = prepare.prepare_planned()
    with session_scope() as db:
        set_setting(db, "cloud_tick_mark", tick_mark(db))  # after: the questions it wrote count as seen
    return {"collected": collected, "prepared": prepared}
