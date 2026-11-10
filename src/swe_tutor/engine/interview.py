"""Interview prep: job applications, their interview profiles, and how they steer daily learning.

An application is a company and a role. Its **profile** says what that company's interviews look
like now: the rounds (coding, system design, role knowledge; never behavioural), their usual
length and format (can code be run? is an AI assistant allowed?), the curriculum topics they
focus on, questions reported by people who sat them (with source and date), the bar, and
skills the curriculum lacks (proposed as new topics). Profiles usually come from files written
outside the app (engine/interview_import.py), or from the optional in-app research.

Interview questions are bank items tied to their application (`Item.application_id`), asked only
in its drills. Their marks count as evidence on the curriculum topics they touch, so drills and
daily learning build one record of what you know.

While an application is active, daily learning is steered toward it (`steering`): its focus
topics pull the frontier like goals do, and topics on the exclusion list (things today's
interviews don't ask, such as shell commands) aren't started as new topics. Ones you've started
keep their reviews, and nothing on the way to a focus topic is held back.
"""

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import JobApplication, LearnerDocument
from swe_tutor.db.settings_store import get_setting
from swe_tutor.engine.frontier import path_to
from swe_tutor.engine.graph import Graph

if TYPE_CHECKING:
    from swe_tutor.db.models import Attempt, Item, StudySession

ROUNDS = ("coding", "design", "knowledge")
ROUND_NAMES = {"coding": "Coding", "design": "System design", "knowledge": "Role knowledge"}
# The depth an interview question evidences: knowledge is explaining (L2), coding is applying
# (L3); design stages are set per stage (engine/interview.py design sets), L3 to L4. Always
# clamped to the topic's own target depth, and at least L2.
ROUND_LEVEL = {"knowledge": 2, "coding": 3, "design": 4}
PROVENANCE = ("reported", "style", "general", "cv", "debrief")
DEFAULT_MINUTES = {"coding": 25, "design": 40, "knowledge": 5}
STATUSES = ("active", "archived")


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:60] or "application"


def evidence_level(graph: Graph, topic_id: str, level: int) -> int:
    """The level an interview answer counts at on a topic: the round's level, no deeper than the
    topic's target, and at least L2."""
    target = graph.topics[topic_id].target_level if topic_id in graph.topics else 3
    return max(2, min(level, target))


# ---------------------------------------------------------------- profiles


def _text(v: Any, limit: int = 4000) -> str:
    return " ".join(str(v or "").split())[:limit] if not isinstance(v, (dict, list)) else ""


def _int(v: Any, lo: int, hi: int, default: int) -> int:
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def _round_type(v: Any) -> str | None:
    """A round's type as one of ROUNDS; None for anything else (behavioural rounds are left out)."""
    t = str(v or "").strip().lower().replace(" ", "_")
    aliases = {"system_design": "design", "systems_design": "design", "sd": "design", "dsa": "coding",
               "algorithms": "coding", "technical": "knowledge", "role_knowledge": "knowledge",
               "domain": "knowledge", "ml": "knowledge", "ml_design": "design"}
    t = aliases.get(t, t)
    return t if t in ROUNDS else None


@dataclass
class FitReport:
    profile: dict[str, Any]
    warnings: list[str] = field(default_factory=list)


def fit_profile(graph: Graph, raw: dict[str, Any] | None) -> FitReport:
    """A profile cleaned up to fit the curriculum: rounds limited to coding, design and knowledge
    (behavioural ones dropped), topic ids that exist, numbers in range. Warnings say what went."""
    raw = raw or {}
    warnings: list[str] = []
    rounds = []
    for r in raw.get("rounds") or []:
        if not isinstance(r, dict):
            continue
        t = _round_type(r.get("type"))
        if t is None:
            warnings.append(f"Round '{r.get('type')}' left out: interview prep covers coding, system design and "
                            "role knowledge.")
            continue
        fmt = r.get("format") or {}
        rounds.append({
            "type": t, "count": _int(r.get("count"), 1, 6, 1),
            "minutes": _int(r.get("minutes"), 5, 120, DEFAULT_MINUTES[t]),
            "format": {"can_run_code": bool(fmt.get("can_run_code", t == "coding")),
                       "ai_allowed": bool(fmt.get("ai_allowed", False)), "editor": _text(fmt.get("editor"), 80)},
            "ml": bool(r.get("ml", False)), "notes": _text(r.get("notes"), 600),
        })
    seen: set[str] = set()
    focus = []
    for f in raw.get("focus") or []:
        tid = f.get("topic_id") if isinstance(f, dict) else f
        if tid not in graph.topics:
            warnings.append(f"Focus topic '{tid}' isn't in the curriculum.")
            continue
        if tid in seen:
            continue
        seen.add(tid)
        rt = _round_type(f.get("round")) if isinstance(f, dict) else None
        focus.append({"topic_id": tid, "round": rt or "knowledge", "why": _text(f.get("why"), 300)
                      if isinstance(f, dict) else ""})
    reported = []
    for q in raw.get("reported") or []:
        if not isinstance(q, dict) or not _text(q.get("title")):
            continue
        rt = _round_type(q.get("round"))
        if rt is None:
            continue
        reported.append({
            "round": rt, "title": _text(q.get("title"), 300), "leetcode_slug": _text(q.get("leetcode_slug"), 120),
            "url": _text(q.get("url"), 500), "source_title": _text(q.get("source_title"), 200),
            "source_url": _text(q.get("source_url"), 500), "reported_on": _text(q.get("reported_on"), 20),
            "topic_ids": [t for t in q.get("topic_ids") or [] if t in graph.topics],
        })
    bar = {r: _text((raw.get("bar") or {}).get(r), 800) for r in ROUNDS if (raw.get("bar") or {}).get(r)}
    sources = [{"title": _text(s.get("title"), 200), "url": _text(s.get("url"), 500),
                "accessed": _text(s.get("accessed"), 20)}
               for s in raw.get("sources") or [] if isinstance(s, dict) and _text(s.get("url"))]
    proposals = [p for p in raw.get("proposals") or [] if isinstance(p, dict) and p.get("id") and p.get("name")]
    # Exclusions this application asks for after all (labels from the exclusion list).
    overrides = list(dict.fromkeys(o.strip() for o in raw.get("exclusion_overrides") or [] if isinstance(o, str)))
    return FitReport({
        "summary": _text(raw.get("summary"), 1500), "level": _text(raw.get("level"), 60),
        "rounds": rounds, "focus": focus, "bar": bar, "reported": reported, "proposals": proposals,
        "exclusion_overrides": [o for o in overrides if o],
        "sources": sources,
        # Your own past work rather than a job application (see `experience_steps`).
        "experience": bool(raw.get("experience", False)),
    }, warnings)


