"""Obsidian settings the tutor sets up: graph views, bookmarks and a CSS snippet.

The graph of a 200-topic curriculum is a hairball when every note is shown at once: concepts,
lessons, logs and the dashboard all link across tracks. So the default graph is a filtered
knowledge map (topics around their track's hub, coloured by mastery on the app's ember ramp),
and a bookmark group holds one-click views for the rest (Obsidian's graph bookmarks store a
whole set of graph options). Each subject has its own set of views, searched within its folder,
and one view shows everything. A CSS snippet makes link lines faint, so the nodes stand out.

All of this is written once per SETUP_VERSION (the views also when your subjects change),
merged with what's there (your own colour groups, bookmarks and snippets are kept). After that
it's yours: the tutor doesn't undo your tweaks until a new version of this setup ships.

With the Extended Graph community plugin installed, the views become its *states* instead of
graph bookmarks, and links get types from the note property they're in (prerequisites,
concepts, track, topic), so each view shows only the links that matter to it. It also draws
Iconic's icons in the nodes, sizes topics by how much builds on them, points prerequisite
arrows the way the curriculum runs, and gives legends that filter by status and track. See
setup_extended_graph.
"""

import json
import time
from pathlib import Path
from typing import Any

# 2: Bases bookmarks, daily notes open the study log, property types for Bases.
# 3: a notes snippet (NOTES_CSS), the "Needs work" view, the vault opens on the dashboard.
# 4: interview and codebase notes kept off the map, with colours of their own in "Everything".
# 5: the bookmarks group is named Personal Tutor (it was SWE Tutor).
# 6: a folder per subject: the vault opens on 00 Home; bookmarks are written by setup_subjects.
# 7: views per subject (the default graph view is written by setup_subjects); the ember palette.
# 8: arrows on the map's links; the unlocks and graph_size property types.
# 9: status colours one step up the ramp and an ash grey for not started, readable on a dark graph.
SETUP_VERSION = 9
VERSION_FILE = ".swe-tutor-graph-version"
SNIPPET = "swe-tutor-graph"
NOTES_SNIPPET = "swe-tutor-notes"
# Obsidian's Files & links → Default file to open, unless you've chosen one.
START_FILE = "file:00 Home.md"
OLD_START_FILES = {"file:00 Dashboard.md"}  # ours from before: replaced; one you chose is kept
BOOKMARK_GROUP = "Personal Tutor"
OLD_BOOKMARK_GROUPS = {BOOKMARK_GROUP, "SWE Tutor"}  # replaced, never duplicated
BOOKMARKS_MARKER = ".swe-tutor-bookmarks"
# Notes worth one click from the bookmarks pane, in each subject's folder: (path in it, title).
BOOKMARKED_NOTES = [("00 Dashboard.md", "Dashboard"), ("Study.base", "Study views"), ("Lessons.base", "Lessons"),
                    ("Curriculum map.canvas", "Curriculum map"), ("Mistakes.md", "Mistakes")]
# Obsidian's "Open today's daily note" opens the day's study log (and its Reflections section), in
# your first subject's folder (it has one folder).
DAILY_FORMAT = "YYYY-MM-DD"
# Property types, so dates show as dates and Bases can sort and compare them. Yours are kept.
PROPERTY_TYPES = {"last_studied": "date", "next_review": "date", "created": "date", "date": "date",
                  "open_mistakes": "number", "right_recent": "number", "edge": "number", "target_level": "number", "order": "number",
                  "unlocks": "number", "graph_size": "number",
                  "level": "number", "skills": "multitext", "aliases": "aliases"}


def _rgb(hex_colour: str) -> int:
    return int(hex_colour.lstrip("#"), 16)


def _group(query: str, hex_colour: str) -> dict[str, Any]:
    return {"query": query, "color": {"a": 1, "rgb": _rgb(hex_colour)}}


