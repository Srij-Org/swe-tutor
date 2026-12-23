"""Knowledge map, topics, resources, LeetCode, projects and curriculum research."""

from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.api.meta import obsidian_uri
from swe_tutor.config import get_settings
from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.loader import CurriculumError, is_drill_topic, is_repo_track
from swe_tutor.db.base import get_db, session_scope
from swe_tutor.db.models import (
    Attempt,
    Explanation,
    Item,
    LeetCodeProblem,
    LessonSuggestion,
    Mastery,
    Milestone,
    Project,
    Resource,
    ReviewUnit,
)
from swe_tutor.db.settings_store import get_setting, set_setting
from swe_tutor.engine import (
    award,
    brain,
    gates,
    hard,
    interview,
    jobs,
    leetcode,
    lesson_build,
    mastery,
    progression,
    project_path,
    scheduler,
    slip,
)
from swe_tutor.engine.frontier import compute_frontier, missing_prereqs, path_order, path_to
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import curriculum_research, lesson_suggestions, projects, resources
from swe_tutor.llm.schemas import TopicProposal
from swe_tutor.vault import notes

router = APIRouter()


# ---------------------------------------------------------------- map & topics


@router.get("/graph")
def graph(db: Session = Depends(get_db)) -> dict[str, Any]:
    g = load_graph(db).shown()
    edges = mastery.topic_edges(db)
    states = brain.topic_states(db, g, edges)
    topics = []
    for t in g.topics.values():
        topics.append({"id": t.id, "name": t.name, "track_id": t.track_id, "edge": edges.get(t.id, 0),
                       "target": t.target_level, "state": states[t.id], "order": t.order_index,
                       "added_on": t.added_on, "added_from": t.added_from})
    return {
        "tracks": [{"id": t.id, "name": t.name, "description": t.description, "weight": t.weight, "order": t.order_index,
                    "subject_id": t.subject_id}
                   for t in sorted(g.tracks.values(), key=lambda t: t.order_index)],
        "topics": topics,
        "edges": [{"from": e.prereq_id, "to": e.topic_id, "level": e.required_level}
                  for es in g.prereqs.values() for e in es],
    }