def exclusions(db: Session) -> list[dict[str, Any]]:
    """The standing exclusion list: [{label, topic_ids, unless}]."""
    out = []
    for e in get_setting(db, "interview_exclusions") or []:
        if isinstance(e, dict) and str(e.get("label", "")).strip():
            out.append({"label": str(e["label"]).strip(), "topic_ids": [str(t) for t in e.get("topic_ids") or []],
                        "unless": str(e.get("unless") or "").strip()})
    return out


def fit_exclusions(graph: Graph, raw: list[Any]) -> list[dict[str, Any]]:
    """An edited exclusion list, with topic ids that exist and no empty or repeated labels."""
    out, labels = [], set()
    for e in raw or []:
        if not isinstance(e, dict):
            continue
        label = " ".join(str(e.get("label", "")).split())[:200]
        if not label or label.lower() in labels:
            continue
        labels.add(label.lower())
        out.append({"label": label, "topic_ids": [t for t in dict.fromkeys(e.get("topic_ids") or []) if t in graph.topics],
                    "unless": " ".join(str(e.get("unless") or "").split())[:300]})
    return out


# ---------------------------------------------------------------- applications


def active(db: Session) -> list[JobApplication]:
    """Applications that are active and have a profile you can drill on (imported, or reviewed)."""
    return [a for a in db.scalars(select(JobApplication).where(JobApplication.status == "active")
                                  .order_by(JobApplication.created_at))
            if a.reviewed_at is not None]


def is_experience(app: JobApplication) -> bool:
    """Your own past work rather than a job application: its questions are deep dives on what you
    built, and they also come up in your applications' drills."""
    return bool((app.profile or {}).get("experience"))


def focus_topics(app: JobApplication) -> list[str]:
    return [f["topic_id"] for f in (app.profile or {}).get("focus", [])]


def cv_text(db: Session) -> str:
    doc = db.scalars(select(LearnerDocument).where(LearnerDocument.kind == "cv")).first()
    return doc.text if doc else ""


@dataclass
class Steering:
    goals: list[str]  # topics the frontier is pulled toward (with your own goals)
    held_back: set[str]  # topics not to start as new topics


def steering(db: Session, graph: Graph, edges: dict[str, int], apps: list[JobApplication] | None = None) -> Steering:
    """How active applications (and codebases you're studying) steer daily learning: their focus
    topics (a codebase's concepts) join your goals, and
    excluded topics are held back, except ones on the way to a focus topic (or overridden by an
    application's profile). Callers only hold back topics you haven't started."""
    from swe_tutor.engine import codebase

    # Codebases you're studying pull their concepts in too (engine/codebase.py).
    own = list(dict.fromkeys([g for g in get_setting(db, "goals") or [] if g in graph.topics]
                             + codebase.concept_goals(db, graph)))
    apps = active(db) if apps is None else apps
    if not apps:
        return Steering(own, set())
    focus = [t for a in apps for t in focus_topics(a) if t in graph.topics]
    goals = list(dict.fromkeys(own + focus))
    overridden = {o for a in apps for o in (a.profile or {}).get("exclusion_overrides", [])}
    held = {t for e in exclusions(db) if e["label"] not in overridden for t in e["topic_ids"] if t in graph.topics}
    needed: set[str] = set(goals)
    for g in goals:
        needed |= set(path_to(graph, edges, g))
    return Steering(goals, held - needed)


def summary(app: JobApplication) -> dict[str, Any]:
    """An application as listed."""
    return {"id": app.id, "slug": app.slug, "company": app.company, "role": app.role, "status": app.status,
            "source": app.source, "reviewed": app.reviewed_at is not None, "experience": is_experience(app),
            "rounds": [r["type"] for r in (app.profile or {}).get("rounds", [])],
            "focus_count": len((app.profile or {}).get("focus", [])),
            "created_at": app.created_at.isoformat() if app.created_at else None,
            "archived_at": app.archived_at.isoformat() if app.archived_at else None}


# ---------------------------------------------------------------- missing skills


def decide_proposals(db: Session, app: JobApplication, approve: list[str], dismiss: list[str]) -> list[str]:
    """Add the approved missing-skill topics to your curriculum (data/added-topics.yaml, as
    catch-ups do), and put them in the application's focus. Returns the topic ids added. All
    local: no model calls."""
    from datetime import date

    from swe_tutor.config import get_settings
    from swe_tutor.curriculum.concepts import read_concepts
    from swe_tutor.engine import catchup
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import curriculum_research
    from swe_tutor.llm.schemas import TopicProposal

    profile = dict(app.profile or {})
    proposals = [dict(p) for p in profile.get("proposals", [])]
    graph = load_graph(db)
    settings = get_settings()
    chosen = []
    # Another application may have added the same skill already: it only needs this one's focus.
    existing = [p["id"] for p in proposals if p.get("id") in approve and p.get("status") != "added"
                and p["id"] in graph.topics]
    for p in proposals:
        if p.get("id") in approve and p.get("status") != "added" and p["id"] not in existing:
            try:
                chosen.append(TopicProposal.model_validate({**p, "rationale": p.get("rationale") or "Asked in interviews"}))
            except ValueError:
                continue
    concept_ids = {c.id for c in read_concepts(settings.curriculum_dir, settings.added_topics_path)}
    fitted = curriculum_research.fit(graph, chosen, concept_ids)
    because = f"Interview prep: {app.company}, {app.role}"
    kept = catchup.add_topics(db, [curriculum_research.entry(t, because, date.today().isoformat()) for t in fitted])
    added = [e["id"] for e in kept] + existing
    rounds = {p.get("id"): p.get("round") for p in proposals}
    for p in proposals:
        if p.get("id") in added:
            p["status"] = "added"
        elif p.get("id") in dismiss:
            p["status"] = "dismissed"
    focus = list(profile.get("focus", []))
    have = {f["topic_id"] for f in focus}
    focus += [{"topic_id": t, "round": _round_type(rounds.get(t)) or "knowledge", "why": "A skill the research found "
               "missing from your curriculum"} for t in added if t not in have]
    app.profile = {**profile, "proposals": proposals, "focus": focus}
    db.flush()
    return added


