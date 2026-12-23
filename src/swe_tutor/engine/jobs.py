"""Long jobs you start from a button and can leave running: research, a review of your code, a lesson to write, project
ideas, a new subject's draft. Each has a thread of its own, so its request returns at once and you can go elsewhere.

What became of a job is a small file in `data/jobs/`, one for each thing a job can be about (this milestone's review, that
application's research), so a result waits there until you've seen it. They stay on this computer: `GET /jobs`, which the
header asks for every second while one runs, reads no database.

- Pressing again while one runs joins it: nothing is paid for twice.
- Quitting the app ends its threads. A file that says "running" with no thread behind it was cut short, and says so.
- A job works in the subject it was started in (scope.py), with a database session of its own, and commits before it asks
  Claude: a transaction left open for a minute would keep every answer you give meanwhile waiting."""

import json
import logging
import os
import re
import threading
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from swe_tutor import scope
from swe_tutor.config import get_settings
from swe_tutor.db import metrics
from swe_tutor.llm.client import LLMError

log = logging.getLogger(__name__)

# Tests run a job inside its request; the app gives it a thread.
RUN_IN_THREAD = True

STOPPED = "Personal Tutor was closed before this finished. Start it again."
CRASHED = "Something went wrong. Try again."


@dataclass
class Job:
    id: str
    kind: str  # what each is called, and where its result shows: frontend/src/jobs.ts
    about: str  # what it's about: an application's id, a milestone's, or the subject for one about all of it
    subject: str | None  # the subject it was started in
    title: str  # the name of what it's about, for the list
    started: str
    keep: bool = False  # its result is nowhere else: kept until it's used (`forget`)
    state: str = "running"  # then "done" or "failed"; "stopped" if the app was closed first
    finished: str | None = None
    seen: bool = False
    error: str = ""
    code: str = ""  # which error, as a request's reply says it (api/app.py)
    result: Any = None  # from the last run that gave one


_lock = threading.Lock()
_running: dict[Path, Job] = {}


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _folder() -> Path:
    return get_settings().data_dir / "jobs"


def _path(kind: str, about: str) -> Path:
    return _folder() / f"{kind}.{re.sub(r'[^A-Za-z0-9_-]', '_', about)}.json"


def _write(path: Path, job: Job) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(".part")
    part.write_text(json.dumps(asdict(job), indent=1), encoding="utf-8", newline="\n")
    os.replace(part, path)


def _read(path: Path) -> Job | None:
    try:
        job = Job(**json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError, TypeError):
        return None
    if job.state == "running" and path not in _running:
        job.state, job.error, job.code = "stopped", STOPPED, "stopped"
    return job


def start(kind: str, work: Callable[[], Any], about: object = "", title: str = "", keep: bool = False) -> dict[str, Any]:
    """Begin a job, or join the one already running about the same thing. `work` returns the result, as JSON."""
    subject = scope.requested()
    about = str(about) or subject or ""
    path = _path(kind, about)
    with _lock:
        if path in _running:
            return asdict(_running[path])
        last = _read(path)
        job = Job(id=uuid.uuid4().hex[:12], kind=kind, about=about, subject=subject, title=title, started=_now(), keep=keep,
                  result=last.result if last else None)
        _write(path, job)
        _running[path] = job
    if RUN_IN_THREAD:
        threading.Thread(target=_run, args=(path, job, work), name=f"job-{kind}", daemon=True).start()
    else:
        _run(path, job, work)
    with _lock:
        return asdict(job)


def _run(path: Path, job: Job, work: Callable[[], Any]) -> None:
    came: dict[str, Any] = {"state": "failed", "error": CRASHED, "code": "error"}
    try:
        with scope.use(job.subject), metrics.source(f"job:{job.kind}"):
            came = {"state": "done", "result": work()}
    except LLMError as e:
        came |= {"error": str(e), "code": e.code}
    except ValueError as e:
        came |= {"error": str(e), "code": "bad_request"}
    except Exception:
        log.exception("%s failed", job.kind)
    with _lock:
        for name, value in came.items():
            setattr(job, name, value)
        job.finished = _now()
        del _running[path]
        _write(path, job)


def running(kind: str, about: str) -> bool:
    return _path(kind, about) in _running


def listing() -> list[dict[str, Any]]:
    """The last job about each thing, the newest first."""
    with _lock:
        jobs = [job for path in _folder().glob("*.json") if (job := _read(path))]
    return [asdict(job) for job in sorted(jobs, key=lambda j: j.started, reverse=True)]


def see(job_id: str) -> None:
    """You've seen what became of it: the header stops saying so."""
    with _lock:
        for path in _folder().glob("*.json"):
            job = _read(path)
            if job and job.id == job_id and job.state != "running":
                job.seen = True
                _write(path, job)


def forget(kind: str, about: object = "") -> None:
    """What it gave has been used. (One looking again carries on.)"""
    path = _path(kind, str(about) or scope.requested() or "")
    with _lock:
        if job := _running.get(path):
            job.result = None
            _write(path, job)
        else:
            path.unlink(missing_ok=True)


def tidy() -> None:
    """As the app starts: what you've seen goes, unless it's kept nowhere else."""
    with _lock:
        for path in _folder().glob("*.json"):
            job = _read(path)
            if job and job.seen and not job.keep:
                path.unlink()
