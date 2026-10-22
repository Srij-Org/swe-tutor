"""FastAPI application: JSON API under /api, the built React app everywhere else."""

import logging
import threading
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from swe_tutor.api import content, learn, meta
from swe_tutor.config import get_settings
from swe_tutor.curriculum.loader import CurriculumError, load_curriculum
from swe_tutor.db.base import init_engine, session_scope
from swe_tutor.engine import leetcode, prepare, scheduler
from swe_tutor.llm.client import BudgetExceeded, LLMError, NoAPIKey, NoCredits, Refused

log = logging.getLogger(__name__)


def startup() -> None:
    settings = get_settings()
    init_engine(settings.db_path)
    with session_scope() as db:
        counts = load_curriculum(db, settings.curriculum_dir, settings.added_topics_path)
        leetcode.load_problems(db, settings.curriculum_dir)
        added = scheduler.ensure_units_for_learned(db)
        scheduler.load_parameters(db)
    try:
        with session_scope() as db:
            from swe_tutor.engine import session as sess

            if ended := sess.end_stale(db):
                log.info("ended %d sessions left open since yesterday or earlier", ended)
    except Exception:
        log.exception("ending stale sessions failed")
    rescored = False
    try:
        from swe_tutor.db.settings_store import get_setting
        from swe_tutor.engine import rescore

        with session_scope() as db:
            rescored = (get_setting(db, "rescore_version") or 0) < rescore.RESCORE_VERSION
            if credited := rescore.run_once(db, settings.db_path):
                log.info("re-scored past answers: %d levels now count as learned: %s", len(credited), credited)
    except Exception:
        rescored = False
        log.exception("re-scoring past answers failed; nothing was changed")
    log.info("curriculum loaded: %s", counts)
    threading.Thread(target=_fit_scheduler, name="fit-fsrs", daemon=True).start()
    if added:
        log.info("review schedules added for learned levels that had none: %s", added)
    try:
        from swe_tutor.vault.notes import get_vault

        vault = get_vault()
        vault.ensure()
        if settings.vault_sync_on_start and (vault.needs_upgrade() or rescored):
            # First start, new note types since the last version, or past answers re-marked
            # (mistakes, topic notes and the dashboard would still show the old marks): (re)write
            # every note in the background so the whole curriculum and concept graph appear in Obsidian.
            threading.Thread(target=_sync_vault, name="vault-sync", daemon=True).start()
    except OSError as e:
        from swe_tutor.vault.writer import record_error

        record_error(e)
        log.exception("couldn't create the vault at %s", settings.vault_dir)
    if settings.background_workers:
        from swe_tutor.llm import batch

        prepare.start()
        # Pick up overnight stock-up results now, then every 10 minutes.
        prepare.preparer.every(600, ("collect-batches",), batch.collect_batches)


def _fit_scheduler() -> None:
    """Refit the review scheduler to your reviews when there are enough new ones (rarely; slow)."""
    try:
        with session_scope() as db:
            if scheduler.fit_parameters(db) is not None:
                log.info("review scheduler fitted to your reviews")
    except Exception:
        log.exception("fitting the review scheduler failed; keeping its current parameters")


def _sync_vault() -> None:
    from swe_tutor.vault.notes import sync_all

    try:
        with session_scope() as db:
            counts = sync_all(db)
        log.info("vault synced: %s", counts)
    except Exception:
        log.exception("vault sync failed")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    startup()
    yield
    prepare.preparer.stop()


def create_app() -> FastAPI:
    app = FastAPI(title="SWE Tutor", lifespan=lifespan)
    app.include_router(meta.router, prefix="/api")
    app.include_router(learn.router, prefix="/api")
    app.include_router(content.router, prefix="/api")

    @app.exception_handler(NoAPIKey)
    async def no_key(_r: Request, e: NoAPIKey):
        return JSONResponse({"detail": str(e), "code": "no_api_key"}, status_code=400)

    @app.exception_handler(NoCredits)
    async def no_credits(_r: Request, e: NoCredits):
        return JSONResponse({"detail": str(e), "code": "billing"}, status_code=402)

    @app.exception_handler(BudgetExceeded)
    async def budget(_r: Request, e: BudgetExceeded):
        return JSONResponse({"detail": str(e), "code": "budget"}, status_code=402)

    @app.exception_handler(Refused)
    async def refused(_r: Request, e: Refused):
        return JSONResponse({"detail": str(e), "code": "refused"}, status_code=422)

    @app.exception_handler(LLMError)
    async def llm_error(_r: Request, e: LLMError):
        return JSONResponse({"detail": str(e), "code": "llm"}, status_code=502)

    @app.exception_handler(CurriculumError)
    async def curriculum_error(_r: Request, e: CurriculumError):
        return JSONResponse({"detail": f"Curriculum error: {e}", "code": "curriculum"}, status_code=400)

    @app.exception_handler(ValueError)
    async def value_error(_r: Request, e: ValueError):
        return JSONResponse({"detail": str(e), "code": "bad_request"}, status_code=400)

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    async def unknown_api(path: str):
        # Usually a page newer than the running server (the app was updated but not restarted).
        return JSONResponse({"detail": f"Unknown API endpoint /api/{path}. If you just updated SWE Tutor, "
                             "quit it and start it again.", "code": "not_found"}, status_code=404)

    dist = get_settings().frontend_dist
    if (dist / "index.html").exists():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str):
            candidate = (dist / path).resolve()
            if path and candidate.is_file() and dist.resolve() in candidate.parents:
                return FileResponse(candidate)
            return FileResponse(dist / "index.html")
    else:

        @app.get("/", include_in_schema=False)
        async def no_frontend():
            return JSONResponse({"detail": "Frontend not built. Run `make build` (or `pnpm -C frontend build`)."})

    return app


app = create_app()