# ---------------------------------------------------------------- drills
#
# A drill is an open-ended session (kind "interview") of `interview` steps: question after
# question until you end it. The next question goes to your weakest area first, alternating the
# application's round types, with due re-solves at most every other question. Unseen questions
# from the application's bank (imported or written before) come first; when a slot has none,
# one is written (engine/prepare.py writes ahead, keeping two steps ready).
#
# Each exchange: your answer, then up to MAX_FOLLOW_UPS follow-ups chosen from the question's
# candidates, then one mark for the whole exchange (llm/interview.py).

MAX_FOLLOW_UPS = 3
QUEUE_AHEAD = 2
# How strict marking is per round: 1 counts the core points, 2 adds the solid ones, 3 the role's
# real bar. It rises after STAGE_UP marks in a row at or above CORRECT_SCORE.
STAGE_UP = 3
RECENT_MARKS = 8
# Roughly every CV_EVERY-th question is about your own projects, when there's a CV.
CV_EVERY = 5
PROVENANCE_ORDER = {"debrief": 0, "reported": 1, "cv": 2, "style": 3, "general": 4}
DEFAULT_TOPIC = {"knowledge": "be-api-design", "coding": "dsa-arrays-hashing", "design": "ds-design-process"}
# A design set's stages, each on the topic it's evidence for (the deep dive takes the set's own).
STAGE_TOPICS = {0: "ds-design-process", 1: "ds-estimation", 2: "be-api-design", 3: "ds-scalability"}
# ML/AI system design: the data and serving stages are about models.
ML_STAGE_TOPICS = {0: "ds-design-process", 1: "ds-estimation", 2: "ml-features", 3: "ml-serving"}
STAGE_NAMES = ("Requirements", "Estimates", "API and data model", "High-level design", "Deep dive")

PRIMERS = {
    "coding": """\
**How a coding interview is marked.** The code matters, and so does how you get there:

1. **Clarify** the problem first: input sizes, edge cases, what to return. Ask the interviewer.
2. **Say a brute force** and its complexity before optimising: it shows you can solve it at all.
3. **Plan the better idea** in a sentence or two (the pattern: hash map, two pointers, ...), then code.
4. **State time and space complexity** of what you wrote.
5. **Test aloud**: walk an example and an edge case through your code.

Write your approach, complexity and edge cases in the boxes beside the code: they're marked too.""",
    "design": """\
**How a system design interview is marked.** It runs in stages, in this order:

1. **Requirements**: what it must do, and the non-functional needs (scale, latency, consistency).
2. **Estimates**: back-of-the-envelope numbers (requests per second, storage) that drive the design.
3. **API and data model**: the main calls and what's stored.
4. **High-level design**: the components and how a request flows (a Mermaid diagram helps).
5. **Deep dive**: the hardest part, with trade-offs; expect follow-ups.

Numbers before claims about scale, and trade-offs over a single "right" answer.""",
    "knowledge": """\
**How role knowledge questions are marked.** Answer as you would aloud: the core idea first, in a
sentence or two, then how it works, then a trade-off or when it breaks. The interviewer follows
up on what your answer leaves open, so precise beats long.""",
}


def round_state(app: JobApplication, rnd: str) -> dict[str, Any]:
    return {"stage": 1, "marks": [], "streak": 0, **((app.state or {}).get("rounds", {}).get(rnd, {}))}


def round_stage(app: JobApplication, rnd: str) -> int:
    return max(1, min(3, int(round_state(app, rnd)["stage"])))


def record_mark(app: JobApplication, rnd: str, score: float) -> dict[str, Any]:
    """Keep a round's recent marks and raise its strictness stage after STAGE_UP right in a row."""
    from swe_tutor.engine.mastery import CORRECT_SCORE

    r = round_state(app, rnd)
    r["marks"] = (r["marks"] + [round(score, 3)])[-RECENT_MARKS:]
    r["streak"] = r["streak"] + 1 if score >= CORRECT_SCORE else 0
    raised = False
    if r["streak"] >= STAGE_UP and r["stage"] < 3:
        r["stage"], r["streak"], raised = r["stage"] + 1, 0, True
    app.state = {**(app.state or {}), "rounds": {**(app.state or {}).get("rounds", {}), rnd: r}}
    return {"stage": r["stage"], "raised": raised}


def round_types(app: JobApplication) -> list[str]:
    types = list(dict.fromkeys(r["type"] for r in (app.profile or {}).get("rounds", [])))
    return types or ["knowledge"]


def round_info(app: JobApplication, rnd: str) -> dict[str, Any]:
    r = next((r for r in (app.profile or {}).get("rounds", []) if r["type"] == rnd), None)
    fmt = (r or {}).get("format", {})
    return {"minutes": (r or {}).get("minutes", DEFAULT_MINUTES[rnd]), "can_run_code": bool(fmt.get("can_run_code", True)),
            "ai_allowed": bool(fmt.get("ai_allowed", False)), "editor": fmt.get("editor", ""), "ml": bool((r or {}).get("ml"))}


def start_drill(db: Session, app: JobApplication) -> "StudySession":
    """A new drill for the application; an open drill (for any application) ends first."""
    from swe_tutor.db.models import StudySession
    from swe_tutor.engine import session as study
    from swe_tutor.engine.graph import load_graph

    if app.status != "active" or app.reviewed_at is None:
        raise ValueError("Check this application's profile first (Looks right), then start a drill.")
    for open_one in db.scalars(select(StudySession).where(StudySession.ended_at.is_(None),
                                                          StudySession.kind == "interview")):
        study.end(db, open_one)
    s = StudySession(kind="interview", state={"queue": [], "current": None, "history": [], "requeued": [],
                                              "practice_counts": {},
                                              "interview": {"application_id": app.id, "since_resolve": 9,
                                                            "since_cv": 0, "last_round": None}})
    db.add(s)
    db.flush()
    refill(db, load_graph(db), s)
    return s


def _app_of(db: Session, step: dict[str, Any]) -> JobApplication | None:
    """The application a drill step belongs to; None for a codebase's exchange (engine/codebase.py)."""
    return db.get(JobApplication, step["application_id"]) if step.get("application_id") else None


def application_of(db: Session, s: "StudySession") -> JobApplication | None:
    app_id = (s.state.get("interview") or {}).get("application_id")
    return db.get(JobApplication, app_id) if app_id else None


def _answered_ids(db: Session, app_id: int) -> set[int]:
    from swe_tutor.db.models import Attempt, Item

    return set(db.scalars(select(Attempt.item_id).join(Item).where(Item.application_id == app_id)))


