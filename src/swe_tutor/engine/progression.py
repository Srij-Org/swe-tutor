"""How you build up to real code, as one picture: the three ways code gets harder as you learn.

1. The daily coding block (session.coding_block): every session traces, changes and, every other
   day, writes code on a Python topic you've learned, rotating through them. Questions get harder
   as your topics deepen: their level follows your depth.
2. Build tasks (session.build_step): once Functions reaches L3, every BUILD_EVERY levels learned
   bring a small program, inside a session, that combines your recent topics, checked by tests.
3. The project path (curriculum/projects.yaml): real tools built in your own editor and folder,
   about two weeks of evenings each. One opens when you've learned what it needs and the one
   before is done; Today shows it with a Start button. Nothing makes you start one: the app
   offers it, you build it, and each milestone is reviewed from your folder.

Topics deepen past their target too: a topic at its target can be taken to L4 (Analyse) and L5
(Design) from its page, optionally. The targets are what the founding-engineer goal needs.
"""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Attempt, Item
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import mastery, project_path, scheduler
from swe_tutor.engine.graph import Graph


def ladder(db: Session, graph: Graph, curriculum_dir: Path) -> dict[str, Any]:
    from swe_tutor.engine import session as sess

    edges = mastery.topic_edges(db)
    track = sess.CODING_TRACK
    learned = [t for t in graph.track_topics(track) if edges.get(t, 0) >= 1] if track in graph.tracks else []
    made = None
    coded = 0
    for a in db.scalars(select(Attempt).join(Item).where(Attempt.context == "coding")):
        coded += 1
        if a.item.kind == "code":
            when = scheduler._as_utc(a.created_at)
            made = max(made, when) if made else when
    make_due = made is None or datetime.now(UTC) - made >= sess.MAKE_EVERY

    gate_id, gate_level = sess.BUILD_GATE
    have = edges.get(gate_id, 0)
    since = len(sess.learned_levels(db, graph)) - (get_setting(db, "learned_at_last_build") or 0)
    builds = len(list(db.scalars(select(Attempt.id).where(Attempt.context == "build"))))

    path = project_path.path_status(db, graph, curriculum_dir)
    return {
        "coding": {"topics": len(learned), "writable": sum(edges.get(t, 0) >= 2 for t in learned),
                   "answers": coded, "make_due": bool(learned) and make_due,
                   "last_make": made.isoformat() if made else None},
        "build": {"gate": {"id": gate_id, "name": graph.topics[gate_id].name if gate_id in graph.topics else gate_id,
                           "level": gate_level, "have": have},
                  "open": have >= gate_level, "every": sess.BUILD_EVERY,
                  "since_last": max(0, min(since, sess.BUILD_EVERY)), "done": builds},
        "path": [{k: p[k] for k in ("key", "title", "state", "missing", "after", "est_hours", "milestones")}
                 for p in path],
    }


def projects_using(curriculum_dir: Path, topic_id: str) -> list[dict[str, str]]:
    """Path projects that use a topic (in a milestone) or need it to open."""
    out = []
    for spec in project_path.load(curriculum_dir):
        needs = {project_path._requirement(r)[0] for r in spec.get("unlock", [])}
        if topic_id in needs or topic_id in spec.get("topics", []):
            out.append({"key": spec["key"], "title": spec["title"], "role": "needs" if topic_id in needs else "uses"})
    return out
