"""Obsidian settings the tutor sets up: graph views, bookmarks and a CSS snippet.

The graph of a 200-topic curriculum is a hairball when every note is shown at once: concepts,
lessons, logs and the dashboard all link across tracks. So the default graph is a filtered
knowledge map (topics around their track's hub, coloured by status), and a bookmark group
holds one-click views for the rest (Obsidian's graph bookmarks store a whole set of graph
options). A CSS snippet makes link lines faint, so the nodes and their colours stand out.

All of this is written once per SETUP_VERSION, merged with what's there (your own colour
groups, bookmarks and snippets are kept). After that it's yours: the tutor doesn't undo your
tweaks until a new version of this setup ships.

With the Extended Graph community plugin installed, the views become its *states* instead of
graph bookmarks, and links get types from the note property they're in (prerequisites,
concepts, track, topic), so each view shows only the links that matter to it. See
setup_extended_graph.
"""

import json
import time
from pathlib import Path
from typing import Any

# 2: Bases bookmarks, daily notes open the study log, property types for Bases.
SETUP_VERSION = 2
VERSION_FILE = ".swe-tutor-graph-version"
SNIPPET = "swe-tutor-graph"
BOOKMARK_GROUP = "SWE Tutor"
# Notes worth one click from the bookmarks pane: (path in the vault, title).
BOOKMARKED_NOTES = [("00 Dashboard.md", "Dashboard"), ("Study.base", "Study views"), ("Lessons.base", "Lessons"),
                    ("Curriculum map.canvas", "Curriculum map"), ("Mistakes.md", "Mistakes")]
# Obsidian's "Open today's daily note" opens the day's study log (and its Reflections section).
DAILY_NOTES = {"folder": "Sessions", "format": "YYYY-MM-DD"}
# Property types, so dates show as dates and Bases can sort and compare them. Yours are kept.
PROPERTY_TYPES = {"last_studied": "date", "next_review": "date", "created": "date", "date": "date",
                  "open_mistakes": "number", "right_recent": "number", "edge": "number", "target_level": "number", "order": "number",
                  "level": "number", "skills": "multitext", "aliases": "aliases"}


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


def _drop_empty_daily_notes(root: Path) -> None:
    """Empty YYYY-MM-DD.md files in the vault root: made by Obsidian's daily-note button before
    it pointed at Sessions/. Only empty ones go; anything you wrote in one stays."""
    for path in root.glob("[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md"):
        try:
            if not path.read_text().strip():
                path.unlink()
        except OSError:
            pass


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
        if not (config / "plugins" / EXTENDED_GRAPH).is_dir():  # with Extended Graph, its states do this
            ours += [{"type": "graph", "ctime": now, "title": title, "options": options} for title, options in VIEWS.items()]
        _save(config / "bookmarks.json", {**bookmarks, "items": [{"type": "group", "ctime": now, "title": BOOKMARK_GROUP,
                                                                   "items": ours}, *items]})

    daily = _load(config / "daily-notes.json")
    if daily is not None:
        _save(config / "daily-notes.json", {**daily, **DAILY_NOTES})
    types = _load(config / "types.json")
    if types is not None:
        known = types.get("types", {}) if isinstance(types.get("types"), dict) else {}
        _save(config / "types.json", {**types, "types": {**PROPERTY_TYPES, **known}})
    _drop_empty_daily_notes(root)

    (config / "snippets").mkdir(parents=True, exist_ok=True)
    (config / "snippets" / f"{SNIPPET}.css").write_text(CSS)
    appearance = _load(config / "appearance.json")
    if appearance is not None:
        enabled = list(appearance.get("enabledCssSnippets", []))
        if SNIPPET not in enabled:
            _save(config / "appearance.json", {**appearance, "enabledCssSnippets": [*enabled, SNIPPET]})

    marker.write_text(str(SETUP_VERSION))
    return True


# ---------------------------------------------------------------- Extended Graph (community plugin)


EXTENDED_GRAPH = "extended-graph"
MAX_NODES = 1000
# 2: the state menu and link legend start open (easy to miss). 3: the node limit fits the vault.
EXTENDED_VERSION = 3
EXTENDED_MARKER = ".swe-tutor-extended-graph-version"

# Extended Graph types a link by the note property it's in: topic notes list their
# `prerequisites`, `concepts` and `track`, lessons their `topic`. Links in the text are "none".
LINK_COLOURS = {"prerequisites": "#cbd5e1", "track": "#3b82f6", "concepts": "#06b6d4", "topic": "#8b5cf6"}
LINK_TYPES = [*LINK_COLOURS, "none"]
# The link types each view shows; the rest are switched off. In the map, prerequisites and
# track membership are the structure; the same links repeated in the text ("none") and the
# concept links would only tangle it.
VIEW_LINKS = {
    "🗺️ Knowledge map": {"prerequisites", "track"},
    "🧠 What I know": {"prerequisites", "track"},
    "🧩 Concept web": {"concepts"},
    "🕸️ Everything": set(LINK_TYPES),
}