def _weakness(db: Session, topic_id: str, level: int) -> float:
    from swe_tutor.engine import mastery

    row = db.get(mastery.Mastery, (topic_id, level))
    return mastery.mean(row) if row else 0.5


def _step(app: JobApplication, item: "Item", **extra: Any) -> dict[str, Any]:
    meta = item.data.get("interview") or {}
    return {"type": "interview", "application_id": app.id, "round": meta.get("round", "knowledge"),
            "topic_id": item.topic_id, "level": item.level, "provenance": meta.get("provenance", "style"),
            "item_id": item.id, **({"set": meta["set"], "stage": meta.get("stage")} if meta.get("set") else {}), **extra}


def pick_next(db: Session, graph: Graph, s: "StudySession", app: JobApplication, exclude: set[int]) -> list[dict[str, Any]]:
    """The next steps for a drill: a due re-solve, else the weakest round's best unseen question
    (a design set's stages together), else a slot for a question to be written."""
    from swe_tutor.db.models import InterviewCard, Item

    meta = s.state.get("interview") or {}
    now = datetime.now(UTC)
    if meta.get("since_resolve", 9) >= 1:
        due = db.scalars(select(InterviewCard).where(InterviewCard.application_id == app.id, InterviewCard.due <= now,
                                                     InterviewCard.item_id.not_in(exclude or {-1}))
                         .order_by(InterviewCard.due)).first()
        if due is not None and (item := db.get(Item, due.item_id)) is not None and not item.retired:
            return _with_set(db, app, item, exclude, resolve=True)

    waiting = list((app.state or {}).get("debrief_queue", []))
    if waiting:
        q = waiting.pop(0)
        app.state = {**(app.state or {}), "debrief_queue": waiting}
        rnd = q["round"] if q.get("round") in ROUNDS else "knowledge"
        return [slot_step(db, graph, app, rnd, provenance="debrief", debrief=q["text"])]

    # About every CV_EVERY-th question is about your own work: a past-work question first.
    own_work_due = meta.get("since_cv", 0) >= CV_EVERY - 1
    if own_work_due and (mixed := experience_steps(db, app, exclude)):
        return mixed

    rounds = round_types(app)
    last = meta.get("last_round")

    def weakness(rnd: str) -> float:
        marks = round_state(app, rnd)["marks"]
        return (sum(marks[-4:]) / len(marks[-4:]) if marks else 0.5) + (0.3 if rnd == last and len(rounds) > 1 else 0)

    answered = _answered_ids(db, app.id)
    bank = [i for i in db.scalars(select(Item).where(Item.application_id == app.id, Item.retired.is_(False)))
            if i.id not in answered and i.id not in exclude]
    has_cv = bool(cv_text(db).strip())
    cv_due = has_cv and own_work_due
    for rnd in sorted(rounds, key=weakness):
        options = [i for i in bank if (i.data.get("interview") or {}).get("round") == rnd
                   and ((i.data.get("interview") or {}).get("stage") in (None, 0))]

        def rank(i: "Item", stage: int = round_stage(app, rnd)) -> tuple:
            prov = (i.data.get("interview") or {}).get("provenance", "style")
            order = PROVENANCE_ORDER.get(prov, 4)
            if prov == "cv" and not cv_due:
                order = 5
            return (order, _weakness(db, i.topic_id, i.level), abs(i.difficulty - stage), i.id)

        if options:
            return _with_set(db, app, min(options, key=rank), exclude)
    # Nothing unseen: a slot for the weakest round, on its weakest focus topic, to be written.
    rnd = min(rounds, key=weakness)
    return [slot_step(db, graph, app, rnd, provenance="cv" if cv_due or is_experience(app) else "style")]


def experience_steps(db: Session, app: JobApplication, exclude: set[int]) -> list[dict[str, Any]]:
    """A question about your past work for an application's drill: a due re-solve of one, else the
    best unseen one (knowledge questions, and design sets when the application has a design round).
    Each step belongs to its past-work entry, so it's marked against that profile and comes back in
    its re-solves. Empty when there's none, or when the drill is itself a past-work one."""
    from sqlalchemy import or_

    from swe_tutor.db.models import Attempt, InterviewCard, Item, Repo

    if is_experience(app):
        return []
    sources = {a.id: a for a in active(db) if a.id != app.id and is_experience(a)}
    if not sources:
        return []
    rounds = {"knowledge"} | ({"design"} & set(round_types(app)))
    # A codebase of your own linked to past work brings its Defend the design exchanges too.
    linked = {r.id: sources[r.application_id] for r in db.scalars(select(Repo).where(
        Repo.application_id.in_(list(sources)), Repo.status == "active"))}

    def owner(item: "Item") -> JobApplication:
        return sources[item.application_id] if item.application_id in sources else linked[item.repo_id]

    def fits(item: "Item") -> bool:
        meta = item.data.get("interview") or {}
        if item.repo_id is not None and (item.data.get("mode") != "defend" or not meta.get("follow_ups")):
            return False
        return not item.retired and meta.get("round", "knowledge") in rounds and meta.get("stage") in (None, 0)

    mine = or_(Item.application_id.in_(list(sources)), Item.repo_id.in_(list(linked) or [-1]))
    due = db.scalars(select(InterviewCard).where(InterviewCard.application_id.in_(list(sources)),
                                                 InterviewCard.due <= datetime.now(UTC),
                                                 InterviewCard.item_id.not_in(exclude or {-1}))
                     .order_by(InterviewCard.due)).all()
    for card in due:
        item = db.get(Item, card.item_id)
        if item is not None and fits(item):
            return _with_set(db, sources[card.application_id], item, exclude, resolve=True, provenance="cv")
    answered = set(db.scalars(select(Attempt.item_id).join(Item).where(mine)))
    bank = [i for i in db.scalars(select(Item).where(mine, Item.retired.is_(False)))
            if i.id not in answered and i.id not in exclude and fits(i)]
    if not bank:
        return []

    def rank(i: "Item") -> tuple:
        rnd = (i.data.get("interview") or {}).get("round", "knowledge")
        return (_weakness(db, i.topic_id, i.level), abs(i.difficulty - round_stage(owner(i), rnd)), i.id)

    item = min(bank, key=rank)
    return _with_set(db, owner(item), item, exclude, provenance="cv")