# Mastery on the app's ember ramp (frontend/src/index.css --lvl-*), from dim ash for what's still
# ahead to bright orange at target: it stops at orange, like the brain, never yellow. Tracks are
# a warm stone and concepts a muted teal, so the hubs read as kinds of note, not as progress.
# Each stands out 3:1 or more on a dark graph (tested), so a subject you've not started still shows.
TRACKS = _group("path:Tracks", "#b8a99c")
CONCEPTS = _group("path:Concepts", "#5fa8a0")
STATUS_COLOURS = {"at target": "#ff8a2b", "learning": "#f06a22", "to learn": "#d4421a", "not started": "#8a7b72"}
STATUS = [
    _group(f"tag:#status/{tag}", colour)
    for tag, colour in zip(("done", "learning", "to-learn", "not-started"), STATUS_COLOURS.values(), strict=True)
]
EXTRAS = [
    _group("path:Lessons", "#8b5cf6"),
    _group("path:Sessions", "#64748b"),
    _group("path:Projects", "#ec4899"),
    _group("path:Interviews", "#6366f1"),
    _group("path:Codebases", "#14b8a6"),
    # Slate, not near-white: visible on a light background too.
    _group('file:"00 Dashboard" OR file:Mistakes OR file:Resources', "#94a3b8"),
]
# Topics with mistakes still open (the tutor tags them #needs-work).
NEEDS_WORK = _group("tag:#needs-work", "#f25f6b")  # the app's "bad" red
# Colour-group queries the tutor has ever written, so a new setup replaces them without
# touching groups you added yourself.
TUTOR_QUERIES = {g["query"] for g in [TRACKS, CONCEPTS, NEEDS_WORK, *STATUS, *EXTRAS]} | {
    "tag:#status/done", "tag:#status/learning", "tag:#status/to-learn", "tag:#status/not-started",
    "path:Lessons", "path:Tracks", "path:Sessions", "path:Projects",
}

# Everything that isn't part of the knowledge map itself. Interview and codebase notes each link
# dozens of topics across tracks: on the map they'd be hubs pulling the tracks together.
NOT_THE_MAP = ('-path:Sessions -path:Lessons -path:Projects -path:Concepts -path:Interviews -path:Codebases '
               '-file:"00 Dashboard" -file:Mistakes -file:Resources')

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

# The views each subject has, searched within its folder (views()).
# The map's views show which way prerequisites run (Extended Graph points them from what a topic
# builds on to the topic).
VIEWS: dict[str, dict[str, Any]] = {
    "🗺️ Knowledge map": {**BASE, "search": NOT_THE_MAP, "colorGroups": [TRACKS, *STATUS], "showArrow": True},
    "🧠 What I know": {
        **BASE,
        "search": "path:Tracks OR (path:Topics -tag:#status/not-started)",
        "colorGroups": [TRACKS, *STATUS],
        "showArrow": True,
        "nodeSizeMultiplier": 1.4,
        "centerStrength": 0.6,
        "linkDistance": 90,
    },
    # What to go back to: topics with mistakes still open, around their tracks.
    "🩹 Needs work": {
        **BASE,
        "search": "path:Tracks OR tag:#needs-work",
        "colorGroups": [TRACKS, NEEDS_WORK, *STATUS],
        "showArrow": True,
        "nodeSizeMultiplier": 1.5,
        "linkDistance": 90,
    },
    "🧩 Concept web": {
        **BASE,
        "search": "path:Concepts OR (path:Topics -tag:#status/not-started)",
        "colorGroups": [CONCEPTS, *STATUS],
        "linkDistance": 100,
    },
}
# Every note of every subject.
EVERYTHING = "🕸️ Everything"
EVERYTHING_VIEW: dict[str, Any] = {
    **BASE,
    "showOrphans": True,
    "colorGroups": [TRACKS, CONCEPTS, *STATUS, *EXTRAS],
    "lineSizeMultiplier": 0.5,
    "repelStrength": 12,
    "linkDistance": 150,
}


def _within(folder: str, search: str) -> str:
    scope = f'path:"{folder}/"'
    return f"{scope} ({search})" if " OR " in search else f"{scope} {search}"


