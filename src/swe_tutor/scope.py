"""Which subject a request is in. Each subject is its own space: the app on a device is in one of them
(the frontend's switcher), and every request says which in the `X-Tutor-Subject` header. Middleware
puts it in a context variable for the request; `engine/graph.load_graph` reads it, so everything built
on the graph (sessions, the frontier, pages, the vault) sees only that subject.

No header (background work, older pages, tests) means no scope: every subject you're studying, as
before subjects had spaces of their own. A subject you aren't studying is ignored the same way."""

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

HEADER = "x-tutor-subject"

_requested: ContextVar[str | None] = ContextVar("tutor_subject", default=None)


def requested() -> str | None:
    """The subject this request asked for, unchecked (`load_graph` and `current` check it)."""
    return _requested.get()


@contextmanager
def use(subject: str | None) -> Iterator[None]:
    """Run as if in `subject` (tests, and background work for one subject)."""
    token = _requested.set(subject)
    try:
        yield
    finally:
        _requested.reset(token)


def current(db: Any) -> str | None:
    """The subject this request is in, if it's one you're studying; None for no scope."""
    from swe_tutor.curriculum.subjects import active

    sid = requested()
    return sid if sid and sid in active(db) else None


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
        token = _requested.set(value or None)
        try:
            await self.app(scope, receive, send)
        finally:
            _requested.reset(token)