def _with_set(db: Session, app: JobApplication, item: "Item", exclude: set[int], **extra: Any) -> list[dict[str, Any]]:
    """The item's step, or a design set's stages in order (each a step with its question preset)."""
    from swe_tutor.db.models import Item

    set_id = (item.data.get("interview") or {}).get("set")
    if not set_id:
        return [_step(app, item, **extra)]
    stages = [i for i in db.scalars(select(Item).where(Item.application_id == app.id, Item.retired.is_(False)))
              if (i.data.get("interview") or {}).get("set") == set_id]
    stages.sort(key=lambda i: (i.data.get("interview") or {}).get("stage") or 0)
    return [_step(app, i, **extra) for i in stages if i.id not in exclude]


def slot_step(db: Session, graph: Graph, app: JobApplication, rnd: str, provenance: str = "style",
              topic_id: str | None = None, similar_to: str = "", debrief: str = "") -> dict[str, Any]:
    """A step whose question is still to be written (engine/prepare.py writes it ahead)."""
    focus = [f["topic_id"] for f in (app.profile or {}).get("focus", []) if f["round"] == rnd and f["topic_id"] in graph.topics]
    focus = focus or [f["topic_id"] for f in (app.profile or {}).get("focus", []) if f["topic_id"] in graph.topics]
    if topic_id is None:
        pool = focus or [DEFAULT_TOPIC[rnd]]
        topic_id = min(pool, key=lambda t: _weakness(db, t, evidence_level(graph, t, ROUND_LEVEL[rnd])))
    level = evidence_level(graph, topic_id, ROUND_LEVEL[rnd] if rnd != "design" else 4)
    return {"type": "interview", "application_id": app.id, "round": rnd, "topic_id": topic_id, "level": level,
            "provenance": provenance, **({"similar_to": similar_to} if similar_to else {}),
            **({"debrief": debrief} if debrief else {})}


def pending(s: "StudySession") -> list[dict[str, Any]]:
    return [st for st in s.state.get("queue", []) if st["type"] == "interview"]


def refill(db: Session, graph: Graph, s: "StudySession") -> None:
    """Keep QUEUE_AHEAD interview steps queued, so a drill never runs dry."""
    from swe_tutor.engine import session as study

    app = application_of(db, s)
    if app is None or s.ended_at is not None:
        return
    state = study._state(s)
    for _ in range(4):
        if len([st for st in state["queue"] if st["type"] == "interview"]) >= QUEUE_AHEAD:
            break
        s.state = state  # session_item_ids reads the state as it stands
        exclude = study.session_item_ids(s)
        steps = pick_next(db, graph, s, app, exclude)
        if not steps:
            break
        state["queue"] = state["queue"] + steps
        # Counted as queued, so the next pick alternates rounds and spaces re-solves.
        meta = state.setdefault("interview", {})
        meta["last_round"] = steps[0]["round"]
        meta["since_resolve"] = 0 if steps[0].get("resolve") else meta.get("since_resolve", 9) + 1
        meta["since_cv"] = 0 if steps[0].get("provenance") == "cv" else meta.get("since_cv", 0) + 1
    study._save(s, state)
    db.flush()


def slot_key(step: dict[str, Any]) -> tuple:
    return ("interview", step["application_id"], step["round"], step["topic_id"], step["level"],
            step.get("provenance", "style"), bool(step.get("similar_to")), step.get("debrief", "")[:80])


def unseen_for_slot(db: Session, step: dict[str, Any], exclude: set[int]) -> list["Item"]:
    """Bank questions that fit a slot: this application, round, topic and level, not answered."""
    from swe_tutor.db.models import Item

    answered = _answered_ids(db, step["application_id"])
    rows = db.scalars(select(Item).where(Item.application_id == step["application_id"], Item.topic_id == step["topic_id"],
                                         Item.level == step["level"], Item.retired.is_(False)))
    out = [i for i in rows if i.id not in answered and i.id not in exclude
           and (i.data.get("interview") or {}).get("round") == step["round"]
           and (i.data.get("interview") or {}).get("stage") in (None, 0)
           and (i.data.get("interview") or {}).get("debrief_text", "") == step.get("debrief", "")]
    if step["round"] == "design":
        # A written set opens on the design-process topic: it's found by the slot it was written for.
        sets = db.scalars(select(Item).where(Item.application_id == step["application_id"], Item.retired.is_(False),
                                             Item.data[("interview", "slot_topic")].as_string() == step["topic_id"]))
        out += [i for i in sets if i.id not in answered and i.id not in exclude
                and (i.data.get("interview") or {}).get("stage") == 0 and i not in out]
    return sorted(out, key=lambda i: i.id)


def write_for_slot(db: Session, graph: Graph, step: dict[str, Any]) -> list["Item"]:
    """Write questions for a slot (the API's interview writer)."""
    from swe_tutor.llm import interview as writer

    app = _app_of(db, step)
    if app is None:
        return []
    slot = {**step}
    if step["round"] == "design":
        stages = ML_STAGE_TOPICS if round_info(app, "design")["ml"] else STAGE_TOPICS
        slot["stage_topics"] = {i: t for i, t in stages.items() if t in graph.topics}
    return writer.write_questions(db, graph, app, slot)


def resolve(db: Session, graph: Graph, s: "StudySession", step: dict[str, Any], exclude: set[int]) -> "Item | None":
    """The question for a slot step: an unseen bank one, else one written now. A design set's
    later stages are queued straight after it."""
    from swe_tutor.engine import session as study

    options = unseen_for_slot(db, step, exclude) or write_for_slot(db, graph, step)
    options = [i for i in options if i.id not in exclude and (i.data.get("interview") or {}).get("stage") in (None, 0)]
    if not options:
        return None
    item = options[0]
    app = _app_of(db, step)
    later = [st for st in _with_set(db, app, item, exclude | {item.id})] if app else []
    if later:
        state = study._state(s)
        state["queue"] = later + state["queue"]
        study._save(s, state)
    return item