def subject_views(folder: str) -> dict[str, dict[str, Any]]:
    """One subject's views (title → graph options), each searched within its folder."""
    return {title: {**options, "search": _within(folder, options["search"])} for title, options in VIEWS.items()}


def views(subjects: list[tuple[str, str]]) -> list[tuple[str, str, dict[str, Any]]]:
    """Every graph view as (name, kind, options): each kind for each subject you study ((folder,
    name)), named for its subject when there are several, then Everything. The first is the default."""
    many = len(subjects) > 1
    out = [(f"{kind} · {name}" if many else kind, kind, options)
           for folder, name in subjects for kind, options in subject_views(folder).items()]
    return [*out, (EVERYTHING, EVERYTHING, EVERYTHING_VIEW)]


CSS = """/* Personal Tutor: a calmer graph view. Faint link lines let the coloured nodes stand out;
   hovering a note highlights its connections. Turn it off in Settings → Appearance →
   CSS snippets. */
.graph-view.color-line { color: rgba(148, 163, 184, 0.16); }
.theme-light .graph-view.color-line { color: rgba(71, 85, 105, 0.18); }
.graph-view.color-line-highlight { color: rgb(255, 122, 46); }
.graph-view.color-fill-highlight { color: rgb(255, 154, 92); }
.theme-light .graph-view.color-line-highlight, .theme-light .graph-view.color-fill-highlight { color: rgb(180, 68, 28); }
.graph-view.color-fill { color: rgb(100, 116, 139); }
.graph-view.color-fill-unresolved { color: rgba(100, 116, 139, 0.35); }
.theme-dark .graph-view.color-text { color: rgb(226, 232, 240); }
"""

# Notes that read like the app. Scoped by the cssclasses the tutor writes (swe-topic, swe-lesson,
# ...), and only built-in callout types are restyled, so switching it off leaves plain notes.
NOTES_CSS = """/* Personal Tutor: tidier notes. Turn it off in Settings → Appearance → CSS snippets. */

/* Lessons, the dashboard and study logs open with their own title: hide the file name above it. */
.swe-lesson .inline-title, .swe-dashboard .inline-title, .swe-session .inline-title { display: none; }

/* A topic's status as a stripe beside its title, in the colours of its status icon (🟢 🟡 🔴 ⚪). */
.swe-status-done { --swe-status: #22c55e; }
.swe-status-learning { --swe-status: #f59e0b; }
.swe-status-to-learn { --swe-status: #f43f5e; }
.swe-status-not-started { --swe-status: #64748b; }
.swe-topic .inline-title { border-left: 4px solid var(--swe-status, transparent); padding-left: 0.5em; }

/* Numbers and the ▰▱ progress bars line up. */
.swe-dashboard, .swe-topic, .swe-track, .swe-concept, .swe-mistakes { font-variant-numeric: tabular-nums; }

/* The dashboard's tables as full-width panels with quiet headers. */
.swe-dashboard table { width: 100%; }
.swe-dashboard th { font-size: var(--font-ui-small); text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--text-muted); }

/* Lessons' "why this step?" questions in the lessons' purple; folded self-tests sit tight. */
.callout[data-callout="question"] { --callout-color: 139, 92, 246; }
.callout.is-collapsed { padding-top: 0.4em; padding-bottom: 0.4em; }

/* Diagrams centred and never wider than the page. */
.mermaid { display: flex; justify-content: center; }
.mermaid svg { max-width: 100%; height: auto; }
"""