@router.get("/frontier")
def ready_topics(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Every topic you could start now, best first: Today's list in its order, then those it holds back for now, then
    codebases' own. What the Map's graph opens on."""
    from swe_tutor.engine import session as sess

    g = load_graph(db)
    beliefs = mastery.mastery_map(db)
    edges, _ = mastery.topic_edges_and_reach(db, beliefs)
    applications = interview.active(db) if "interviews" in subjects.features(db) else []
    offered, held, _ = sess.whats_next(db, g, edges, beliefs, applications, datetime.now(UTC))
    own = [f for f in compute_frontier(g, edges) if is_repo_track(f.track_id)]
    return {"topics": [f.topic_id for f in offered + held + own]}


@router.get("/brain")
def brain_map(db: Session = Depends(get_db)) -> dict[str, Any]:
    """The ember brain behind the Mac's pages: topics with their heat (engine/brain.py)."""
    return brain.brain(db)


@router.get("/brain/history")
def brain_history(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Levels learned and lost by day, to rebuild the brain on a past day (engine/brain.py)."""
    return brain.history(db)


def _next_level(db: Session, g: Graph, topic_id: str, edge: int) -> dict[str, Any] | None:
    """What the level above the learned ones still has to show (engine/gates.py): its key concepts right so
    far, of how many (`ideas`), and what else it needs, a later day too. L5 needs two whole answers instead.
    None at the top, or where a topic follows its own rules."""
    level = edge + 1
    needs = gates.gate(g, topic_id, level)
    if level > mastery.MAX_LEVEL or needs == mastery.NO_GATE:
        return None
    row = mastery.with_concepts(db, [topic_id]).get((topic_id, level))
    left = needs.concepts_left(row)
    later = ["later_day"] if level in award.rules(db, g, topic_id, level).waits else []
    if level == mastery.MAX_LEVEL:
        missing = later or ["another"] if mastery.above_line(row) else ["two_right"]
    else:
        missing = [m for m in needs.missing(row) if m != "concepts"] + later
    return {"level": level, "shown": [c for c in needs.concepts if c not in left], "ideas": len(needs.concepts),
            "needs": missing}


@router.get("/topics/{topic_id}")
def topic_detail(topic_id: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.engine import session as sess

    g = load_graph(db)
    t = g.topics.get(topic_id)
    if t is None:
        raise HTTPException(404, "Topic not found")
    edges = mastery.topic_edges(db)
    need = path_to(g, edges, topic_id)
    levels = {m.level: m for m in db.scalars(select(Mastery).where(Mastery.topic_id == topic_id))}
    units = {u.level: u for u in db.scalars(select(ReviewUnit).where(ReviewUnit.topic_id == topic_id))}
    flagged = {lvl: h for (_, lvl), h in hard.levels(db, topic_id).items()}
    # Interview answers stay on their application's page (the phone reads this one, and a question
    # from your CV or a job description shouldn't show up on it).
    attempts = list(db.scalars(select(Attempt).join(Item).where(Item.topic_id == topic_id, Attempt.discounted.is_(False),
                                                                Item.application_id.is_(None))
                               .order_by(Attempt.created_at.desc()).limit(30)))
    explanation = db.scalars(select(Explanation).where(Explanation.topic_id == topic_id)
                             .order_by(Explanation.created_at.desc())).first()
    track = g.track_topics(t.track_id)
    nth = track.index(topic_id)

    def beside(i: int) -> dict[str, str] | None:
        return {"id": track[i], "name": g.topics[track[i]].name} if 0 <= i < len(track) else None

    return {
        "id": t.id, "name": t.name, "summary": t.summary, "track_id": t.track_id, "track": g.tracks[t.track_id].name,
        # Its place in its track, and the topics either side of it: the order the Map lists them in.
        "in_track": {"nth": nth + 1, "of": len(track), "previous": beside(nth - 1), "next": beside(nth + 1)},
        "maths": subjects.is_maths(t.track_id),
        "key_concepts": t.key_concepts, "next_level": _next_level(db, g, topic_id, edges.get(topic_id, 0)), "target": t.target_level, "edge": edges.get(topic_id, 0),
        "levels": [{
            "level": lvl, "description": t.levels.get(str(lvl), ""),
            "p": round(mastery.mean(levels[lvl]), 3) if lvl in levels else None,
            "status": "hard" if lvl in flagged else mastery.status(levels.get(lvl)),
            "hard_reason": flagged[lvl].reason if lvl in flagged else None,
            "inferred": bool(levels[lvl].inferred) if lvl in levels else False,
            "next_review": scheduler._as_utc(units[lvl].due).isoformat() if lvl in units else None,
            "confirmed": scheduler.confirmed(units.get(lvl)),
        } for lvl in range(1, 6)],
        "prereqs": [{"id": e.prereq_id, "name": g.topics[e.prereq_id].name, "required": e.required_level,
                     "edge": edges.get(e.prereq_id, 0)} for e in g.prereqs.get(topic_id, [])],
        "unlocks": [{"id": e.topic_id, "name": g.topics[e.topic_id].name} for e in g.dependents.get(topic_id, [])],
        "attempts": [{"id": a.id, "created_at": a.created_at.isoformat(), "kind": a.item.kind, "level": a.item.level,
                      "score": a.score, "context": a.context, "prompt": a.item.prompt[:300],
                      "verdict": a.feedback.get("verdict")} for a in attempts],
        "resources": [_resource(r) for r in db.scalars(select(Resource).where(Resource.topic_id == topic_id))],
        "explanation": {"text": explanation.text, "score": explanation.score,
                        "feedback": explanation.feedback.get("feedback", "")} if explanation else None,
        "leetcode": [leetcode.as_dict(p, {topic_id: mastery.reach_level(levels)}) for p in db.scalars(
            select(LeetCodeProblem).where(LeetCodeProblem.topic_id == topic_id).order_by(LeetCodeProblem.order_index))],
        "obsidian_uri": obsidian_uri(notes.topic_rel(t)),
        # Where this topic goes from here: the path projects that use it, and whether it can be
        # taken deeper than its target (L4 Analyse, L5 Design: optional).
        "projects": progression.projects_using(get_settings().curriculum_dir, topic_id),
        "can_go_deeper": t.target_level <= edges.get(topic_id, 0) < 5,
        "testout_level": sess.testout_level(t, edges.get(topic_id, 0)),
        "added_on": t.added_on, "added_from": t.added_from,
        "goal": topic_id in (get_setting(db, "goals") or []),
        "slips": slip.count(db, topic_id),  # answers marked as silly mistakes (left out of `attempts`)
        # Everything still in the way, most fundamental first: what a goal's sessions work through.
        "path": [{"id": p, "name": g.topics[p].name, "track": g.tracks[g.topics[p].track_id].name,
                  "edge": edges.get(p, 0), "needed": level, "ready": not missing_prereqs(g, edges, p)}
                 for p, level in ((p, need[p]) for p in path_order(g, need))],
    }


class GoalBody(BaseModel):
    on: bool


@router.put("/topics/{topic_id}/goal")
def set_goal(topic_id: str, body: GoalBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Work toward a topic: daily sessions take the topics on the way to it first."""
    if topic_id not in load_graph(db).topics:
        raise HTTPException(404, "Topic not found")
    if body.on and is_drill_topic(topic_id):
        raise HTTPException(409, "This is taught inside interview drills, not daily sessions.")
    goals = [g for g in get_setting(db, "goals") or [] if g != topic_id] + ([topic_id] if body.on else [])
    set_setting(db, "goals", goals)
    return {"goals": goals}


class HardBody(BaseModel):
    on: bool


@router.put("/topics/{topic_id}/levels/{level}/hard")
def set_hard(topic_id: str, level: int, body: HardBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Un-flag a hard level (engine/hard.py): it ramps like any other from now on. Flagging is the
    engine's, so only `on: false` is taken."""
    if topic_id not in load_graph(db).topics:
        raise HTTPException(404, "Topic not found")
    if body.on:
        raise HTTPException(400, "Levels are flagged hard by how your answers go, not by hand.")
    hard.dismiss(db, topic_id, level)
    return {"ok": True}


@router.get("/open-topics")
def open_topics(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Topics you've started and not finished (the depth plan's open topics), and those you've
    parked: set aside, off the frontier and out of the limit, until you un-park them."""
    from swe_tutor.db.settings_store import get_setting
    from swe_tutor.engine import session as study

    g = load_graph(db)
    edges = mastery.topic_edges(db)
    started = study._in_progress_topics(db)
    plan = get_setting(db, "depth_plan")

    def row(tid: str) -> dict[str, Any]:
        t = g.topics[tid]
        return {"topic_id": tid, "name": t.name, "track": g.tracks[t.track_id].name, "edge": edges.get(tid, 0),
                "target": t.target_level}

    from swe_tutor.engine import pace

    resting, _ = pace.levels(db, edges)
    frontier = [f for f in compute_frontier(g, edges, started) if f.in_progress and not is_repo_track(f.track_id)]
    parked = [row(t) for t in sorted(g.parked) if g.active(t)]
    # What the limit counts: open topics not resting after a struggle (session.plan_daily).
    counted = sum((f.topic_id, f.level) not in resting for f in frontier)
    return {"open": [row(f.topic_id) for f in frontier], "parked": parked, "counted": counted,
            "limit": plan["wip_limit"] if plan else None}


class ParkBody(BaseModel):
    on: bool


@router.put("/topics/{topic_id}/park")
def set_parked(topic_id: str, body: ParkBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Park an open topic (set it aside: off the frontier and out of the open-topic limit, its
    reviews still coming) or un-park it, which also gives it a fresh two weeks before one is parked
    for you (engine/pace.py quiet)."""
    from swe_tutor.db.settings_store import get_setting

    if topic_id not in load_graph(db).topics:
        raise HTTPException(404, "Topic not found")
    parked = [t for t in get_setting(db, "parked_topics") or [] if t != topic_id] + ([topic_id] if body.on else [])
    set_setting(db, "parked_topics", parked)
    log = {t: e for t, e in (get_setting(db, "park_log") or {}).items() if t != topic_id}
    set_setting(db, "park_log", log if body.on else {**log, topic_id: {"on": False, "at": datetime.now(UTC).isoformat()}})
    return {"parked": parked}


@router.get("/goals")
def list_goals(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Every goal steering daily sessions, in one place: the topics you made goals, and the ones
    active codebases and job applications add while they're active (engine/interview.steering)."""
    from swe_tutor.engine import codebase, interview

    g, has = load_graph(db), subjects.features(db)
    edges = mastery.topic_edges(db)

    def row(tid: str) -> dict[str, Any]:
        t = g.topics[tid]
        return {"id": tid, "name": t.name, "track": g.tracks[t.track_id].name, "edge": edges.get(tid, 0),
                "target": t.target_level, "to_go": len(path_to(g, edges, tid))}

    automatic = [{"kind": "codebase", "name": r.name, "link": f"/codebases/{r.slug}",
                  "topics": [row(t) for t in codebase.concept_topics(g, r)]}
                 for r in (codebase.active(db) if "codebases" in has else [])]
    automatic += [{"kind": "application", "name": f"{a.company}: {a.role}", "link": f"/interviews/{a.id}",
                   "topics": [row(t) for t in interview.focus_topics(a) if g.in_scope(t)]}
                  for a in (interview.active(db) if "interviews" in has else []) if not interview.is_own(a)]
    return {"own": [row(t) for t in get_setting(db, "goals") or [] if g.in_scope(t)],
            "automatic": [a for a in automatic if a["topics"]]}


# ---------------------------------------------------------------- resources


def _resource(r: Resource) -> dict[str, Any]:
    return {"id": r.id, "topic_id": r.topic_id, "url": r.url, "title": r.title, "kind": r.kind, "why": r.why,
            "est_minutes": r.est_minutes, "level": r.level, "free": r.free, "author": r.author, "status": r.status,
            "rating": r.rating, "validated": r.validated, "created_at": r.created_at.isoformat()}


CURRENT_DAYS = 14


@router.get("/resources")
def list_resources(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    g = load_graph(db)
    # Topics you've answered questions on lately: the Library shows their resources first.
    since = datetime.now(UTC) - timedelta(days=CURRENT_DAYS)
    current = set(db.scalars(select(Item.topic_id).join(Attempt, Attempt.item_id == Item.id)
                             .where(Attempt.created_at >= since)))
    out = []
    for r in db.scalars(select(Resource).order_by(Resource.created_at.desc())):
        d = _resource(r)
        d["topic_name"] = g.topics[r.topic_id].name if r.topic_id in g.topics else r.topic_id
        d["current"] = r.topic_id in current
        out.append(d)
    return out


@router.post("/topics/{topic_id}/resources/find")
def find_resources(topic_id: str, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    g = load_graph(db)
    if topic_id not in g.topics:
        raise HTTPException(404, "Topic not found")
    level = min(5, mastery.topic_edges(db).get(topic_id, 0) + 1)
    rows = resources.find_resources(db, g, topic_id, level)
    notes.write_topic_note(db, g, topic_id)
    return [_resource(r) for r in rows]


class ResourceUpdate(BaseModel):
    status: str | None = None
    rating: int | None = None


@router.patch("/resources/{resource_id}")
def update_resource(resource_id: int, body: ResourceUpdate, bg: BackgroundTasks,
                    db: Session = Depends(get_db)) -> dict[str, Any]:
    from swe_tutor.engine import prepare
    from swe_tutor.engine import session as sess

    r = db.get(Resource, resource_id)
    if r is None:
        raise HTTPException(404, "Resource not found")
    if body.status is not None:
        if body.status not in ("todo", "doing", "done", "skipped"):
            raise ValueError("status must be todo, doing, done or skipped")
        if body.status == "done" and r.status != "done":
            # Quiz on it next session and a week later; write the questions now so they're ready.
            sess.queue_resource_recall(db, r)
            bg.add_task(prepare.resource_questions_later, r.id)
        elif body.status != "done" and r.status == "done":
            sess.forget_resource_recall(db, r.id)
        r.status = body.status
        r.completed_at = datetime.now(UTC) if body.status == "done" else None
    if body.rating is not None:
        r.rating = max(1, min(5, body.rating))
    db.flush()
    notes.write_topic_note(db, load_graph(db), r.topic_id)
    db.commit()  # before the background job reads it
    return _resource(r)


# ---------------------------------------------------------------- leetcode


@router.get("/leetcode")
def list_leetcode(db: Session = Depends(get_db)) -> dict[str, Any]:
    if "leetcode" not in subjects.features(db):
        return {"problems": [], "recommended": [], "due": [], "locked": {}}
    edges, reach = mastery.topic_edges_and_reach(db)
    problems = list(db.scalars(select(LeetCodeProblem).order_by(LeetCodeProblem.order_index)))
    return {"problems": [leetcode.as_dict(p, reach) for p in problems],
            "recommended": [p.slug for p in leetcode.recommended(db, reach, 5)],
            "due": [p.slug for p in leetcode.due_resolves(db)],
            # Each locked pattern: the topics and lessons still to learn before its problems open.
            "locked": leetcode.unlock_paths(load_graph(db), edges, reach, problems)}


class LeetCodeSubmit(BaseModel):
    code: str
    minutes: int | None = None
    used_help: bool = False


@router.post("/leetcode/{slug}/submit")
def submit_leetcode(slug: str, body: LeetCodeSubmit, db: Session = Depends(get_db)) -> dict[str, Any]:
    if not body.code.strip():
        raise ValueError("Paste your solution first.")
    return leetcode.submit_solution(db, slug, body.code, body.minutes, body.used_help)


@router.get("/leetcode/{slug}/submissions")
def leetcode_submissions(slug: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Every solution submitted for this problem, newest first, with its review."""
    if db.get(LeetCodeProblem, slug) is None:
        raise HTTPException(404, "Problem not found")
    return {"submissions": leetcode.submissions(db, slug)}


# ---------------------------------------------------------------- projects


def _project(p: Project, g) -> dict[str, Any]:
    return {
        "id": p.id, "title": p.title, "pitch": p.pitch, "status": p.status, "est_hours": p.est_hours,
        "stack": p.stack, "scale_challenges": p.scale_challenges, "repo_path": p.repo_path,
        "topics": [{"id": t, "name": g.topics[t].name} for t in p.topic_ids if t in g.topics],
        "milestones": [{"id": m.id, "title": m.title, "description": m.description, "acceptance": m.acceptance,
                        "status": m.status, "review": m.review, "notes": m.notes,
                        "topics": [{"id": t, "name": g.topics[t].name} for t in m.topic_ids if t in g.topics]}
                       for m in p.milestones],
        "obsidian_uri": obsidian_uri(notes.project_rel(p)),
    }


@router.get("/projects")
def list_projects(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    if "projects" not in subjects.features(db):
        return []
    g = load_graph(db)
    return [_project(p, g) for p in db.scalars(select(Project).order_by(Project.created_at.desc()))]


@router.get("/progression")
def get_progression(db: Session = Depends(get_db)) -> dict[str, Any]:
    """How your code gets harder: the coding block, build tasks and the project path, with where you are."""
    if "projects" not in subjects.features(db):
        return {}
    return progression.ladder(db, load_graph(db), get_settings().curriculum_dir)


@router.get("/projects/path")
def get_project_path(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    if "projects" not in subjects.features(db):
        return []
    return project_path.path_status(db, load_graph(db), get_settings().curriculum_dir)


@router.post("/projects/path/{key}/start")
def start_path_project(key: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    g = load_graph(db)
    p = project_path.start(db, g, get_settings().curriculum_dir, key)
    notes.write_project_note(db, g, p)
    return _project(p, g)


@router.post("/projects/propose")
def propose_projects() -> dict[str, Any]:
    """Have Claude design projects around your frontier: a job you can leave (engine/jobs.py), like the other long ones here."""
    def work() -> dict[str, Any]:
        with session_scope() as db:
            return {"projects": len(projects.propose(db, load_graph(db)))}

    return jobs.start("project_ideas", work)


class ProjectStatus(BaseModel):
    status: str


@router.post("/projects/{project_id}/status")
def set_project_status(project_id: int, body: ProjectStatus, db: Session = Depends(get_db)) -> dict[str, Any]:
    p = db.get(Project, project_id)
    if p is None:
        raise HTTPException(404, "Project not found")
    if body.status not in ("active", "done", "dropped", "proposed"):
        raise ValueError("Invalid status")
    p.status = body.status
    db.flush()
    g = load_graph(db)
    if body.status != "proposed":
        notes.write_project_note(db, g, p)
    return _project(p, g)


class MilestoneReview(BaseModel):
    repo_path: str
    notes: str = ""


@router.post("/milestones/{milestone_id}/review")
def review_milestone(milestone_id: int, body: MilestoneReview, db: Session = Depends(get_db)) -> dict[str, Any]:
    m = db.get(Milestone, milestone_id)
    if m is None:
        raise HTTPException(404, "Milestone not found")

    def work() -> dict[str, Any]:
        with session_scope() as db:
            m, g = db.get(Milestone, milestone_id), load_graph(db)
            projects.review_milestone(db, g, m, body.repo_path, body.notes)
            notes.write_project_note(db, g, m.project)
            return {"reviewed_at": m.review["reviewed_at"]}

    return jobs.start("milestone_review", work, about=milestone_id, title=m.title)


class MilestoneStatus(BaseModel):
    status: str
    notes: str | None = None


@router.post("/milestones/{milestone_id}/status")
def set_milestone_status(milestone_id: int, body: MilestoneStatus, db: Session = Depends(get_db)) -> dict[str, Any]:
    m = db.get(Milestone, milestone_id)
    if m is None:
        raise HTTPException(404, "Milestone not found")
    if body.status not in ("todo", "doing", "done"):
        raise ValueError("Invalid status")
    m.status = body.status
    if body.notes is not None:
        m.notes = body.notes
    db.flush()
    g = load_graph(db)
    notes.write_project_note(db, g, m.project)
    return _project(m.project, g)


# ---------------------------------------------------------------- lessons worth building


@router.get("/lesson-suggestions")
def list_lesson_suggestions(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    return lesson_suggestions.as_dicts(db, load_graph(db))


class SuggestFrom(BaseModel):
    kind: Literal["milestone", "leetcode"]
    id: int  # the milestone, or the LeetCode submission


@router.post("/lesson-suggestions/check")
def check_lesson_suggestions(body: SuggestFrom, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Suggest lessons from a review you've had. A review already read isn't read again."""
    lesson_suggestions.check(db, body.kind, body.id)
    return lesson_suggestions.as_dicts(db, load_graph(db))


class LessonRequest(BaseModel):
    text: str


@router.post("/lesson-suggestions/ask")
def ask_for_lesson(body: LessonRequest, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """A lesson you want, in your own words: suggested like the rest, to build when you choose."""
    lesson_suggestions.ask(db, body.text)
    return lesson_suggestions.as_dicts(db, load_graph(db))


class BuildLesson(BaseModel):
    title: str
    covers: list[str] = []


@router.post("/lesson-suggestions/{suggestion_id}/build")
def build_lesson(suggestion_id: int, body: BuildLesson) -> dict[str, Any]:
    """Write a suggestion's lesson, as edited, adding its topic if it's a new one (engine/lesson_build.py)."""
    def work() -> dict[str, Any]:
        with session_scope() as db:
            row = lesson_build.build(db, suggestion_id, body.title, body.covers)
            g = load_graph(db)
            _write_notes(db, {row.topic_id} | {e.prereq_id for e in g.prereqs.get(row.topic_id, [])})
            return {"topic_id": row.topic_id}

    return jobs.start("lesson_build", work, about=suggestion_id, title=body.title)


@router.post("/lesson-suggestions/{suggestion_id}/extend")
def build_on_lesson(suggestion_id: int, db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Build on this: suggest the lessons that take a built one further. None is built until you say so."""
    lesson_suggestions.extend(db, suggestion_id)
    return lesson_suggestions.as_dicts(db, load_graph(db))


class SuggestionStatus(BaseModel):
    status: Literal["suggested", "dismissed"]


@router.post("/lesson-suggestions/{suggestion_id}/status")
def set_lesson_suggestion_status(suggestion_id: int, body: SuggestionStatus,
                                 db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    """Dismiss a suggestion, or bring a dismissed one back."""
    row = db.get(LessonSuggestion, suggestion_id)
    if row is None:
        raise HTTPException(404, "Suggestion not found")
    if row.status not in ("suggested", "dismissed"):
        raise ValueError("This lesson is already built.")
    row.status = body.status
    db.flush()
    return lesson_suggestions.as_dicts(db, load_graph(db))


# ---------------------------------------------------------------- curriculum research


class ResearchBody(BaseModel):
    focus: str = ""


def _concepts() -> list:
    from swe_tutor.curriculum.concepts import read_concepts

    settings = get_settings()
    return read_concepts(settings.curriculum_dir, settings.added_topics_path)


@router.post("/curriculum/research")
def research(body: ResearchBody) -> dict[str, Any]:
    """Search for what the curriculum is missing. What it finds is kept until you add some of it, or search again."""
    def work() -> dict[str, Any]:
        with session_scope() as db:
            g = load_graph(db)
        return {"focus": body.focus, **curriculum_research.research(g, body.focus, _concepts()).model_dump()}

    return jobs.start("curriculum_research", work, title=body.focus, keep=True)


@router.delete("/curriculum/research")
def drop_research() -> dict[str, Any]:
    """You want none of what it found."""
    jobs.forget("curriculum_research")
    return {}


class ApproveBody(BaseModel):
    topics: list[TopicProposal]
    focus: str = ""


def _write_notes(db: Session, topic_ids: set[str]) -> None:
    """Notes for topics the curriculum just changed around, and the concepts they belong to."""
    g = load_graph(db)
    for tid in topic_ids:
        if tid in g.topics:
            notes.write_topic_note(db, g, tid)
    notes.write_concept_notes(db, g, topic_ids)


@router.post("/curriculum/approve")
def approve(body: ApproveBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    settings = get_settings()
    try:
        counts = curriculum_research.approve(db, settings.curriculum_dir, body.topics,
                                             settings.added_topics_path, body.focus)
    except CurriculumError as e:
        raise HTTPException(400, str(e)) from e
    jobs.forget("curriculum_research")
    touched = {t.id for t in body.topics} | {r.id for t in body.topics for r in t.required_by} \
        | {p for t in body.topics for p in t.prereq_ids}
    _write_notes(db, touched)
    return counts


@router.get("/curriculum/added")
def added_topics(db: Session = Depends(get_db)) -> list[dict[str, Any]]:
    settings = get_settings()
    g = load_graph(db)
    added = [e for e in curriculum_research.added(settings.curriculum_dir, settings.added_topics_path)
             if g.in_scope(e["id"])]
    used = curriculum_research.in_use(db, [e["id"] for e in added])
    return [{**e, "removable": e["id"] not in used} for e in added]


@router.delete("/curriculum/topics/{topic_id}")
def remove_topic(topic_id: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Take an added topic you haven't started back out of the curriculum."""
    settings = get_settings()
    g = load_graph(db)
    neighbours = {e.prereq_id for e in g.prereqs.get(topic_id, [])} | {e.topic_id for e in g.dependents.get(topic_id, [])}
    try:
        counts = curriculum_research.remove(db, settings.curriculum_dir, topic_id, settings.added_topics_path)
    except CurriculumError as e:
        raise HTTPException(400, str(e)) from e
    set_setting(db, "goals", [x for x in get_setting(db, "goals") or [] if x != topic_id])
    _write_notes(db, neighbours)
    return counts