def payload(db: Session, s: "StudySession", step: dict[str, Any], item: "Item") -> dict[str, Any]:
    """What an interview step adds to the question: the round, where the question comes from, the
    time budget and format, the primer the first time, the exchange so far and, for a design set,
    which stage it is."""
    from swe_tutor.db.settings_store import set_setting

    app = _app_of(db, step)
    meta = item.data.get("interview") or {}
    rnd = meta.get("round", step.get("round", "knowledge"))
    info = round_info(app, rnd) if app else {"minutes": DEFAULT_MINUTES[rnd], "can_run_code": True, "ai_allowed": False}
    seen = list(get_setting(db, "interview_primers_seen") or [])
    primer = None
    if rnd not in seen:
        primer = PRIMERS.get(rnd)
        set_setting(db, "interview_primers_seen", seen + [rnd])
    exchange = [t for t in step.get("exchange", []) if t["by"] == "interviewer"]
    stage = meta.get("stage") if meta.get("set") else None
    repo_name = None
    if step.get("repo") and app is None:  # an exchange in a codebase's session
        from swe_tutor.engine import codebase

        found = codebase.by_slug(db, step["repo"])
        repo_name = found.name if found else step["repo"]
    return {
        "round": rnd, "round_name": ROUND_NAMES.get(rnd, rnd), "company": app.company if app else repo_name or "",
        "provenance": "codebase" if repo_name else "cv" if app and is_experience(app) else meta.get("provenance", "style"),
        "codebase": repo_name,
        "source": meta.get("source") or {}, "experience": app.company if app and is_experience(app) else None,
        "minutes": meta.get("minutes") or info["minutes"], "round_minutes": info["minutes"],
        "can_run_code": info["can_run_code"], "ai_allowed": info["ai_allowed"],
        "has_examples": bool(meta.get("example_tests")), "primer": primer,
        "follow_ups": [{"n": t["n"], "text": t["text"]} for t in exchange],
        "max_follow_ups": min(MAX_FOLLOW_UPS, len(meta.get("follow_ups") or [])),
        "stage": stage, "stage_name": STAGE_NAMES[stage] if stage is not None and 0 <= stage < 5 else None,
        "linkout": meta.get("linkout"), "strictness": round_stage(app, rnd) if app else 1,
        "resolve": bool(step.get("resolve")),
    }


# ---------------------------------------------------------------- answering


def submit(db: Session, s: "StudySession", step: dict[str, Any], response: dict[str, Any], confidence: int | None,
           duration_ms: int | None, dont_know: bool, hints_used: int) -> dict[str, Any]:
    """An answer in a drill: either the interviewer's next follow-up, or (at the end of the
    exchange) the mark for all of it, with what it did to mastery."""
    from swe_tutor.db.models import Attempt, Item
    from swe_tutor.engine import session as study
    from swe_tutor.engine.graph import load_graph
    from swe_tutor.llm import interview as marker

    item = db.get(Item, step["item_id"])
    app = _app_of(db, step)
    if step.get("answered") and (done := db.get(Attempt, step.get("attempt_id"))) is not None:
        # Already marked (a reload, a double click): the same mark again, never a second attempt.
        return {"attempt_id": done.id, "item_id": item.id, "score": done.score, "feedback": done.feedback,
                "high_confidence_error": False, "tutor_help": 0, "your_note": None, "note_prompts": [],
                "mastery": None, "newly_mastered": False, "knocked_out": []}
    exchange = list(step.get("exchange", [])) + [{"by": "learner", "response": response, "ms": duration_ms}]
    asked = sum(1 for t in exchange if t["by"] == "interviewer")
    rnd = (item.data.get("interview") or {}).get("round", step.get("round", "knowledge"))
    if not dont_know and item.kind not in marker.QUICK_KINDS and asked < MAX_FOLLOW_UPS:
        db.commit()  # never hold a write lock during a Claude call
        n = marker.pick_followup(item, exchange)
        if n is not None:
            fu = marker.follow_ups(item)[n]
            exchange.append({"by": "interviewer", "n": n, "text": fu["question"]})
            state = study._state(s)
            state["current"] = {**step, "exchange": exchange}
            study._save(s, state)
            db.flush()
            return {"followup": {"n": n, "number": asked + 1, "max": min(MAX_FOLLOW_UPS, len(marker.follow_ups(item))),
                                 "question": fu["question"]},
                    "attempt_id": None, "item_id": item.id, "score": None, "feedback": {}, "mastery": None,
                    "newly_mastered": False, "knocked_out": [], "high_confidence_error": False, "tutor_help": 0}
    # The whole exchange is marked once.
    asked_tutor = study.tutor_questions(db, item.id, step.get("served_at"))
    hints_used = min(study.MAX_HINTS, max(hints_used, asked_tutor))
    elapsed = sum(t.get("ms") or 0 for t in exchange if t["by"] == "learner") or duration_ms
    stage = round_stage(app, rnd) if app else 1
    seen = set(get_setting(db, "interview_primers_seen") or [])
    info = round_info(app, rnd) if app else {"minutes": DEFAULT_MINUTES[rnd]}
    pair = pair_chat(db, item.id, step.get("served_at"))
    db.commit()
    outcome = marker.grade_interview(item, exchange, stage, technique=rnd in seen,
                                     budget_minutes=(item.data.get("interview") or {}).get("minutes") or info["minutes"],
                                     elapsed_ms=elapsed, dont_know=dont_know, pair=pair)
    attempt = Attempt(item_id=item.id, session_id=s.id, context="interview", response={"exchange": exchange},
                      dont_know=dont_know, confidence=confidence, duration_ms=elapsed, score=outcome.score,
                      feedback=outcome.feedback, hints_used=hints_used, assisted=bool(step.get("assisted")),
                      graded_by=outcome.graded_by)
    db.add(attempt)
    db.flush()
    graph = load_graph(db)
    effects = apply(db, s, graph, step, item, attempt)
    state = study._state(s)
    state.setdefault("history", []).append({**step, "exchange": exchange, "attempt_id": attempt.id,
                                            "score": outcome.score})
    state["current"] = {**step, "exchange": exchange, "answered": True, "attempt_id": attempt.id}
    study._save(s, state)
    db.flush()
    return {"attempt_id": attempt.id, "item_id": item.id, "score": outcome.score, "feedback": attempt.feedback,
            "high_confidence_error": (confidence or 0) >= 3 and outcome.score < 0.5, "tutor_help": asked_tutor,
            "your_note": None, "note_prompts": [], **effects}