def _load(path: Path) -> dict[str, Any] | None:
    """A JSON settings file, {} when missing, None when unreadable (never clobber those)."""
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _save(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8", newline="\n")


def _drop_empty_daily_notes(root: Path) -> None:
    """Empty YYYY-MM-DD.md files in the vault root: made by Obsidian's daily-note button before
    it pointed at Sessions/. Only empty ones go; anything you wrote in one stays."""
    for path in root.glob("[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md"):
        try:
            if not path.read_text(encoding="utf-8").strip():
                path.unlink()
        except OSError:
            pass


def setup(root: Path) -> bool:
    """Write the graph views, bookmarks and snippet if this setup version hasn't been applied.
    Returns True when something was written."""
    marker = root / VERSION_FILE
    try:
        if int(marker.read_text(encoding="utf-8").strip()) >= SETUP_VERSION:
            return False
    except (OSError, ValueError):
        pass
    config = root / ".obsidian"
    (root / BOOKMARKS_MARKER).unlink(missing_ok=True)  # the views and bookmarks are written again (setup_subjects)
    types = _load(config / "types.json")
    if types is not None:
        known = types.get("types", {}) if isinstance(types.get("types"), dict) else {}
        _save(config / "types.json", {**types, "types": {**PROPERTY_TYPES, **known}})
    _drop_empty_daily_notes(root)

    (config / "snippets").mkdir(parents=True, exist_ok=True)
    (config / "snippets" / f"{SNIPPET}.css").write_text(CSS, encoding="utf-8", newline="\n")
    (config / "snippets" / f"{NOTES_SNIPPET}.css").write_text(NOTES_CSS, encoding="utf-8", newline="\n")
    appearance = _load(config / "appearance.json")
    if appearance is not None:
        enabled = list(appearance.get("enabledCssSnippets", []))
        added = [s for s in (SNIPPET, NOTES_SNIPPET) if s not in enabled]
        if added:
            _save(config / "appearance.json", {**appearance, "enabledCssSnippets": [*enabled, *added]})
    app = _load(config / "app.json")
    if app is not None and (not app.get("openBehavior") or app["openBehavior"] in OLD_START_FILES):
        _save(config / "app.json", {**app, "openBehavior": START_FILE})

    marker.write_text(str(SETUP_VERSION), encoding="utf-8", newline="\n")
    return True


def setup_subjects(root: Path, subjects: list[tuple[str, str]]) -> bool:
    """The graph's default view (the first subject's map) and the Personal Tutor bookmark group: Home,
    a group for each subject you study ((folder, name)) with its dashboard, study views, map, mistakes
    and graph views, then Everything. Obsidian's daily note opens in the first subject's Sessions.
    Rewritten when your subjects change. Returns True when written."""
    marker = root / BOOKMARKS_MARKER
    key = json.dumps([SETUP_VERSION, subjects])
    try:
        if marker.read_text(encoding="utf-8") == key:
            return False
    except OSError:
        pass
    config = root / ".obsidian"
    graph = _load(config / "graph.json")
    if graph is not None:
        yours = [g for g in graph.get("colorGroups", []) if isinstance(g, dict) and g.get("query") not in TUTOR_QUERIES]
        default = views(subjects)[0][2]
        _save(config / "graph.json", {**graph, **default, "colorGroups": default["colorGroups"] + yours})
    bookmarks = _load(config / "bookmarks.json")
    if bookmarks is not None:
        now = int(time.time() * 1000)
        items = [b for b in bookmarks.get("items", []) if not (b.get("type") == "group" and b.get("title") in OLD_BOOKMARK_GROUPS)]
        graphs = not (config / "plugins" / EXTENDED_GRAPH).is_dir()  # with Extended Graph, its states do this
        ours: list[dict[str, Any]] = [{"type": "file", "ctime": now, "path": "00 Home.md", "title": "Home"}]
        ours += [{"type": "group", "ctime": now, "title": name, "items": [
            *({"type": "file", "ctime": now, "path": f"{folder}/{path}", "title": title} for path, title in BOOKMARKED_NOTES),
            *({"type": "graph", "ctime": now, "title": title, "options": options}
              for title, options in (subject_views(folder).items() if graphs else []))]}
            for folder, name in subjects]
        if graphs:
            ours.append({"type": "graph", "ctime": now, "title": EVERYTHING, "options": EVERYTHING_VIEW})
        _save(config / "bookmarks.json", {**bookmarks, "items": [{"type": "group", "ctime": now, "title": BOOKMARK_GROUP,
                                                                   "items": ours}, *items]})
    daily = _load(config / "daily-notes.json")
    if daily is not None and subjects:
        _save(config / "daily-notes.json", {**daily, "folder": f"{subjects[0][0]}/Sessions", "format": DAILY_FORMAT})
    marker.write_text(key, encoding="utf-8", newline="\n")
    return True


# ---------------------------------------------------------------- Extended Graph (community plugin)


EXTENDED_GRAPH = "extended-graph"
GRAPH_SIZE = "graph_size"
MAX_NODES = 1000
# 2: the state menu and link legend start open (easy to miss). 3: the node limit fits the vault.
# 4: the "Needs work" view. 5: shapes for interview and codebase notes.
# 6: views per subject (the marker holds the subjects too); ember link colours.
# 7: Iconic's icons in the nodes, status and track legends, size by graph_size, arrows, the local graph.
# 8: bigger, opaque arrowheads; the new status colours in the legend.
EXTENDED_VERSION = 8
EXTENDED_MARKER = ".swe-tutor-extended-graph-version"

# Extended Graph types a link by the note property it's in: topic notes list their
# `prerequisites`, `concepts` and `track`, lessons their `topic`. Links in the text are "none".
LINK_COLOURS = {"prerequisites": "#c98460", "track": "#b8a99c", "concepts": "#5fa8a0", "topic": "#8b5cf6"}
LINK_TYPES = [*LINK_COLOURS, "none"]
# The link types each kind of view shows; the rest are switched off. In the map, prerequisites
# and track membership are the structure; the same links repeated in the text ("none") and the
# concept links would only tangle it.
VIEW_LINKS = {
    "🗺️ Knowledge map": {"prerequisites", "track"},
    "🧠 What I know": {"prerequisites", "track"},
    "🩹 Needs work": {"prerequisites", "track"},
    "🧩 Concept web": {"concepts"},
    EVERYTHING: set(LINK_TYPES),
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
    "pentagon": [_path_has("Interviews")],
    "octagon": [_path_has("Codebases")],
    "star8": [_file_is("00 Dashboard"), _file_is("Mistakes"), _file_is("Resources")],
}
# Legends that filter the graph with a click: a topic's status, and its track's tag (track/...: every
# other tag is left out of the legend). They filter only: the node colours already show status.
TRACK_TAGS_ONLY = "^(?!#?track/)"
# What Extended Graph switches on, in the graph and in each note's local graph.
GRAPH_FEATURES = {"auto-enabled": True, "links": True, "shapes": True, "focus": True, "names": True, "icons": True,
                  "tags": True, "properties": True, "elements-stats": True, "arrows": True}
LOCAL_FEATURES = {"auto-enabled": True, "links": True, "shapes": True, "focus": True, "names": True, "icons": True,
                  "elements-stats": True, "arrows": True}


def _legend(colours: dict[str, str] | None = None) -> dict[str, Any]:
    return {"colormap": "rainbow", "colors": [{"type": t, "color": c} for t, c in (colours or {}).items()],
            "unselected": [], "excludeRegex": {"regex": "", "flags": ""}, "noneType": "none", "showOnGraph": False,
            "enableByDefault": True}


# The core graph options a state stores.
ENGINE_KEYS = ("colorGroups", "search", "hideUnresolved", "showAttachments", "showOrphans", "showTags",
               "lineSizeMultiplier", "nodeSizeMultiplier", "showArrow", "textFadeMultiplier", "centerStrength",
               "linkDistance", "linkStrength", "repelStrength")


def _state_id(title: str) -> str:
    return "swe-tutor-" + "".join(ch for ch in title.lower() if ch.isalnum() or ch == " ").strip().replace(" ", "-")


def _engine(options: dict[str, Any]) -> dict[str, Any]:
    return {"localBacklinks": True, "localForelinks": True, "localInterlinks": False, "localJumps": 1,
            **{k: options[k] for k in ENGINE_KEYS}}


def setup_extended_graph(root: Path, subjects: list[tuple[str, str]]) -> bool:
    """If Extended Graph is installed: the tutor's views for your subjects ((folder, name)) as its
    states (the first subject's map opens by default), typed and coloured links, node shapes per
    note kind, the open note highlighted, tidy labels. Written once per EXTENDED_VERSION and when
    your subjects change, merged with your own settings."""
    config = root / ".obsidian"
    plugin = config / "plugins" / EXTENDED_GRAPH
    marker = root / EXTENDED_MARKER
    key = json.dumps([EXTENDED_VERSION, subjects])
    try:
        if marker.read_text(encoding="utf-8") == key:
            return False
    except OSError:
        pass
    if not plugin.is_dir():
        return False
    data = _load(plugin / "data.json")
    if data is None:
        return False

    features = data.setdefault("enableFeatures", {})
    features.setdefault("graph", {}).update(GRAPH_FEATURES)
    features.setdefault("localgraph", {}).update(LOCAL_FEATURES)
    interactive = data.setdefault("interactiveSettings", {})
    tag = interactive.setdefault("tag", _legend())
    if not tag.get("excludeRegex", {}).get("regex"):  # never replace a filter you set yourself
        tag["excludeRegex"] = {"regex": TRACK_TAGS_ONLY, "flags": ""}
    tag["showOnGraph"] = False
    data.setdefault("additionalProperties", {})["status"] = {"graph": True, "localgraph": False}
    status = interactive.setdefault("status", _legend())
    yours = [c for c in status.get("colors", []) if c.get("type") not in STATUS_COLOURS]
    status.update({"showOnGraph": False, "colors": [*_legend(STATUS_COLOURS)["colors"], *yours]})
    link = interactive.setdefault("link", {})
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
                 "currentNode": {"useColor": True, "color": "#ff7a2e", "size": 170, "shape": "circle"},
                 # Iconic's icon for each note, drawn in the node's colour (its status on the ember ramp).
                 "usePluginForIcon": True, "usePluginForIconColor": False,
                 # Topics sized by how much builds on them; the tutor writes graph_size (a radius; 100 is
                 # Extended Graph's default) into topic and track notes.
                 "nodesSizeProperties": [GRAPH_SIZE],
                 # Links point from what a topic builds on to the topic: the way the curriculum runs.
                 # At the map's thin links the heads are specks: bigger, and opaque when zoomed in.
                 "invertArrows": True, "arrowScale": 2.5, "opaqueArrowsButKeepFading": True})

    states = [st for st in data.get("states", []) if not str(st.get("id", "")).startswith("swe-tutor-")]
    all_views = views(subjects)
    for title, kind, options in all_views:
        states.append({
            "id": _state_id(title), "name": title, "engineOptions": _engine(options),
            "toggleTypes": {"tag": [], "link": [t for t in LINK_TYPES if t not in VIEW_LINKS[kind]], "folder": []},
            "logicTypes": {"tag": "OR", "link": "OR", "folder": "OR"},
            "pinNodes": {}, "hiddenLegendRows": [], "collapsedLegendRows": [], "enableLayers": False,
            "currentLayerLevel": 0,
        })
    data["states"] = states
    data["startingStateID"] = _state_id(all_views[0][0])
    # What the graph goes back to when you switch the plugin off: the map, not the old hairball.
    data["backupGraphOptions"] = _engine(all_views[0][2])
    _save(plugin / "data.json", data)
    marker.write_text(key, encoding="utf-8", newline="\n")
    return True


