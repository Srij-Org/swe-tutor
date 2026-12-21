"""Codebases you study (engine/codebase.py): their breakdowns, modes and sessions. Mac only: none
of these routes are on the phone's allowlist, so a private repo's code never leaves the Mac's API."""

from pathlib import Path
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.capabilities import need
from swe_tutor.config import get_settings
from swe_tutor.curriculum.subjects import features
from swe_tutor.db.base import get_db
from swe_tutor.db.models import Item, Repo
from swe_tutor.engine import codebase, codebase_prep, mastery, reading_path
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.runner import repo_runner

router = APIRouter()

SKILL = "codebase-profile"
MAX_FILE_LINES = 4000


def commands(slug: str | None = None, gaps: list[str] | None = None) -> dict[str, str]:
    """What to say to Claude Code (in this project) to add, update or top up a codebase. A top-up
    names the topic levels that ran out (topic@level), since the run can't see this page."""
    target = slug or "<a folder path or GitHub URL>"
    return {"add": f"/{SKILL} {target}", "update": f"/{SKILL} update {slug or '<slug>'}",
            "top_up": f"/{SKILL} top-up {slug or '<slug>'}" + (f" {' '.join(gaps)}" if gaps else "")}


def _repo(db: Session, slug: str) -> Repo:
    need("codebases", "Codebases")
    repo = codebase.by_slug(db, slug)
    if repo is None:
        raise HTTPException(404, "Codebase not found")
    return repo


def write_note(db: Session, repo: Repo) -> None:
    """Its note in the vault (Codebases/), after it changes; the vault never fails a request."""
    from swe_tutor.vault import notes

    try:
        notes.write_codebase_note(db, load_graph(db), repo)
    except OSError:
        pass


def _modes() -> list[dict[str, Any]]:
    return [{"id": m, "name": codebase.MODE_NAMES[m], "blurb": codebase.MODE_BLURBS[m],
             "target": codebase.MODE_TARGET.get(m)} for m in codebase.MODES]


@router.get("/codebases")
def list_codebases(db: Session = Depends(get_db)) -> dict[str, Any]:
    need("codebases", "Codebases")
    if "codebases" not in features(db):
        return {"codebases": [], "modes": [], "folder": str(get_settings().repos_dir),
                "commands": {}}
    graph = load_graph(db)
    edges = mastery.topic_edges(db)
    repos = list(db.scalars(select(Repo).order_by(Repo.status, Repo.created_at.desc())))
    summaries = [codebase.summary(db, graph, r, edges) for r in repos]
    names = {t.id: t.name for t in graph.topics.values()}
    return {"codebases": summaries, "modes": _modes(),
            "folder": str(get_settings().repos_dir), "commands": commands(),
            "reading_path": reading_path.listing(names, summaries, {r.id: r.state or {} for r in repos})}