def evidence(graph: Graph, item: "Item", attempt: "Attempt") -> list[dict[str, Any]]:
    """What an interview answer counts for on each topic it touches: the primary topic (the
    question's) at full weight, the others at half weight, never unlearning there. Scored on the
    core and solid points only (tiers 1-2), so stricter marking never changes it."""
    from swe_tutor.llm import interview as marker

    fb = attempt.feedback or {}
    if attempt.dont_know or not fb.get("points"):
        return [{"topic_id": item.topic_id, "level": item.level, "score": float(attempt.score), "primary": True}]
    by_topic: dict[str, list[dict[str, Any]]] = {}
    for p in fb.get("evidence_points", []):
        by_topic.setdefault(p.get("topic_id") or item.topic_id, []).append(p)
    out = []
    for topic_id, points in by_topic.items():
        if topic_id not in graph.topics:
            continue
        score = marker.points_score(points, fb.get("misconceptions") if topic_id == item.topic_id else None)
        if topic_id == item.topic_id and fb.get("passed") is not None and fb.get("total") and fb["passed"] < fb["total"]:
            score = min(score, marker.TESTS_FAIL_CAP)
        level = item.level if topic_id == item.topic_id else evidence_level(graph, topic_id, item.level)
        out.append({"topic_id": topic_id, "level": level, "score": round(score, 3), "primary": topic_id == item.topic_id})
    if not any(e["primary"] for e in out):
        out.insert(0, {"topic_id": item.topic_id, "level": item.level, "score": float(attempt.score), "primary": True})
    return out


def apply(db: Session, s: "StudySession", graph: Graph, step: dict[str, Any], item: "Item", attempt: "Attempt") -> dict[str, Any]:
    """Mastery, the problem's own review schedule, the round's strictness, and (after a miss)
    teaching: the lesson for the weakest topic behind it, then a fresh similar question."""
    from swe_tutor.engine import mastery, scheduler

    effects: dict[str, Any] = {"mastery": None, "newly_mastered": False, "knocked_out": []}
    evs = evidence(graph, item, attempt)
    attempt.feedback = {**(attempt.feedback or {}), "evidence": evs}
    learned = []
    # Code written with the AI pair (AI-allowed rounds) says less about what you can do by hand.
    paired = bool((attempt.feedback or {}).get("pair_used"))
    for e in evs:
        ev = mastery.attempt_evidence(e["score"], confidence=attempt.confidence, hints_used=attempt.hints_used,
                                      assisted=attempt.assisted, dont_know=attempt.dont_know, context="practice")
        if (not e["primary"] and not step.get("repo")) or paired:
            # (A codebase's own exchange counts on the concepts it shows at full weight, as its other
            # questions do: engine/codebase.py concept_evidence.)
            ev = mastery.Evidence(ev.score, ev.weight * 0.5, can_unlearn=False)
        before = mastery.is_mastered(db.get(mastery.Mastery, (e["topic_id"], e["level"])))
        row = mastery.record_direct(db, e["topic_id"], e["level"], ev)
        for edge in graph.prereqs.get(e["topic_id"], []):
            mastery.credit_prerequisite(db, edge.prereq_id, edge.required_level, ev, edge.weight)
        after = mastery.is_mastered(row)
        if after != before:
            mastery.record_event(db, e["topic_id"], e["level"], "learned" if after else "lost")
        if after:
            for lvl in range(1, e["level"] + 1):
                if mastery.is_mastered(db.get(mastery.Mastery, (e["topic_id"], lvl))):
                    scheduler.ensure_unit(db, e["topic_id"], lvl)
        if e["score"] >= mastery.CORRECT_SCORE:
            effects["knocked_out"] += scheduler.knock_out_prerequisites(db, graph, e["topic_id"], level=e["level"])
        if e["primary"]:
            effects["mastery"] = {"level": e["level"], "p": round(mastery.mean(row), 3), "mastered": after}
            effects["newly_mastered"] = after and not before
        if after and not before:
            learned.append({"topic_id": e["topic_id"], "level": e["level"], "name": graph.topics[e["topic_id"]].name})
    effects["learned"] = learned

    app = _app_of(db, step)
    rnd = (item.data.get("interview") or {}).get("round", "knowledge")
    if app is not None:
        effects["interview"] = {**record_mark(app, rnd, attempt.score), "round": rnd,
                                "next_resolve": review_card(db, app, item, attempt)}
    if attempt.score < mastery.FORGOTTEN_BELOW and app is not None:
        weakest = min(evs, key=lambda e: e["score"])
        effects["teaching"] = _queue_teaching(db, s, graph, app, item, weakest)
    db.flush()
    return effects


def review_card(db: Session, app: JobApplication, item: "Item", attempt: "Attempt") -> str | None:
    """The problem's own FSRS schedule (a design set's lives on its first stage), so it comes back
    to be re-solved from scratch. Returns when it's next due."""
    from fsrs import Card

    from swe_tutor.db.models import InterviewCard
    from swe_tutor.engine import scheduler

    meta = item.data.get("interview") or {}
    if meta.get("set") and meta.get("stage") not in (None, 0):
        return None
    card_row = db.get(InterviewCard, item.id) or InterviewCard(item_id=item.id, application_id=app.id)
    rating = scheduler.rating_for(attempt.score, confidence=attempt.confidence, hints_used=attempt.hints_used,
                                  assisted=attempt.assisted, slow=False)
    card = Card.from_dict(card_row.card) if card_row.card else Card()
    card, _ = scheduler._scheduler.review_card(card, rating, datetime.now(UTC))
    card_row.card, card_row.due = card.to_dict(), card.due
    card_row.reps = (card_row.reps or 0) + 1
    card_row.lapses = (card_row.lapses or 0) + (1 if attempt.score < 0.6 else 0)
    card_row.last_score, card_row.last_attempt_id = attempt.score, attempt.id
    db.add(card_row)
    return card.due.isoformat() if card.due else None


def _queue_teaching(db: Session, s: "StudySession", graph: Graph, app: JobApplication, item: "Item",
                    weakest: dict[str, Any]) -> dict[str, Any]:
    """After a miss: that topic's lesson at the level missed, then a fresh question on the same idea."""
    from swe_tutor.engine import session as study

    topic_id, level = weakest["topic_id"], weakest["level"]
    rnd = (item.data.get("interview") or {}).get("round", "knowledge")
    lesson = {"type": "lesson", "topic_id": topic_id, "level": level, "style": "worked", "interview": app.id}
    similar = slot_step(db, graph, app, rnd, provenance="cv" if is_experience(app) else "style",
                        topic_id=item.topic_id, similar_to=item.prompt)
    similar["level"] = item.level
    state = study._state(s)
    state["queue"] = [lesson, similar] + state["queue"]
    study._save(s, state)
    return {"topic_id": topic_id, "level": level, "name": graph.topics[topic_id].name}