# ---------------------------------------------------------------- Iconic (community plugin)


ICONIC = "iconic"
# 2: interview and codebase notes. 3: folder rules match inside each subject's folder.
ICONIC_VERSION = 3
ICONIC_MARKER = ".swe-tutor-iconic-version"


def _in(folder: str) -> dict[str, str]:
    # Notes sit in a subject's folder ("Software engineering/Topics/..."), so the folder is matched anywhere.
    return {"source": "path", "operator": "contains", "value": f"/{folder}/"}


def _named(name: str) -> dict[str, str]:
    return {"source": "name", "operator": "is", "value": name}


def _status(label: str) -> dict[str, str]:
    return {"source": "property:status", "operator": "is", "value": label}


def _rule(key: str, name: str, icon: str, colour: str, *conditions: dict[str, str]) -> dict[str, Any]:
    return {"id": f"swe-{key}", "name": f"Personal Tutor: {name}", "icon": f"lucide-{icon}", "color": colour,
            "match": "all", "conditions": list(conditions), "enabled": True}


# An icon for each kind of note, and for topics their status, in the graph's colours (Iconic has
# nine named colours): what a note is and where you stand, readable in the file list.
FILE_RULES = [
    _rule("topic-done", "topic at target", "circle-check", "green", _in("Topics"), _status("at target")),
    _rule("topic-learning", "topic in progress", "sprout", "yellow", _in("Topics"), _status("learning")),
    _rule("topic-to-learn", "topic ready to learn", "target", "red", _in("Topics"), _status("to learn")),
    _rule("topic-not-started", "topic not started", "circle-dashed", "gray", _in("Topics"), _status("not started")),
    _rule("concept", "concept", "lightbulb", "cyan", _in("Concepts")),
    _rule("lesson", "lesson", "book-open", "purple", _in("Lessons")),
    _rule("session", "study log", "calendar-days", "gray", _in("Sessions")),
    _rule("project", "project", "hammer", "pink", _in("Projects")),
    _rule("track", "track", "map", "blue", _in("Tracks")),
    _rule("interview", "interview", "briefcase", "orange", _in("Interviews")),
    _rule("codebase", "codebase", "code", "cyan", _in("Codebases")),
    _rule("dashboard", "dashboard", "layout-dashboard", "blue", _named("00 Dashboard")),
    _rule("mistakes", "mistakes", "triangle-alert", "orange", _named("Mistakes")),
    _rule("resources", "resources", "library", "gray", _named("Resources")),
]
FOLDER_RULES = [
    _rule("topics", "Topics folder", "graduation-cap", "gray", _named("Topics")),
    _rule("concepts", "Concepts folder", "lightbulb", "cyan", _named("Concepts")),
    _rule("lessons", "Lessons folder", "book-open", "purple", _named("Lessons")),
    _rule("sessions", "Sessions folder", "calendar-days", "gray", _named("Sessions")),
    _rule("projects", "Projects folder", "hammer", "pink", _named("Projects")),
    _rule("tracks", "Tracks folder", "map", "blue", _named("Tracks")),
    _rule("interviews", "Interviews folder", "briefcase", "orange", _named("Interviews")),
    _rule("codebases", "Codebases folder", "code", "cyan", _named("Codebases")),
]


