"""Which subject a request is in. Each subject is its own space: the app on a device is in one of them
(the frontend's switcher), and every request says which in the `X-Tutor-Subject` header. Middleware
puts it in a context variable for the request; `engine/graph.load_graph` reads it, so everything built
on the graph (sessions, the frontier, pages, the vault) sees only that subject.

No header (background work, older pages, tests) means no scope: every subject you're studying, as
before subjects had spaces of their own. A subject you aren't studying is ignored the same way."""

from collections.abc import Collection, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

HEADER = "x-tutor-subject"

class _Asked:
    """A request's subject, and (once looked up) whether it's one you're studying. One object per
    request, shared by the copies of the context its thread-pool work and background tasks run in,
    so the check costs one query a request at most (`check`)."""

    def __init__(self, subject: str | None) -> None:
        self.subject = subject
        self.checked: tuple[str | None] | None = None


_requested: ContextVar[_Asked | None] = ContextVar("tutor_subject", default=None)


def requested() -> str | None:
    """The subject this request asked for, unchecked (`load_graph` and `current` check it)."""
    asked = _requested.get()
    return asked.subject if asked else None


@contextmanager
def use(subject: str | None) -> Iterator[None]:
    """Run as if in `subject` (tests, and background work for one subject)."""
    token = _requested.set(_Asked(subject))
    try:
        yield
    finally:
        _requested.reset(token)


def check(studying: Collection[str]) -> str | None:
    """The subject this request is in, if it's in `studying`. Whatever has just read or changed the subjects
    you're studying (`load_graph`, `set_setting`) says so here, and `current` needn't look them up."""
    asked = _requested.get()
    if asked is None or not asked.subject:
        return None
    asked.checked = (asked.subject if asked.subject in studying else None,)
    return asked.checked[0]


def current(db: Any) -> str | None:
    """The subject this request is in, if it's one you're studying; None for no scope."""
    from swe_tutor.curriculum.subjects import active

    asked = _requested.get()
    if asked is None or not asked.subject:
        return None
    return asked.checked[0] if asked.checked is not None else check(active(db))


class SubjectScope:
    """ASGI middleware: the request's `X-Tutor-Subject` header into the context variable. Plain ASGI
    (not BaseHTTPMiddleware) so the value reaches sync endpoints in the thread pool and background
    tasks, which run inside the same call."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        raw = dict(scope.get("headers") or []).get(HEADER.encode())
        value = raw.decode("latin-1").strip() if raw else ""
        token = _requested.set(_Asked(value or None))
        try:
            await self.app(scope, receive, send)
        finally:
            _requested.reset(token)
