"""Obsidian settings the tutor sets up: graph views, bookmarks and a CSS snippet.

The graph of a 200-topic curriculum is a hairball when every note is shown at once: concepts,
lessons, logs and the dashboard all link across tracks. So the default graph is a filtered
knowledge map (topics around their track's hub, coloured by status), and a bookmark group
holds one-click views for the rest (Obsidian's graph bookmarks store a whole set of graph
options). A CSS snippet makes link lines faint, so the nodes and their colours stand out.

All of this is written once per SETUP_VERSION, merged with what's there (your own colour
groups, bookmarks and snippets are kept). After that it's yours: the tutor doesn't undo your
tweaks until a new version of this setup ships.
"""

import json
import time
from pathlib import Path
from typing import Any

SETUP_VERSION = 1
VERSION_FILE = ".swe-tutor-graph-version"
SNIPPET = "swe-tutor-graph"
BOOKMARK_GROUP = "SWE Tutor"
# Notes worth one click from the bookmarks pane: (path in the vault, title).
BOOKMARKED_NOTES = [("00 Dashboard.md", "Dashboard"), ("Curriculum map.canvas", "Curriculum map"),
                    ("Mistakes.md", "Mistakes")]


def _rgb(hex_colour: str) -> int:
    return int(hex_colour.lstrip("#"), 16)


def _group(query: str, hex_colour: str) -> dict[str, Any]:
    return {"query": query, "color": {"a": 1, "rgb": _rgb(hex_colour)}}


# The same colours as the status icons in the notes (🟢 🟡 🔴 ⚪); not-started is a dark slate
# so the curriculum still ahead recedes and what you're learning stands out.
TRACKS = _group("path:Tracks", "#3b82f6")
CONCEPTS = _group("path:Concepts", "#06b6d4")
STATUS = [
    _group("tag:#status/done", "#22c55e"),
    _group("tag:#status/learning", "#f59e0b"),
    _group("tag:#status/to-learn", "#f43f5e"),
    _group("tag:#status/not-started", "#3f4b5e"),
]
EXTRAS = [
    _group("path:Lessons", "#8b5cf6"),
    _group("path:Sessions", "#64748b"),
    _group("path:Projects", "#ec4899"),
    _group('file:"00 Dashboard" OR file:Mistakes OR file:Resources', "#e2e8f0"),
]
# Colour-group queries the tutor has ever written, so a new setup replaces them without
# touching groups you added yourself.
TUTOR_QUERIES = {g["query"] for g in [TRACKS, CONCEPTS, *STATUS, *EXTRAS]} | {
    "tag:#status/done", "tag:#status/learning", "tag:#status/to-learn", "tag:#status/not-started",
    "path:Lessons", "path:Tracks", "path:Sessions", "path:Projects",
}

# Everything that isn't part of the knowledge map itself.
NOT_THE_MAP = '-path:Sessions -path:Lessons -path:Projects -path:Concepts -file:"00 Dashboard" -file:Mistakes -file:Resources'

BASE: dict[str, Any] = {
    "collapse-filter": True,
    "search": "",
    "showTags": False,
    "showAttachments": False,
    "hideUnresolved": True,
    "showOrphans": False,
    "collapse-color-groups": True,
    "colorGroups": [],
    "collapse-display": True,
    "showArrow": False,
    "textFadeMultiplier": 0,
    "nodeSizeMultiplier": 1.1,
    "lineSizeMultiplier": 0.6,
    "collapse-forces": True,
    "centerStrength": 0.45,
    "repelStrength": 14,
    "linkStrength": 0.6,
    "linkDistance": 120,
    "close": True,
}

VIEWS: dict[str, dict[str, Any]] = {
    "🗺️ Knowledge map": {**BASE, "search": NOT_THE_MAP, "colorGroups": [TRACKS, *STATUS]},
    "🧠 What I know": {
        **BASE,
        "search": "path:Tracks OR (path:Topics -tag:#status/not-started)",
        "colorGroups": [TRACKS, *STATUS],
        "nodeSizeMultiplier": 1.4,
        "centerStrength": 0.6,
        "linkDistance": 90,
    },
    "🧩 Concept web": {
        **BASE,
        "search": "path:Concepts OR (path:Topics -tag:#status/not-started)",
        "colorGroups": [CONCEPTS, *STATUS],
        "linkDistance": 100,
    },
    "🕸️ Everything": {
        **BASE,
        "showOrphans": True,
        "colorGroups": [TRACKS, CONCEPTS, *STATUS, *EXTRAS],
        "lineSizeMultiplier": 0.5,
        "repelStrength": 12,
        "linkDistance": 150,
    },
}
DEFAULT_VIEW = "🗺️ Knowledge map"

CSS = """/* SWE Tutor: a calmer graph view. Faint link lines let the coloured nodes stand out;
   hovering a note highlights its connections. Turn it off in Settings → Appearance →
   CSS snippets. */
.graph-view.color-line { color: rgba(148, 163, 184, 0.16); }
.theme-light .graph-view.color-line { color: rgba(71, 85, 105, 0.18); }
.graph-view.color-line-highlight { color: rgb(167, 139, 250); }
.graph-view.color-fill-highlight { color: rgb(196, 181, 253); }
.graph-view.color-fill { color: rgb(100, 116, 139); }
.graph-view.color-fill-unresolved { color: rgba(100, 116, 139, 0.35); }
.theme-dark .graph-view.color-text { color: rgb(226, 232, 240); }
"""


def _load(path: Path) -> dict[str, Any] | None:
    """A JSON settings file, {} when missing, None when unreadable (never clobber those)."""
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _save(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False))


def setup(root: Path) -> bool:
    """Write the graph views, bookmarks and snippet if this setup version hasn't been applied.
    Returns True when something was written."""
    marker = root / VERSION_FILE
    try:
        if int(marker.read_text().strip()) >= SETUP_VERSION:
            return False
    except (OSError, ValueError):
        pass
    config = root / ".obsidian"

    graph = _load(config / "graph.json")
    if graph is not None:
        yours = [g for g in graph.get("colorGroups", []) if isinstance(g, dict) and g.get("query") not in TUTOR_QUERIES]
        default = VIEWS[DEFAULT_VIEW]
        _save(config / "graph.json", {**graph, **default, "colorGroups": default["colorGroups"] + yours})

    bookmarks = _load(config / "bookmarks.json")
    if bookmarks is not None:
        now = int(time.time() * 1000)
        items = [b for b in bookmarks.get("items", []) if not (b.get("type") == "group" and b.get("title") == BOOKMARK_GROUP)]
        ours = [{"type": "file", "ctime": now, "path": path, "title": title} for path, title in BOOKMARKED_NOTES]
        ours += [{"type": "graph", "ctime": now, "title": title, "options": options} for title, options in VIEWS.items()]
        _save(config / "bookmarks.json", {**bookmarks, "items": [{"type": "group", "ctime": now, "title": BOOKMARK_GROUP,
                                                                   "items": ours}, *items]})

    (config / "snippets").mkdir(parents=True, exist_ok=True)
    (config / "snippets" / f"{SNIPPET}.css").write_text(CSS)
    appearance = _load(config / "appearance.json")
    if appearance is not None:
        enabled = list(appearance.get("enabledCssSnippets", []))
        if SNIPPET not in enabled:
            _save(config / "appearance.json", {**appearance, "enabledCssSnippets": [*enabled, SNIPPET]})

    marker.write_text(str(SETUP_VERSION))
    return True