def setup_iconic(root: Path) -> bool:
    """If Iconic is installed: the tutor's icon rules, after any rules of your own (so yours win),
    once per ICONIC_VERSION. Rules match by folder and the status property, so new notes get
    their icon without anything being written per note."""
    plugin = root / ".obsidian" / "plugins" / ICONIC
    marker = root / ICONIC_MARKER
    try:
        if int(marker.read_text(encoding="utf-8").strip()) >= ICONIC_VERSION:
            return False
    except (OSError, ValueError):
        pass
    if not plugin.is_dir():
        return False
    data = _load(plugin / "data.json")
    if data is None:
        return False
    for key, ours in (("fileRules", FILE_RULES), ("folderRules", FOLDER_RULES)):
        yours = [r for r in data.get(key, []) if isinstance(r, dict) and not str(r.get("id", "")).startswith("swe-")]
        data[key] = yours + ours
    _save(plugin / "data.json", data)
    marker.write_text(str(ICONIC_VERSION), encoding="utf-8", newline="\n")
    return True


# ---------------------------------------------------------------- Breadcrumbs (community plugin)


BREADCRUMBS = "breadcrumbs"
BREADCRUMBS_VERSION = 1
BREADCRUMBS_MARKER = ".swe-tutor-breadcrumbs-version"
# A topic's trail runs up what it builds on to its track ("Track › builds on › this"), and what it
# leads to is implied from the prerequisites of the topics after it. Breadcrumbs reads a frontmatter
# property named like one of its fields as links, so the implied field isn't "unlocks" (a count).
UP_FIELDS = ["prerequisites", "track"]
LEADS_TO = "leads to"


