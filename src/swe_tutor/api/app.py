"""FastAPI application: JSON API under /api, the built React app everywhere else."""

import hashlib
import logging
import mimetypes
import threading
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from swe_tutor.api import codebases, content, interviews, jobs, learn, meta, pocket, subjects
from swe_tutor.capabilities import MacOnly, cloud
from swe_tutor.config import get_settings
from swe_tutor.curriculum.loader import CurriculumError, load_curriculum
from swe_tutor.db.base import init_engine, session_scope
from swe_tutor.engine import gates, prepare, scheduler, switch_on
from swe_tutor.llm.client import LLMError
from swe_tutor.scope import SubjectScope

log = logging.getLogger(__name__)

# How long the last write may take as the app stops: a database that has stopped answering would never finish it.
LAST_WRITE_S = 3.0


def startup() -> None:
    settings = get_settings()
    init_engine(settings.db_url)
    with session_scope() as db:
        counts = load_curriculum(db, settings.curriculum_dir, settings.added_topics_path)
        switch_on.load_content(db)  # what the subjects you study bring with them
        added = scheduler.ensure_units_for_learned(db)
        scheduler.load_parameters(db)
    if not cloud():
        # Lost levels from before losing one stopped its reviews: back to learning (on the Mac only,
        # where the full scan doesn't cost the shared database's transfer allowance on every start).
        with session_scope() as db:
            scheduler.drop_units_for_unlearned(db)
            scheduler.backfill_produced(db)  # once: which learned levels have a produced answer
            gates.backfill(db)  # once: which have a practice answer, an applied one, each key concept
        try:
            from swe_tutor.engine import repo_import

            with session_scope() as db:
                repo_import.import_on_start(db, settings.repos_dir, settings.curriculum_dir, settings.added_topics_path)
        except Exception:
            log.exception("importing codebases failed; nothing was changed")
        try:
            from swe_tutor.engine import lesson_help

            with session_scope() as db:
                lesson_help.prune_expired(db)  # help cards past their 30 days, never kept
        except Exception:
            log.exception("clearing old lesson help failed; nothing was changed")
        from swe_tutor.engine import jobs as long_jobs

        long_jobs.tidy()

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
    try:
        with session_scope() as db:
            if unconfirmed := scheduler.reconcile_confirmed(db):
                # Their notes and the dashboard still show them confirmed: rewritten below.
                rescored = True
                log.info("%d levels were confirmed only by implicit credit; now awaiting a review of their own: %s",
                         len(unconfirmed), unconfirmed)
    except Exception:
        log.exception("reconciling confirmed levels failed; nothing was changed")
    if not cloud():  # a full scan, so on the Mac only (like the levels lost, above)
        try:
            from swe_tutor.engine import history

            with session_scope() as db:
                if missing := history.reconcile(db):
                    log.info("%d changes to levels were missing from their history, now recorded: %s", len(missing), missing)
        except Exception:
            log.exception("reconciling the history of levels failed; nothing was changed")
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
            threading.Thread(target=switch_on.sync_notes, name="vault-sync", daemon=True).start()
        else:
            _setup_obsidian(vault)
    except OSError as e:
        from swe_tutor.vault.writer import record_error

        record_error(e)
        log.exception("couldn't create the vault at %s", settings.vault_dir)
    if settings.background_workers:
        from swe_tutor.llm import batch

        prepare.start()
        # Pick up overnight stock-up results now, then every 10 minutes.
        prepare.preparer.every(600, ("collect-batches",), batch.collect_batches)
        from swe_tutor.db.snapshot import snapshot_if_due

        # The shared database's backup every three days, as a SQLite file on this Mac (checked hourly).
        prepare.preparer.every(3600, ("snapshot",), snapshot_if_due)
        from swe_tutor.db import meter

        # What was read from the shared database, added to the billing month's count.
        prepare.preparer.every(meter.FLUSH_EVERY_S, ("egress-meter",), meter.flush)
        from swe_tutor.vault import catchup_sync

        # Notes for what changed on the phone: now, then every 10 minutes.
        prepare.preparer.every(600, ("vault-catch-up",), catchup_sync.run_now)
        if not cloud():
            from swe_tutor.llm import quality

            # Unused questions from before their rubrics were checked and concepts filled in, a few at a time.
            prepare.preparer.every(quality.EVERY_S, ("check-bank",), quality.check_bank)
            from swe_tutor.engine import own_questions

            # Your own interview questions that were being prepared when the app last stopped.
            with session_scope() as db:
                own_questions.resume(db)


def _fit_scheduler() -> None:
    """Refit the review scheduler to your reviews when there are enough new ones (rarely; slow)."""
    try:
        with session_scope() as db:
            if scheduler.fit_parameters(db) is not None:
                log.info("review scheduler fitted to your reviews")
    except Exception:
        log.exception("fitting the review scheduler failed; keeping its current parameters")


