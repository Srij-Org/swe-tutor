"""The project path (curriculum/projects.yaml): five builds that open as you learn.

Unlike proposed projects (llm/projects.py), these are fixed, so the first one is there from day
one without asking. Starting one makes it an ordinary Project with milestones, reviewed from your
repo folder like any other. A path project is matched to its Project row by title.
"""

from pathlib import Path
from typing import Any

import yaml
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Milestone, Project
from swe_tutor.engine import mastery
from swe_tutor.engine.graph import Graph


def load(curriculum_dir: Path) -> list[dict[str, Any]]:
    path = curriculum_dir / "projects.yaml"
    return yaml.safe_load(path.read_text(encoding="utf-8")) if path.exists() else []


def _requirement(spec: str) -> tuple[str, int]:
    topic, _, level = spec.partition("@")
    return topic, int(level or 1)


def path_status(db: Session, graph: Graph, curriculum_dir: Path,
                edges: dict[str, int] | None = None) -> list[dict[str, Any]]:
    """Each path project with its state: done, active, available (startable) or locked."""
    edges = mastery.topic_edges(db) if edges is None else edges
    rows = {p.title: p for p in db.scalars(select(Project))}
    specs = load(curriculum_dir)
    titles = {s["key"]: s["title"] for s in specs}
    out: list[dict[str, Any]] = []
    states: dict[str, str] = {}
    for i, spec in enumerate(specs):
        # It opens after the project named by `after`, or else the one before it on the path.
        before = spec.get("after", specs[i - 1]["key"] if i else None)
        previous_done = before is None or states.get(before) == "done"
        row = rows.get(spec["title"])
        missing = [{"id": t, "name": graph.topics[t].name, "level": lvl}
                   for t, lvl in map(_requirement, spec.get("unlock", []))
                   if t in graph.topics and edges.get(t, 0) < lvl]
        if row is not None and row.status in ("active", "done"):
            state = row.status
        elif missing or not previous_done:
            state = "locked"
        else:
            state = "available"
        out.append({"key": spec["key"], "title": spec["title"], "pitch": spec["pitch"], "stack": spec.get("stack", []),
                    "est_hours": spec.get("est_hours"), "milestones": len(spec.get("milestones", [])),
                    "state": state, "missing": missing, "after_previous": not previous_done,
                    "after": titles.get(before, "") if not previous_done else "",
                    "project_id": row.id if row is not None else None})
        states[spec["key"]] = state
    return out


def start(db: Session, graph: Graph, curriculum_dir: Path, key: str) -> Project:
    """Make the path project an active Project (reusing its row if it was dropped)."""
    spec = next((s for s in load(curriculum_dir) if s["key"] == key), None)
    if spec is None:
        raise ValueError(f"No project '{key}' on the path")
    state = next(p for p in path_status(db, graph, curriculum_dir) if p["key"] == key)
    if state["state"] == "locked":
        raise ValueError("That project isn't open yet")
    if db.scalars(select(Project).where(Project.status == "active", Project.title != spec["title"])).first():
        raise ValueError("Finish or drop your active project first")
    project = db.scalars(select(Project).where(Project.title == spec["title"])).first()
    if project is None:
        known = [t for t in spec.get("topics", []) if t in graph.topics]
        project = Project(title=spec["title"], pitch=spec["pitch"], topic_ids=known, est_hours=spec.get("est_hours"),
                          scale_challenges=spec.get("scale_challenges", []), stack=spec.get("stack", []))
        for i, m in enumerate(spec.get("milestones", [])):
            project.milestones.append(Milestone(order_index=i, title=m["title"], description=m.get("description", ""),
                                                acceptance=m.get("acceptance", []),
                                                topic_ids=[t for t in m.get("topics", []) if t in graph.topics]))
        db.add(project)
    project.status = "active"
    db.flush()
    return project