def setup_breadcrumbs(root: Path) -> bool:
    """If Breadcrumbs (v4) is installed and has written its settings: the tutor's fields, merged with
    yours, once per BREADCRUMBS_VERSION. Before its first run there's nothing to merge with, so this
    waits (a partial settings file could replace its defaults)."""
    plugin = root / ".obsidian" / "plugins" / BREADCRUMBS
    marker = root / BREADCRUMBS_MARKER
    try:
        if int(marker.read_text(encoding="utf-8").strip()) >= BREADCRUMBS_VERSION:
            return False
    except (OSError, ValueError):
        pass
    if not plugin.is_dir():
        return False
    data = _load(plugin / "data.json")
    if not data or not isinstance(data.get("edge_fields"), list) or not isinstance(data.get("edge_field_groups"), list):
        return False
    labels = {f.get("label") for f in data["edge_fields"]}
    data["edge_fields"] += [{"label": label} for label in [*UP_FIELDS, LEADS_TO] if label not in labels]
    groups = {g.get("label"): g for g in data["edge_field_groups"]}
    for label, fields in (("ups", UP_FIELDS), ("downs", [LEADS_TO])):
        group = groups.get(label)
        if group is None:
            group = {"label": label, "fields": []}
            data["edge_field_groups"].append(group)
        group["fields"] = [*group.get("fields", []), *(f for f in fields if f not in group.get("fields", []))]
    rules = data.setdefault("implied_relations", {}).setdefault("transitive", [])
    closes = {(tuple(s.get("field") for s in r.get("chain", [])), r.get("close_field")) for r in rules}
    for field, close in (("prerequisites", LEADS_TO), (LEADS_TO, "prerequisites")):
        if ((field,), close) not in closes:
            rules.append({"name": "", "chain": [{"field": field}], "close_field": close, "close_reversed": True, "rounds": 1})
    trail = data.setdefault("views", {}).setdefault("page", {}).setdefault("trail", {})
    if "ups" not in trail.setdefault("field_group_labels", []):
        trail["field_group_labels"].append("ups")
    _save(plugin / "data.json", data)
    marker.write_text(str(BREADCRUMBS_VERSION), encoding="utf-8", newline="\n")
    return True


# ---------------------------------------------------------------- Minimal theme settings (plugin)


MINIMAL_SETTINGS = "obsidian-minimal-settings"
MINIMAL_VERSION = 1
MINIMAL_MARKER = ".swe-tutor-minimal-version"
# The active file and tab in the accent colour, so you can see where you are; the rest stays
# Minimal's defaults. The theme itself is chosen in Obsidian ("Install and use" sets it).
MINIMAL = {"colorfulActiveStates": True}


def setup_minimal(root: Path) -> bool:
    """If Minimal Theme Settings is installed: a few settings, once per MINIMAL_VERSION, merged
    with yours."""
    plugin = root / ".obsidian" / "plugins" / MINIMAL_SETTINGS
    marker = root / MINIMAL_MARKER
    try:
        if int(marker.read_text(encoding="utf-8").strip()) >= MINIMAL_VERSION:
            return False
    except (OSError, ValueError):
        pass
    if not plugin.is_dir():
        return False
    data = _load(plugin / "data.json")
    if data is None:
        return False
    _save(plugin / "data.json", {**data, **MINIMAL})
    marker.write_text(str(MINIMAL_VERSION), encoding="utf-8", newline="\n")
    return True