def _setup_obsidian(vault) -> None:
    """Graph views for the subjects you study, and plugins installed since (the full sync does this too)."""
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.vault.notes import setup_obsidian

    try:
        with session_scope() as db:
            setup_obsidian(db, load_graph(db).shown(), vault)
    except Exception:
        log.exception("setting up Obsidian's graph views failed")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if cloud():
        from swe_tutor.api import cloud as cloud_app

        cloud_app.startup()
        yield
        return
    from swe_tutor.db import metrics

    with metrics.source("startup"):
        startup()
    yield
    prepare.preparer.stop()
    last = threading.Thread(target=_store_reading, name="egress-meter-last", daemon=True)
    last.start()
    last.join(LAST_WRITE_S)


def _store_reading() -> None:
    from swe_tutor.db import meter

    try:
        meter.flush()
    except Exception:
        log.exception("couldn't store how much was read from the shared database")


# Requests making more queries than this are logged (each is a round trip on the shared Postgres).
SLOW_PAGE_QUERIES = 60


class Assets(StaticFiles):
    """The app's own files. One that's gone isn't to be kept as missing: a later build may bring it back, and
    vercel.json has a phone keep whatever it's told about these for a year."""

    async def get_response(self, path, scope):
        try:
            return await super().get_response(path, scope)
        except HTTPException as e:
            raise HTTPException(e.status_code, e.detail, {"Cache-Control": "no-store"}) from e


def own_file(path: Path, headers: dict[str, str] | None = None) -> Response:
    """The app's page, or a file beside it, labelled (its ETag) by what's in it, and with no date. FileResponse goes by
    the file's date and size, but Vercel gives every file one date, and a new build's page is often the last one's
    size: a browser asking whether its copy was current was told it was, and stayed on the old build."""
    body = path.read_bytes()
    label = hashlib.md5(body, usedforsecurity=False).hexdigest()
    return Response(body, headers={"ETag": f'"{label}"', **(headers or {})},
                    media_type=mimetypes.guess_type(path.name)[0] or "text/plain")


def create_app() -> FastAPI:
    app = FastAPI(title="Personal Tutor", lifespan=lifespan)
    app.add_middleware(SubjectScope)  # the subject the request is in (scope.py)
    @app.middleware("http")
    async def query_cost(request: Request, call_next):
        from swe_tutor.db import metrics

        with metrics.counting() as cost, metrics.source(metrics.route_label(request.method, request.url.path)):
            response = await call_next(request)
        if cloud():
            from swe_tutor.db import meter

            await run_in_threadpool(meter.flush_phone)
        if request.url.path.startswith("/api/"):
            response.headers["X-DB-Queries"] = str(cost.queries)
            response.headers["X-DB-Ms"] = f"{cost.ms:.0f}"
            response.headers["X-DB-Bytes"] = str(cost.bytes)
            if cost.queries > SLOW_PAGE_QUERIES:
                log.info("%s %s: %d queries, %.0f ms in the database", request.method, request.url.path,
                         cost.queries, cost.ms)
        return response

    if cloud():
        from swe_tutor.api import cloud as cloud_app

        cloud_app.install(app)
    app.include_router(meta.router, prefix="/api")
    app.include_router(pocket.router, prefix="/api")
    app.include_router(learn.router, prefix="/api")
    app.include_router(content.router, prefix="/api")
    app.include_router(interviews.router, prefix="/api")
    app.include_router(codebases.router, prefix="/api")
    app.include_router(subjects.router, prefix="/api")
    app.include_router(jobs.router, prefix="/api")

    @app.exception_handler(MacOnly)
    async def mac_only(_r: Request, e: MacOnly):
        return JSONResponse({"detail": str(e), "code": "mac_only"}, status_code=403)

    @app.exception_handler(LLMError)
    async def llm_error(_r: Request, e: LLMError):
        return JSONResponse({"detail": str(e), "code": e.code}, status_code=e.status)

    @app.exception_handler(CurriculumError)
    async def curriculum_error(_r: Request, e: CurriculumError):
        return JSONResponse({"detail": f"Curriculum error: {e}", "code": "curriculum"}, status_code=400)

    @app.exception_handler(ValueError)
    async def value_error(_r: Request, e: ValueError):
        return JSONResponse({"detail": str(e), "code": "bad_request"}, status_code=400)

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"], include_in_schema=False)
    async def unknown_api(path: str):
        # Usually a page newer than the running server (the app was updated but not restarted).
        return JSONResponse({"detail": f"Unknown API endpoint /api/{path}. If you just updated Personal Tutor, "
                             "quit it and start it again.", "code": "not_found"}, status_code=404)

    dist = get_settings().frontend_dist
    if (dist / "index.html").exists():
        app.mount("/assets", Assets(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str):
            candidate = (dist / path).resolve()
            if path and candidate.is_file() and dist.resolve() in candidate.parents:
                return own_file(candidate)
            # A browser asks about the page itself every time (its scripts it keeps, by their hashed names),
            # so an update shows on the next load, also on a phone's Home Screen app.
            return own_file(dist / "index.html", {"Cache-Control": "no-cache"})
    else:

        @app.get("/", include_in_schema=False)
        async def no_frontend():
            return JSONResponse({"detail": "Frontend not built. Run `make build` (or `pnpm -C frontend build`)."})

    return app


app = create_app()
