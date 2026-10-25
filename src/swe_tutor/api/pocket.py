"""The phone's Today page and its review sessions (engine/session.py, "phone reviews")."""

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.base import get_db
from swe_tutor.db.models import ReviewUnit, StudySession
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine import prepare, scheduler, stats
from swe_tutor.engine import session as sess
from swe_tutor.engine.graph import load_graph

router = APIRouter()


@router.get("/pocket/today")
def pocket_today(bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    graph = load_graph(db)
    due, mac_only = sess.pocket_units(db, graph)
    open_session = db.scalars(select(StudySession).where(StudySession.ended_at.is_(None),
                                                         StudySession.kind == "pocket")
                              .order_by(StudySession.started_at.desc())).first()
    upcoming = [u for u in db.scalars(select(ReviewUnit).where(ReviewUnit.due > datetime.now(UTC))
                                      .order_by(ReviewUnit.due).limit(50)) if u.topic_id in graph.topics]
    early = sess.early_units(db, graph, {u.topic_id for u in due})
    # Get the next phone session's questions ready while this page is open.
    if open_session is not None:
        bg.add_task(prepare.prepare_session, open_session.id)
    else:
        bg.add_task(prepare.prepare_planned)
    return {
        "due": len(due),
        "due_on_mac": len(mac_only),
        "early_available": len(early),
        "next_due_at": scheduler._as_utc(upcoming[0].due).isoformat() if upcoming else None,
        "open_session": {"id": open_session.id, **sess._progress(open_session)} if open_session else None,
        "lengths": list(sess.POCKET_LENGTHS),
        "streak": stats.streak(db),
        "minutes_today": stats.minutes_on(db, datetime.now().astimezone().date()),
        "minutes_this_week": stats.minutes_this_week(db),
        "weekly_target_minutes": get_setting(db, "weekly_target_minutes"),
    }


class StartPocket(BaseModel):
    minutes: int = 10


@router.post("/sessions/pocket")
def start_pocket(body: StartPocket, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    minutes = min(sess.POCKET_LENGTHS, key=lambda m: abs(m - body.minutes))
    s = sess.start_pocket(db, minutes)
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "steps": len(s.state["queue"])}