def _path_has(folder: str) -> dict[str, str]:
    return {"source": "path", "property": "", "value": f"{folder}/", "logic": "contains"}


def _file_is(name: str) -> dict[str, str]:
    return {"source": "file", "property": "", "value": name, "logic": "is"}


# Shapes say what kind of note a node is at a glance; topics stay circles.
SHAPES = {
    "hexagon": [_path_has("Tracks")],
    "diamond": [_path_has("Concepts")],
    "triangle": [_path_has("Lessons")],
    "square": [_path_has("Sessions")],
    "star5": [_path_has("Projects")],
    "star8": [_file_is("00 Dashboard"), _file_is("Mistakes"), _file_is("Resources")],
}
# The core graph options a state stores.
ENGINE_KEYS = ("colorGroups", "search", "hideUnresolved", "showAttachments", "showOrphans", "showTags",
               "lineSizeMultiplier", "nodeSizeMultiplier", "showArrow", "textFadeMultiplier", "centerStrength",
               "linkDistance", "linkStrength", "repelStrength")


def _state_id(title: str) -> str:
    return "swe-tutor-" + "".join(ch for ch in title.lower() if ch.isalnum() or ch == " ").strip().replace(" ", "-")


def _engine(options: dict[str, Any]) -> dict[str, Any]:
    return {"localBacklinks": True, "localForelinks": True, "localInterlinks": False, "localJumps": 1,
            **{k: options[k] for k in ENGINE_KEYS}}


def setup_extended_graph(root: Path) -> bool:
    """If Extended Graph is installed: the tutor's views as its states (the map opens by default),
    typed and coloured links, node shapes per note kind, the open note highlighted, tidy labels.
    Written once per EXTENDED_VERSION, merged with your own settings."""
    config = root / ".obsidian"
    plugin = config / "plugins" / EXTENDED_GRAPH
    marker = root / EXTENDED_MARKER
    try:
        if int(marker.read_text().strip()) >= EXTENDED_VERSION:
            return False
    except (OSError, ValueError):
        pass
    if not plugin.is_dir():
        return False
    data = _load(plugin / "data.json")
    if data is None:
        return False

    data.setdefault("enableFeatures", {}).setdefault("graph", {}).update(
        {"auto-enabled": True, "links": True, "shapes": True, "focus": True, "names": True})
    link = data.setdefault("interactiveSettings", {}).setdefault("link", {})
    link.update({"enableByDefault": True, "showOnGraph": True, "noneType": link.get("noneType") or "none"})
    yours = [c for c in link.get("colors", []) if c.get("type") not in LINK_COLOURS]
    link["colors"] = [{"type": t, "color": c} for t, c in LINK_COLOURS.items()] + yours

    queries = data.setdefault("shapeQueries", {})
    for shape, rules in SHAPES.items():
        query = queries.setdefault(shape, {"combinationLogic": "OR", "index": len(queries), "rules": []})
        if not query.get("rules"):  # never replace shape rules you set yourself
            query.update({"combinationLogic": "OR", "rules": rules})

    data.update({"numberOfCharacters": 32, "ellipsis": "…", "addBackgroundToName": True, "curvedLinks": True,
                 "collapseState": False, "collapseLegend": False,  # the state menu and legend, visible from the start
                 # The plugin switches itself off above this many nodes; its default (20) is far below
                 # this vault's ~300 notes. Fine for this size on a modern machine.
                 "maxNodes": max(int(data.get("maxNodes") or 0), MAX_NODES),
                 "currentNode": {"useColor": True, "color": "#a78bfa", "size": 170, "shape": "circle"}})

    states = [st for st in data.get("states", []) if not str(st.get("id", "")).startswith("swe-tutor-")]
    for title, options in VIEWS.items():
        states.append({
            "id": _state_id(title), "name": title, "engineOptions": _engine(options),
            "toggleTypes": {"tag": [], "link": [t for t in LINK_TYPES if t not in VIEW_LINKS[title]], "folder": []},
            "logicTypes": {"tag": "OR", "link": "OR", "folder": "OR"},
            "pinNodes": {}, "hiddenLegendRows": [], "collapsedLegendRows": [], "enableLayers": False,
            "currentLayerLevel": 0,
        })
    data["states"] = states
    data["startingStateID"] = _state_id(DEFAULT_VIEW)
    # What the graph goes back to when you switch the plugin off: the map, not the old hairball.
    data["backupGraphOptions"] = _engine(VIEWS[DEFAULT_VIEW])
    _save(plugin / "data.json", data)
    marker.write_text(str(EXTENDED_VERSION))
    return True