def answered_now(db: Session, item: "Item") -> bool:
    """For the tutor and the interviewer: whether you've answered this interview question in the
    drill that's showing it (a re-solve's earlier answers don't count, so its model answer stays
    hidden until you've solved it again)."""
    from swe_tutor.db.models import Attempt, StudySession

    for s in db.scalars(select(StudySession).where(StudySession.ended_at.is_(None), StudySession.kind == "interview")):
        cur = (s.state or {}).get("current") or {}
        if cur.get("item_id") == item.id:
            return bool(cur.get("answered"))
    return db.scalar(select(Attempt.id).where(Attempt.item_id == item.id).limit(1)) is not None


def today_cards(db: Session, apps: list[JobApplication]) -> list[dict[str, Any]]:
    """Today's drill suggestions: each active application with its re-solves due and any open
    drill. Two queries, however many applications."""
    from sqlalchemy import func

    from swe_tutor.db.models import InterviewCard, StudySession

    if not apps:
        return []
    ids = [a.id for a in apps]
    due = dict(db.execute(select(InterviewCard.application_id, func.count()).where(
        InterviewCard.application_id.in_(ids), InterviewCard.due <= datetime.now(UTC))
        .group_by(InterviewCard.application_id)).all())
    open_drill = db.scalars(select(StudySession).where(StudySession.ended_at.is_(None),
                                                       StudySession.kind == "interview")).first()
    open_app = (open_drill.state.get("interview") or {}).get("application_id") if open_drill else None
    return [{"id": a.id, "company": a.company, "role": a.role, "due": due.get(a.id, 0),
             "rounds": round_types(a), "weakest": weakest_round(a),
             "open_session_id": open_drill.id if open_drill and open_app == a.id else None} for a in apps]


def weakest_round(app: JobApplication) -> str:
    """The round a drill would start on: the one with the lowest recent marks (unpractised first)."""
    def mean(rnd: str) -> float:
        marks = round_state(app, rnd)["marks"][-4:]
        return sum(marks) / len(marks) if marks else 0.5
    return min(round_types(app), key=mean)


def pair_chat(db: Session, item_id: int, served_at: str | None) -> list[dict[str, str]]:
    """Your chat with the AI pair on this problem since it was served (AI-allowed coding rounds)."""
    from swe_tutor.db.models import ChatMessage

    q = select(ChatMessage).where(ChatMessage.thread == f"pair:{item_id}").order_by(ChatMessage.created_at)
    if served_at:
        q = q.where(ChatMessage.created_at >= datetime.fromisoformat(served_at))
    return [{"role": m.role, "content": m.content} for m in db.scalars(q)]


# ---------------------------------------------------------------- readiness, history, debriefs

# The shown score at a lower strictness stage leaves out the role's bar: it counts for less here.
STAGE_CREDIT = {1: 0.7, 2: 0.85, 3: 1.0}


def readiness(graph: Graph, app: JobApplication, edges: dict[str, int]) -> dict[str, dict[str, Any]]:
    """How ready you are for each round: half your recent marks (at the strictness they were
    marked at), half how far the round's focus topics are toward the depth it asks. Your own past
    only: a guide, not a prediction."""
    out = {}
    focus = (app.profile or {}).get("focus", [])
    for rnd in round_types(app):
        r = round_state(app, rnd)
        marks = r["marks"][-RECENT_MARKS:]
        drilled = round(sum(marks) / len(marks) * STAGE_CREDIT[round_stage(app, rnd)], 3) if marks else None
        topics = [f["topic_id"] for f in focus if f["round"] == rnd and f["topic_id"] in graph.topics] or \
            [f["topic_id"] for f in focus if f["topic_id"] in graph.topics]
        depth = None
        if topics:
            depth = round(sum(min(1.0, edges.get(t, 0) / evidence_level(graph, t, ROUND_LEVEL[rnd])) for t in topics)
                          / len(topics), 3)
        parts = [x for x in (drilled, depth) if x is not None]
        out[rnd] = {"score": round(sum(parts) / len(parts), 3) if parts else None, "drilled": drilled, "depth": depth,
                    "answers": len(marks), "stage": round_stage(app, rnd), "topics": len(topics)}
    return out


def history(db: Session, app: JobApplication, limit: int = 20) -> list[dict[str, Any]]:
    """Your recent interview answers for the application, newest first (one query)."""
    from swe_tutor.db.models import Attempt, Item

    rows = db.execute(select(Attempt, Item).join(Item, Attempt.item_id == Item.id)
                      .where(Item.application_id == app.id).order_by(Attempt.created_at.desc()).limit(limit)).all()
    return [{"attempt_id": a.id, "item_id": i.id, "round": (i.data.get("interview") or {}).get("round", "knowledge"),
             "prompt": " ".join(i.prompt.split())[:160], "score": a.score, "at": a.created_at.isoformat(),
             "provenance": (i.data.get("interview") or {}).get("provenance", "style")} for a, i in rows]


def due_resolves(db: Session, app: JobApplication) -> list[dict[str, Any]]:
    """Problems due to be re-solved from scratch (one query)."""
    from swe_tutor.db.models import InterviewCard, Item

    rows = db.execute(select(InterviewCard, Item).join(Item, InterviewCard.item_id == Item.id).where(
        InterviewCard.application_id == app.id, InterviewCard.due <= datetime.now(UTC), Item.retired.is_(False))
        .order_by(InterviewCard.due)).all()
    return [{"item_id": i.id, "prompt": " ".join(i.prompt.split())[:120], "due": c.due.isoformat() if c.due else None,
             "last_score": c.last_score} for c, i in rows]


def add_debrief(app: JobApplication, held_on: str, questions: list[dict[str, Any]]) -> dict[str, Any]:
    """After a real interview: the questions you were asked. They go in the profile's reported
    questions (as from your debrief) and come up first in your next drills."""
    qs = [{"round": _round_type(q.get("round")) or "knowledge", "text": " ".join(str(q.get("text", "")).split())[:1500]}
          for q in questions if isinstance(q, dict) and str(q.get("text", "")).strip()]
    if not qs:
        raise ValueError("A debrief needs at least one question you were asked.")
    held_on = str(held_on or "")[:20] or datetime.now(UTC).date().isoformat()
    entry = {"held_on": held_on, "questions": qs}
    app.debriefs = list(app.debriefs or []) + [entry]
    profile = dict(app.profile or {})
    profile["reported"] = list(profile.get("reported", [])) + [
        {"round": q["round"], "title": q["text"][:300], "leetcode_slug": "", "url": "", "source_title": "Your debrief",
         "source_url": "", "reported_on": held_on, "topic_ids": []} for q in qs]
    app.profile = profile
    app.state = {**(app.state or {}), "debrief_queue": list((app.state or {}).get("debrief_queue", [])) + qs}
    return entry
