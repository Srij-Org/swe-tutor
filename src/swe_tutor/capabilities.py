"""What this deployment can do: everything on the Mac, reviews only on the phone's.

The phone's deployment (TUTOR_MODE=cloud, on Vercel) has no code runners, no Obsidian vault and
no background threads, and nothing it doesn't need is reachable from the internet: its API is an
allowlist (CLOUD_ROUTES), and the engine refuses Mac-only work even if a route slips through.
"""

import re
from functools import lru_cache

from swe_tutor.config import get_settings

# Everything the Mac can do that the phone's deployment can't.
MAC_ONLY = ("runners", "vault", "workers", "lessons", "tutor", "projects", "library", "map", "curriculum",
            "shutdown", "settings_edit", "interviews", "codebases")


class MacOnly(RuntimeError):
    """Work that needs the Mac (running code, writing the vault, ...), asked of the phone's deployment."""

    def __init__(self, what: str):
        super().__init__(f"{what} needs your computer: it isn't available on the phone.")
        self.what = what


def cloud() -> bool:
    return get_settings().mode == "cloud"


def torch_installed() -> bool:
    """PyTorch is the optional `ml` extra (pyproject.toml). The phone's deployment never has it."""
    if cloud():
        return False
    import importlib.util

    return importlib.util.find_spec("torch") is not None


def caps() -> dict[str, bool]:
    on_mac = not cloud()
    return {**{c: on_mac for c in MAC_ONLY}, "pocket": True, "cloud": not on_mac, "torch": torch_installed()}


def need(capability: str, what: str) -> None:
    """Raise MacOnly unless this deployment can do `capability`."""
    if not caps()[capability]:
        raise MacOnly(what)


# The phone's whole API: method and path. Session routes are further limited to phone sessions.
CLOUD_ROUTES = [
    ("GET", r"/api/(status|health|auth)"),
    ("POST", r"/api/(login|logout|logout-all)"),
    ("GET", r"/api/pocket/today"),
    ("POST", r"/api/sessions/pocket"),
    ("GET", r"/api/sessions/\d+/(current|past/\d+)"),
    ("POST", r"/api/sessions/\d+/(answer|next|skip|end|active)"),
    ("POST", r"/api/attempts/\d+/(dispute|slip)"),
    ("GET", r"/api/(progress|stats|graph|brain|settings|progression)"),
    ("PUT", r"/api/settings"),
    ("GET", r"/api/topics/[\w-]+"),
    ("GET", r"/api/topics/[\w-]+/notes"),
    # Your subjects, and switching one on or off; adding one (Claude drafting it) needs the Mac.
    ("GET", r"/api/subjects"),
    ("PUT", r"/api/subjects/[\w-]+"),
    ("GET", r"/api/prepare/status"),
    ("GET", r"/api/cron/daily"),
    ("POST", r"/api/cron/tick"),
]
# Settings the phone may change; the rest (models, budget, API key) only on the Mac.
CLOUD_SETTINGS = {"weekly_target_minutes"}


@lru_cache
def _compiled() -> list[tuple[str, re.Pattern]]:
    return [(m, re.compile(p + r"/?")) for m, p in CLOUD_ROUTES]


def cloud_allows(method: str, path: str) -> bool:
    if not path.startswith("/api/"):
        return True  # the page itself and its assets
    return any(m == method and p.fullmatch(path) for m, p in _compiled())