@router.post("/codebases/import")
def import_codebases(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Import the folders in data/repos/ (no API calls): new codebases, changed ones, new questions."""
    need("codebases", "Codebases")
    from swe_tutor.engine import repo_import

    settings = get_settings()
    reports = repo_import.import_all(db, settings.repos_dir, settings.curriculum_dir, settings.added_topics_path)
    for r in reports:
        if (r.created or r.updated) and (repo := codebase.by_slug(db, r.slug)) is not None:
            write_note(db, repo)
    return {"reports": [r.as_dict() for r in reports], "folder": str(settings.repos_dir)}


def detail(db: Session, graph: Graph, repo: Repo) -> dict[str, Any]:
    from swe_tutor.engine.brain import topic_states

    edges = mastery.topic_edges(db)
    states = topic_states(db, graph, edges)
    profile = repo.profile or {}
    extras = {t["id"]: t for t in profile.get("topics", [])}

    def topic(tid: str) -> dict[str, Any]:
        t = graph.topics[tid]
        return {"id": tid, "name": t.name, "summary": t.summary, "edge": edges.get(tid, 0),
                "target": t.target_level, "state": states.get(tid, "locked"),
                "kind": extras.get(tid, {}).get("kind"), "module": extras.get(tid, {}).get("module"),
                "needs": [{"topic_id": e.prereq_id, "name": graph.topics[e.prereq_id].name, "level": e.required_level}
                          for e in graph.prereqs.get(tid, []) if edges.get(e.prereq_id, 0) < e.required_level]}

    stock = codebase.stock(db, graph, repo)
    concept_why = {c["topic_id"]: c for c in profile.get("concepts", [])}
    concepts = [{**topic(t), "why": concept_why.get(t, {}).get("why", ""), "where": concept_why.get(t, {}).get("where", [])}
                for t in codebase.concept_topics(graph, repo)]
    from swe_tutor.engine import interview

    past_work = [{"id": a.id, "company": a.company, "role": a.role} for a in interview.active(db)
                 if interview.is_experience(a)]
    return {
        **codebase.summary(db, graph, repo, edges),
        "past_work": past_work,
        "questions_by_mode": codebase.questions_by_mode(db, repo),
        "breakdown": {k: profile.get(k) for k in ("overview", "architecture", "flows", "decisions", "risks",
                                                   "review_checklist", "history")},
        "proposals": profile.get("proposals", []),
        "topics": [topic(t) for t in codebase.repo_topics(graph, repo)],
        "concepts": concepts,
        # The topics its sessions teach before its next own topic opens (not in either list above).
        "on_the_way": codebase.on_the_way(graph, edges, repo),
        "stock": stock,
        "modes_available": [m for m in _modes() if m["id"] not in reading_path.banned_for(repo.state)],
        "commands": commands(repo.slug, [f"{s['topic_id']}@{s['level']}" for s in stock if s["needs_topup"]]),
        "studies_topics": codebase.studies_topics(repo),
        "tests": repo_runner.status(repo),
        "prep": codebase_prep.overview(db, graph, repo, edges),
    }


@router.get("/codebases/{slug}")
def get_codebase(slug: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    repo = _repo(db, slug)
    return detail(db, load_graph(db), repo)


class CodebasePatch(BaseModel):
    modes: list[str] | None = None
    private: bool | None = None
    status: str | None = None
    # Link to an interview past-work entry (0: unlink): its Defend questions join application drills.
    application_id: int | None = None
    # Interview prep: the task types it covers (switching on their modes), the interviewer's tone.
    prep_tasks: list[str] | None = None
    skeptical: bool | None = None


@router.patch("/codebases/{slug}")
def update_codebase(slug: str, body: CodebasePatch, db: Session = Depends(get_db)) -> dict[str, Any]:
    repo = _repo(db, slug)
    if body.modes is not None:
        unknown = [m for m in body.modes if m not in codebase.MODES]
        if unknown:
            raise HTTPException(422, f"Unknown modes: {', '.join(unknown)}")
        try:
            codebase.set_modes(db, repo, body.modes)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    if body.private is not None and body.private != repo.private:
        codebase.set_private(db, repo, body.private)
    if body.status is not None:
        codebase.set_status(db, repo, body.status)
    if body.application_id is not None:
        codebase.link_past_work(db, repo, body.application_id or None)
    if body.prep_tasks is not None or body.skeptical is not None:
        try:
            codebase_prep.set_prep(db, repo, body.prep_tasks, body.skeptical)
        except ValueError as e:
            raise HTTPException(422, str(e)) from e
    db.flush()
    write_note(db, repo)
    return detail(db, load_graph(db), repo)


class ProposalsBody(BaseModel):
    approve: list[str] = []
    dismiss: list[str] = []


@router.post("/codebases/{slug}/proposals")
def decide_proposals(slug: str, body: ProposalsBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Add approved concepts the curriculum lacks to your curriculum; dismiss others."""
    repo = _repo(db, slug)
    added = codebase.decide_proposals(db, repo, body.approve, body.dismiss)
    return {**detail(db, load_graph(db), repo), "added": added}


class StartBody(BaseModel):
    minutes: int | None = None


@router.post("/codebases/{slug}/session")
def start_session(slug: str, body: StartBody, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A session on the codebase: its due reviews, then its next topics (or the concepts in the way)."""
    from swe_tutor.engine import prepare

    repo = _repo(db, slug)
    s = codebase.start_session(db, repo, body.minutes if body.minutes in (15, 30, 45) else None)
    if not s.state["queue"]:
        db.rollback()
        raise HTTPException(409, "Nothing to study here right now: every topic is at its depth, or its questions "
                            "ran out (see Top-ups).")
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "steps": len(s.state["queue"])}


@router.post("/codebases/{slug}/prep/session")
def start_prep(slug: str, body: StartBody, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """An Interview prep session: the task types you picked, weakest first, at your rung."""
    from swe_tutor.engine import prepare

    repo = _repo(db, slug)
    s = codebase_prep.start_prep(db, repo, body.minutes if body.minutes in codebase_prep.PREP_MINUTES else None)
    if not s.state["queue"]:
        db.rollback()
        raise HTTPException(409, "Nothing to practise right now: every question you're ready for is answered right, "
                            "or the bank needs a top-up (see Keeping it current on Learn).")
    db.commit()
    bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "steps": len(s.state["queue"])}


class TopupBody(BaseModel):
    topic_id: str | None = None
    level: int | None = None
    task: str | None = None


@router.post("/codebases/{slug}/topup")
def top_up(slug: str, body: TopupBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A few more questions written in the app (a topic level that ran out, or a task type with
    none), each kept only if it passes the import's checks against the code."""
    from swe_tutor.llm.codebase_topup import TopupError, write

    repo = _repo(db, slug)
    try:
        result = write(db, load_graph(db), repo, body.topic_id, body.level, body.task)
    except TopupError as e:
        raise HTTPException(422, str(e)) from e
    db.commit()
    return {"topup": result.as_dict(), **detail(db, load_graph(db), repo)}


class MockBody(BaseModel):
    minutes: int
    tasks: list[str]


@router.post("/codebases/{slug}/mock")
def start_mock(slug: str, body: MockBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A timed mock interview: orient, your chosen tasks, a defend exchange, then the debrief."""
    from swe_tutor.engine import codebase_mock

    repo = _repo(db, slug)
    try:
        s = codebase_mock.start_mock(db, repo, body.minutes, body.tasks)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    if not s.state["queue"]:
        db.rollback()
        raise HTTPException(409, "No questions for those task types yet: ask Claude Code for a top-up.")
    db.commit()
    return {"session_id": s.id, "steps": len(s.state["queue"]), "dropped": s.state["mock"]["dropped"]}


@router.post("/codebases/{slug}/diagnostic")
def start_diagnostic(slug: str, bg: BackgroundTasks, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A quick diagnostic over the curriculum concepts this codebase relies on."""
    from swe_tutor.engine import prepare

    repo = _repo(db, slug)
    s = codebase.concept_diagnostic(db, repo)
    db.commit()
    if s.ended_at is None:
        bg.add_task(prepare.prepare_session, s.id)
    return {"session_id": s.id, "ended": s.ended_at is not None}


@router.post("/codebases/{slug}/prepare")
def prepare_tests(slug: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Make the repo's test environment for change tasks: a checkout at its commit, then its setup
    (installing dependencies, so with network). Can take minutes."""
    repo = _repo(db, slug)
    db.commit()  # never hold a write lock through a long setup
    result = repo_runner.prepare(repo)
    return {"ok": result.ok, "output": result.output[-4000:], "tests": repo_runner.status(repo)}


def _change_item(db: Session, item_id: int) -> Item:
    item = db.get(Item, item_id)
    if item is None or item.kind != "change":
        raise HTTPException(404, "Not a change task")
    return item


class PlanBody(BaseModel):
    plan: str
    answered: list[dict[str, str]] = []


@router.post("/codebases/change/{item_id}/plan")
def change_plan(item_id: int, body: PlanBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Your plan for a change task, told to the interviewer: their next question on it, or none
    (the editor opens)."""
    from swe_tutor.engine.codebase_prep import skeptical_for

    item = _change_item(db, item_id)
    skeptical = skeptical_for(db, item)
    db.commit()  # never hold a write lock during Claude calls
    return {"follow_up": codebase.plan_follow_up(item, body.plan, body.answered, skeptical=skeptical)}


class ChangeRunBody(BaseModel):
    files: dict[str, str]


@router.post("/codebases/change/{item_id}/run")
def change_run(item_id: int, body: ChangeRunBody, db: Session = Depends(get_db)) -> dict[str, Any]:
    """Run the repo's tests and the task's hidden checks on your files (doesn't submit)."""
    item = _change_item(db, item_id)
    db.commit()
    result = repo_runner.run(item, body.files)
    return {**result.as_dict(), "diff": result.diff}


@router.get("/codebases/{slug}/file")
def read_file(slug: str, path: str, db: Session = Depends(get_db)) -> dict[str, Any]:
    """A file of the repo as it was at the analysed commit (git's copy, so only files the repo
    tracks), for the code viewer."""
    from swe_tutor.engine.repo_import import CodeAtCommit, _lang

    repo = _repo(db, slug)
    code = CodeAtCommit(Path(repo.path), repo.commit_sha)
    lines = code.lines(path) if repo.commit_sha and Path(repo.path).is_dir() else None
    if lines is None:
        raise HTTPException(404, f"{path} isn't in {repo.name} at {repo.commit_sha[:10]}")
    return {"path": path.removeprefix("./"), "commit": repo.commit_sha, "lang": _lang(path),
            "lines": lines[:MAX_FILE_LINES], "truncated": len(lines) > MAX_FILE_LINES}
