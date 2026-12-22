"""Interview prep's Claude calls: writing questions once an application's bank runs out, picking
the interviewer's next follow-up, and marking a whole exchange (engine/interview.py runs drills).

Marking is point by point, like the rest of the app (grade.rubric_score is the one scorer). Each
point has a tier (1 core, 2 solid, 3 the role's bar): the score you see counts the tiers up to
the round's current stage, so marking gets stricter as you improve, while mastery evidence always
counts tiers 1-2 (engine/interview.py), so stricter marking never moves what counts as learned.
"""

import logging
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Item, JobApplication
from swe_tutor.engine.graph import Graph
from swe_tutor.engine.mastery import CORRECT_SCORE
from swe_tutor.llm import generate, grade, prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import (
    AiRoundGrade,
    AnswerGrade,
    FollowUpChoice,
    InterviewBatch,
    OwnQuestion,
    RubricGrade,
    RubricPoint,
)
from swe_tutor.runner.code_runner import run_project, run_tests

log = logging.getLogger(__name__)

QUICK_KINDS = {"mcq", "two_tier"}
# A plan-only coding answer (the ladder's first coding rung) is marked on these, with these as the
# least it's marked on.
PLAN_DIMENSIONS = ("approach", "complexity")
PLAN_POINTS = (
    {"point": "Says a brute force and its cost before the better idea", "dimension": "approach", "tier": 1},
    {"point": "Names the better idea (the pattern) and why it works on this problem", "dimension": "approach",
     "tier": 1},
    {"point": "States the time and space complexity of the better idea", "dimension": "complexity", "tier": 1},
)
DIFFICULTY_WORDS = {1: "easy (one idea, a short function, an interview warm-up)",
                    2: "medium (a standard pattern to spot and apply, as most interview problems are)",
                    3: "hard (two ideas combined, or a subtle edge case, as the hardest interview rounds ask)"}
CODE_KINDS = {"code", "modify", "fix"}
# Code that fails any hidden test isn't right, however well it's explained.
TESTS_FAIL_CAP = 0.7
MAX_AVOID = 30
ROUND_WRITE_KINDS = {"knowledge": ["short", "mcq", "scenario", "two_tier"], "coding": ["code"], "design": ["short", "design"]}


# ---------------------------------------------------------------- writing


def _profile_context(app: JobApplication, rnd: str, exclusions: list[dict[str, Any]]) -> str:
    p = app.profile or {}
    rounds = [r for r in p.get("rounds", []) if r["type"] == rnd]
    if p.get("own"):
        # "My questions": the learner's own collection, not one company's interviews.
        lines = ["The learner's own collection of interview questions, not one company's: write in the general "
                 "style of today's software engineering interviews, at the depth of the questions they've added."]
        leave_out = [e["label"] + (f" (unless {e['unless']})" if e.get("unless") else "") for e in exclusions]
        if leave_out:
            lines.append("Never ask about: " + "; ".join(leave_out))
        return "\n".join(lines)
    lines = [f"Company: {app.company}", f"Role: {app.role}", f"Level: {p.get('level') or 'not stated'}",
             f"Their process: {p.get('summary') or 'not known'}"]
    for r in rounds:
        fmt = r.get("format", {})
        lines.append(f"This round: about {r['minutes']} minutes; code {'can' if fmt.get('can_run_code') else 'cannot'} "
                     f"be run; AI assistant {'allowed' if fmt.get('ai_allowed') else 'not allowed'}"
                     + ("; ML/AI system design" if r.get("ml") else "") + (f". {r['notes']}" if r.get("notes") else ""))
    if p.get("bar", {}).get(rnd):
        lines.append(f"The bar: {p['bar'][rnd]}")
    reported = [q["title"] for q in p.get("reported", []) if q["round"] == rnd]
    if reported:
        lines.append("Reported questions (titles only; never copy a statement): " + "; ".join(reported[:12]))
    overridden = set(p.get("exclusion_overrides", []))
    leave_out = [e["label"] + (f" (unless {e['unless']})" if e.get("unless") else "")
                 for e in exclusions if e["label"] not in overridden]
    if leave_out:
        lines.append("Never ask about: " + "; ".join(leave_out))
    if app.job_description.strip():
        lines.append(f"Job description (excerpt):\n{app.job_description.strip()[:3000]}")
    return "\n".join(lines)


def write_request(db: Session, graph: Graph, edges: dict[str, int], app: JobApplication, slot: dict[str, Any],
                  exclusions: list[dict[str, Any]], cv: str, n: int) -> str:
    from swe_tutor.engine import interview

    rnd, topic = slot["round"], graph.topics[slot["topic_id"]]
    existing = db.scalars(select(Item.prompt).where(Item.application_id == app.id, Item.topic_id == topic.id)
                          .order_by(Item.created_at.desc()).limit(MAX_AVOID)).all()
    avoid = "\n".join(f"- {' '.join(q.split())[:140]}" for q in existing) or "- (none yet)"
    kinds = slot.get("kinds") or ROUND_WRITE_KINDS[rnd]
    parts = [_profile_context(app, rnd, exclusions), "", generate._topic_context(graph, topic, slot["level"], edges)]
    if interview.is_experience(app):
        parts += ["", f"This isn't a job application: it's the learner's own past work at {app.company} (described "
                  "above). Ask the deep dives an interviewer runs on past work: how a product like this is built, why "
                  "it's built that way, how it fails or scales, and how that's measured. Nothing about hiring."]
    elif slot.get("provenance") == "cv" and cv.strip():
        parts += ["", "Ask about the learner's own work: a technical deep dive on a project in their CV (why they made "
                  f"a choice, how it would scale or fail). Their CV:\n{cv.strip()[:3000]}"]
    if slot.get("debrief"):
        parts += ["", "In a real interview at this company the learner was asked this (as they remember it). Write it "
                  f"as the interviewer would have asked it, complete and answerable, with its points:\n{slot['debrief'][:1500]}"]
        n = 1
    if slot.get("similar_to"):
        parts += ["", f"They just missed this question; write a fresh one on the same idea, not a reworded copy:\n"
                  f"{slot['similar_to'][:1500]}"]
    if rnd == "design" and slot.get("section") is not None:
        from swe_tutor.engine.ladder import SECTION_NAMES

        parts += ["", "Write ONE practice question for a single section of a system design interview: the "
                  f"{SECTION_NAMES[slot['section']].lower()} section only (kind short or design). Name the system in a "
                  "line or two and ask for just this section. Put what's already settled in the earlier sections "
                  "(the requirements, numbers or API to take as given) in `givens`, briefly. Its points mark only "
                  "this section; 1-2 follow-ups, also on this section. The diagram, if any, is Mermaid text."]
        n = 1
    elif rnd == "design":
        parts += ["", "Write ONE system design question as 5 stages, in order, each its own item (kind short or design): "
                  "0 requirements, 1 back-of-the-envelope estimates, 2 API and data model, 3 high-level design, 4 a deep "
                  "dive on the hardest part. Each stage's prompt restates the problem in a line, then asks for that stage. "
                  "Only the deep dive has follow-ups (2-3). The diagram, if any, is Mermaid text."]
        n = 5
    else:
        parts += ["", f"Write {n} {rnd} questions of these kinds (first is most typical): {', '.join(kinds)}."]
        if rnd == "coding":
            parts.append("Coding: a function to write, with hidden pytest `tests`, 1-2 visible `example_tests`, the "
                         "reference solution, and points for approach, complexity, code quality and edge cases.")
            if slot.get("difficulty") in DIFFICULTY_WORDS:
                parts.append(f"Every problem {DIFFICULTY_WORDS[slot['difficulty']]}: difficulty {slot['difficulty']}.")
            if any(r["type"] == "coding" and r.get("format", {}).get("ai_allowed") for r in (app.profile or {}).get("rounds", [])):
                parts.append("This company allows an AI assistant in coding interviews: add 1-2 points with dimension "
                             "ai_use (a clear spec to the AI, checking its code against edge cases, fixing what it got "
                             "wrong), and make the problem need judgement the AI won't supply on its own.")
    parts += ["", f"Questions already asked for this application (don't repeat them):\n{avoid}"]
    return "\n".join(parts)


def write_questions(db: Session, graph: Graph, app: JobApplication, slot: dict[str, Any], n: int = 2) -> list[Item]:
    """New interview questions for a slot (round, topic, level, provenance), checked like any
    written question (code run against its tests; multiple-choice keys answered blind), and stored
    for the application. A design slot gets one set of 5 stages."""
    from swe_tutor.engine import interview, mastery
    from swe_tutor.engine.interview_import import ImportReport, build_item

    edges = mastery.topic_edges(db)
    request = write_request(db, graph, edges, app, slot, interview.exclusions(db), interview.cv_text(db), n)
    db.commit()  # never hold a write lock during a Claude call
    batch = llm.structured("interview_write", prompts.INTERVIEW_WRITER, request, InterviewBatch, max_tokens=16000,
                           topic=slot["topic_id"])
    report = ImportReport()
    set_id = f"w{app.id}-{uuid.uuid4().hex[:8]}" if slot["round"] == "design" and slot.get("section") is None else None
    model = llm._config("interview_write")[0]
    rows = []
    for i, g in enumerate(batch.items):
        q = {**g.model_dump(exclude={"points", "follow_ups", "example_tests", "minutes", "givens"}),
             "round": slot["round"], "topic_id": slot["topic_id"] if not set_id else slot.get("stage_topics", {}).get(
                 i, slot["topic_id"]), "level": None if set_id else slot["level"],
             "set": set_id, "stage": i if set_id else None,
             "interview": {"provenance": slot.get("provenance") or "style", "minutes": g.minutes,
                           **({"slot_topic": slot["topic_id"]} if set_id else {}),
                           **({"debrief_text": slot["debrief"]} if slot.get("debrief") else {}),
                           **({"section": slot["section"], "givens": g.givens} if slot.get("section") is not None
                              else {}),
                           "points": [p.model_dump() for p in g.points],
                           "follow_ups": [f.model_dump() for f in g.follow_ups] if not set_id or i == 4 else [],
                           "example_tests": g.example_tests}}
        row = build_item(graph, app.id, q, "written", report, offline=False, model=model)
        if row is None:
            continue
        if set_id is None and row.kind not in (slot.get("kinds") or ROUND_WRITE_KINDS[slot["round"]]):
            continue
        db.add(row)
        rows.append(row)
    if set_id and len(rows) != 5:
        return []  # a design set is only useful whole
    db.flush()
    for e in report.errors:
        log.info("interview question dropped: %s", e)
    return rows


# ---------------------------------------------------------------- breaking a design question down

# How many small questions "Break it down" asks for.
BREAKDOWN_SIZE = (4, 6)


def breakdown_request(app: JobApplication, item: Item, exclusions: list[dict[str, Any]], avoid: list[str]) -> str:
    """A design question the learner is stuck on, to be asked as small questions on the section
    they're answering, built from its model answer and what it's marked on."""
    from swe_tutor.engine import interview
    from swe_tutor.engine.ladder import SECTION_NAMES

    meta = item.data.get("interview") or {}
    sec = interview.section_of(item)
    name = f"its {SECTION_NAMES[sec].lower()} section" if sec is not None else "the whole question"
    lo, hi = BREAKDOWN_SIZE
    points = "\n".join(f"- {p['point']}" for p in meta.get("points") or []) or "- (none listed)"
    asked = "\n".join(f"- {' '.join(q.split())[:160]}" for q in avoid) or "- (none yet)"
    givens = f"\nAlready settled in the earlier sections:\n{meta['givens']}\n" if meta.get("givens") else ""
    return "\n".join([
        _profile_context(app, "design", exclusions), "",
        f"The learner is answering this system design question and is stuck on {name}: they can't recall what "
        f"it needs. Break it down: write {lo}-{hi} small questions that walk them through it one aspect at a time, "
        "so that answering them in order rebuilds the model answer below.",
        "",
        "Each question:",
        "- asks for ONE thing the answer needs, and is much easier than the whole: one requirement, one number with "
        "its reason, one table, one component, one trade-off. For other sections: the parts the model answer is "
        "built from, in its order;",
        "- stands on its own: name the system in a clause, since it may come back in a later drill on its own;",
        "- is kind mcq or short (they produce it: a number and why), about half each; difficulty 1; 1-2 minutes; "
        "1-2 points; no follow-ups;",
        "- never contains its own answer, and never asks them to recite the whole section.",
        "",
        "A requirements section: one question on what to ask first and what it changes, one on the functional "
        "requirements, and the rest (at least half) on non-functional ones, each asking for a concrete number or "
        "target that suits THIS system and why: latency (in ms, and for which action), availability (in nines, and "
        "what's allowed to be down), scale (per day and at peak), durability (what data must never be lost), "
        "consistency (where stale is fine and where it isn't), security or compliance, cost.",
        "",
        "Multiple choice: every wrong option is something a candidate might plausibly say (reasonable-sounding but "
        "worse: too strict, too loose, the wrong priority), never a joke; options of similar length, the right one "
        "never the longest. For a number, the options are numbers of different sizes with a few words each.",
        "",
        f"The question:\n{item.prompt}\n{givens}",
        f"Its model answer:\n{item.data.get('reference_answer') or '(none)'}",
        "",
        f"What it's marked on:\n{points}",
        "",
        f"Small questions already asked about it (don't repeat them):\n{asked}",
    ])


def write_breakdown(db: Session, graph: Graph, app: JobApplication, item: Item, avoid: list[str]) -> list[Item]:
    """Small role-knowledge questions on a design question's section, stored for its application
    with `interview.breakdown_of` (engine/interview.py break_down asks them)."""
    from swe_tutor.engine import interview
    from swe_tutor.engine.interview_import import ImportReport, build_item

    request = breakdown_request(app, item, interview.exclusions(db), avoid)
    db.commit()  # never hold a write lock during a Claude call
    batch = llm.structured("interview_breakdown", prompts.INTERVIEW_WRITER, request, InterviewBatch, max_tokens=8000)
    report = ImportReport()
    model = llm._config("interview_breakdown")[0]
    meta, sec = item.data.get("interview") or {}, interview.section_of(item)
    rows = []
    for g in batch.items[: BREAKDOWN_SIZE[1]]:
        q = {**g.model_dump(exclude={"points", "follow_ups", "example_tests", "minutes", "givens"}),
             "round": "knowledge", "topic_id": item.topic_id,
             "interview": {"provenance": meta.get("provenance") or "style", "minutes": max(1, min(g.minutes, 3)),
                           "points": [p.model_dump() for p in g.points]}}
        row = build_item(graph, app.id, q, "breakdown", report, offline=False, model=model)
        if row is None or row.kind not in ("mcq", "short"):
            continue
        row.data = {**row.data, "interview": {**row.data["interview"], "breakdown_of": item.id,
                                              **({"breakdown_section": sec} if sec is not None else {})}}
        db.add(row)
        rows.append(row)
    db.flush()
    for e in report.errors:
        log.info("breakdown question dropped: %s", e)
    return rows


# ---------------------------------------------------------------- your own questions

# Tidied wording sharing less than this of the original's words has been rewritten, not tidied:
# the original is used instead (generate.similarity, word overlap).
OWN_SIMILAR = 0.4


class OwnNotPrepared(LLMError):
    """A pasted question that couldn't be prepared: shown on it, with Retry."""


class OwnDeclined(OwnNotPrepared):
    """A pasted question interview prep doesn't cover (a behavioural one)."""


def own_request(graph: Graph, original: str, rnd: str, context: str, exclusions: list[dict[str, Any]]) -> str:
    """What the writer is given for a question you pasted in: it, its round, your context, the outline."""
    from swe_tutor.curriculum.loader import is_drill_track

    outline = [f"{track.name}: " + ", ".join(f"{t} ({graph.topics[t].name})" for t in graph.track_topics(track.id))
               for track in sorted(graph.tracks.values(), key=lambda t: t.order_index) if not is_drill_track(track.id)]
    parts = [f"The learner's question, exactly as they wrote it:\n{original}"]
    if context.strip():
        parts.append(f"What they said about it: {context.strip()}")
    if rnd == "coding":
        parts.append("It's a coding question. Write one item of kind code: its prompt is the tidied question, then the "
                     "function to write (name, inputs, output) in its terms. Hidden pytest `tests`, 1-2 visible "
                     "`example_tests`, the reference solution, and points for approach, complexity, code quality and "
                     "edge cases. Difficulty as the question really is (1 easy, 2 medium, 3 hard).")
    elif rnd == "design":
        parts.append("It's a system design question. Write it as 5 stages, in order, each its own item (kind short or "
                     "design): 0 requirements, 1 back-of-the-envelope estimates, 2 API and data model, 3 high-level "
                     "design, 4 a deep dive on the hardest part. Each stage's prompt states the tidied question in a "
                     "line, then asks for that stage. Only the deep dive has follow-ups (2-3). The diagram, if any, is "
                     "Mermaid text.")
    else:
        parts.append("It's a role-knowledge question. Write one item (kind short or scenario) whose prompt is the "
                     "tidied question, with its points and 2-3 follow-ups.")
    leave_out = "; ".join(e["label"] for e in exclusions)
    if leave_out:
        parts.append(f"Not asked in today's interviews (keep follow-ups off these): {leave_out}")
    parts.append("Curriculum outline (track: topic ids with names):\n" + "\n".join(outline))
    return "\n\n".join(parts)


def write_own(db: Session, graph: Graph, app: JobApplication, entry: dict[str, Any]) -> list[Item]:
    """Prepare a question you pasted in ("Prepare now"): tidied only, checked like any written
    question (code run against its tests), stored in "My questions". A design question becomes a
    five-section one, so the ladder can ask it a section at a time. Raises OwnNotPrepared."""
    from swe_tutor.curriculum.loader import is_drill_topic
    from swe_tutor.engine import interview
    from swe_tutor.engine.interview_import import ImportReport, build_item

    original, rnd = str(entry["original"]), entry["round"]
    request = own_request(graph, original, rnd, str(entry.get("context") or ""), interview.exclusions(db))
    db.commit()  # never hold a write lock during a Claude call
    # (the reply says which topic it's about: until then, its round's)
    out = llm.structured("interview_own", prompts.OWN_QUESTION_WRITER, request, OwnQuestion, max_tokens=16000,
                         topic=interview.DEFAULT_TOPIC[rnd])
    if out.behavioural:
        raise OwnDeclined("That reads as a behavioural question: interview prep covers coding, system design and "
                             "role knowledge.")
    tidied = out.tidied.strip()
    if generate.similarity(generate._words(tidied), generate._words(original)) < OWN_SIMILAR:
        tidied = original.strip()  # rewritten, not tidied: keep yours
    topic = out.topic_id if out.topic_id in graph.topics and not is_drill_topic(out.topic_id) else None
    topic = topic or interview.DEFAULT_TOPIC[rnd]
    stages = interview.ML_STAGE_TOPICS if out.ml else interview.STAGE_TOPICS
    set_id = f"own-{entry['id']}" if rnd == "design" else None
    want = 5 if set_id else 1
    if len(out.items) < want:
        raise OwnNotPrepared(f"The writer returned {len(out.items)} parts of the {want} needed. Try again.")
    report = ImportReport()
    model = llm._config("interview_own")[0]
    rows = []
    for i, g in enumerate(out.items[:want]):
        q = {**g.model_dump(exclude={"points", "follow_ups", "example_tests", "minutes", "givens"}),
             "round": rnd, "set": set_id, "stage": i if set_id else None,
             "topic_id": (stages.get(i, topic) if stages.get(i, topic) in graph.topics else topic) if set_id else topic,
             "interview": {"provenance": "own", "minutes": g.minutes, "original": original,
                           "context": str(entry.get("context") or ""), "own_id": entry["id"],
                           **({"ml": True} if set_id and out.ml else {}),
                           "points": [p.model_dump() for p in g.points],
                           "follow_ups": [f.model_dump() for f in g.follow_ups] if not set_id or i == 4 else [],
                           "example_tests": g.example_tests}}
        if rnd == "knowledge" and q["kind"] in ("short", "scenario"):
            q["prompt"] = tidied
        row = build_item(graph, app.id, q, "your question", report, offline=False, model=model)
        if row is None:
            break
        rows.append(row)
    if len(rows) != want:
        why = report.errors[0].message if report.errors else "it didn't pass its checks"
        raise OwnNotPrepared(f"Couldn't prepare it: {why}.")
    for row in rows:
        db.add(row)
    db.flush()
    return rows


# ---------------------------------------------------------------- follow-ups


def follow_ups(item: Item) -> list[dict[str, Any]]:
    return (item.data.get("interview") or {}).get("follow_ups") or []


def transcript(item: Item, exchange: list[dict[str, Any]]) -> str:
    """The exchange as the marker and the follow-up picker read it."""
    lines = [f"Question:\n{item.prompt}"]
    for turn in exchange:
        if turn["by"] == "interviewer":
            lines.append(f"Interviewer follow-up {turn['n'] + 1}:\n{turn['text']}")
        else:
            lines.append(f"Learner:\n{answer_text(item, turn.get('response') or {})}")
    return "\n\n".join(lines)


def answer_text(item: Item, response: dict[str, Any]) -> str:
    """An interview answer as text: for code, the approach, complexity and edge cases written
    beside it, then the code."""
    parts = []
    for key, label in (("approach", "Approach"), ("complexity", "Complexity"), ("edge_cases", "Edge cases and tests"),
                       ("text", ""), ("diagram", "Diagram (Mermaid)")):
        v = str(response.get(key) or "").strip()
        if v:
            parts.append(f"{label}:\n{v}" if label else v)
    if response.get("code"):
        parts.append(f"Code:\n```python\n{response['code']}\n```")
    for path, text in (response.get("files") or {}).items():  # an AI round's changed files
        parts.append(f"{path}:\n```python\n{text}\n```")
    if not parts:
        return generate.answer_text(item, response)
    return "\n\n".join(parts)


def pick_followup(item: Item, exchange: list[dict[str, Any]],
                  choices: list[dict[str, Any]] | None = None, skeptical: bool = False) -> int | None:
    """The follow-up to ask next (its index), or None to end the exchange. When the picker can't
    be reached, the next unasked one. choices: the follow-ups to pick from, when not the item's
    exchange's (a change task's plan has its own). skeptical: a codebase's Interview prep
    interviewer, who pushes on the least supported claim (engine/codebase_prep.py)."""
    asked = {t["n"] for t in exchange if t["by"] == "interviewer"}
    options = [(i, f) for i, f in enumerate(follow_ups(item) if choices is None else choices) if i not in asked]
    if not options:
        return None
    if len(asked) == 0 and len(options) == 1:
        return options[0][0]
    menu = "\n".join(f"{i}. {f['question']}" for i, f in options)
    try:
        choice = llm.structured("interview_followup",
                                prompts.FOLLOWUP_PICKER_SKEPTICAL if skeptical else prompts.FOLLOWUP_PICKER,
                                f"{transcript(item, exchange)}\n\nFollow-ups you could ask:\n{menu}",
                                FollowUpChoice, max_tokens=1000).choice
    except LLMError:
        return options[0][0]
    if choice == -1 and asked:
        return None
    return choice if choice in dict(options) else options[0][0]


# ---------------------------------------------------------------- marking


def marking_points(item: Item, exchange: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The points this exchange is marked on: the main answer's, then each asked follow-up's."""
    meta = item.data.get("interview") or {}
    points = [{**p, "under": None} for p in meta.get("points") or []]
    if not points:
        points = [{"point": r, "dimension": "accuracy", "topic_id": None, "tier": 1, "under": None}
                  for r in item.data.get("rubric", [])]
    fus = follow_ups(item)
    for t in exchange:
        if t["by"] == "interviewer" and 0 <= t["n"] < len(fus):
            points += [{**p, "under": t["n"]} for p in fus[t["n"]].get("points", [])]
    return points


def counted(point: dict[str, Any], stage: int, technique: bool) -> bool:
    """Whether a point counts in the score you see at this strictness stage."""
    if point.get("dimension") == "technique" and not technique:
        return False
    return int(point.get("tier") or 1) <= stage


def _final_response(exchange: list[dict[str, Any]]) -> dict[str, Any]:
    first = next((t for t in exchange if t["by"] == "learner"), None)
    return (first or {}).get("response") or {}


def plan_points(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What a plan-only answer is marked on: the question's approach and complexity points, and the
    standard ones for whichever of the two it lacks."""
    own = [p for p in points if p.get("dimension") in PLAN_DIMENSIONS and p.get("under") is None]
    have = {p["dimension"] for p in own}
    return own + [{**p, "topic_id": None, "under": None} for p in PLAN_POINTS if p["dimension"] not in have]


def grade_interview(item: Item, exchange: list[dict[str, Any]], stage: int, technique: bool = True,
                    budget_minutes: float | None = None, elapsed_ms: int | None = None,
                    dont_know: bool = False, pair: list[dict[str, str]] | None = None,
                    plan_only: bool = False, skeptical: bool = False) -> grade.Outcome:
    """Mark a whole exchange. The score you see counts the points up to `stage`; the feedback's
    `evidence_points` (tiers 1-2, no technique) are what mastery counts. plan_only: a coding
    answer that's only the plan (no code): marked on approach and complexity, no tests run.
    skeptical: marked by a codebase's Interview prep interviewer, who wants reasons tied to the code."""
    meta = item.data.get("interview") or {}
    response = _final_response(exchange)
    over = None
    if budget_minutes and elapsed_ms and elapsed_ms / 60000 > budget_minutes:
        over = {"minutes": round(elapsed_ms / 60000, 1), "budget": budget_minutes}
    extra = {"stage": stage, "over_time": over, **({"skeptical": True} if skeptical else {}), "round": meta.get("round"), "pair_used": bool(pair), "plan_only": plan_only,
             "follow_up_answers": [{"question": f["question"], "answer": f.get("answer", "")}
                                   for i, f in enumerate(follow_ups(item))
                                   if any(t["by"] == "interviewer" and t["n"] == i for t in exchange)]}
    if dont_know:
        out = grade.grade(item, response, dont_know=True)
        out.feedback.update(extra, points=[], evidence_points=[])
        return out
    if item.kind in QUICK_KINDS:
        out = grade.grade(item, response)
        out.feedback.update(extra, points=[], evidence_points=[])
        return out

    points = marking_points(item, exchange)
    if plan_only:
        points = plan_points(points)
    tests: dict[str, Any] = {}
    tests_ok = None
    if item.kind in CODE_KINDS and item.data.get("tests") and not plan_only:
        result = run_tests(response.get("code", ""), item.data["tests"])
        tests = {"tests": [{"name": c.name, "passed": c.passed, "message": c.message} for c in result.cases],
                 "passed": result.passed, "total": result.total,
                 "error": result.error or ("Timed out" if result.timed_out else ""), "output": result.output[-4000:]}
        tests_ok = result.total > 0 and result.passed == result.total
        met = "yes" if tests_ok else "partly" if result.passed else "no"
        correctness = [p for p in points if p.get("dimension") == "correctness" and p.get("under") is None]
        if not correctness:
            points.insert(0, {"point": "Passes the hidden tests", "dimension": "correctness", "topic_id": None,
                              "tier": 1, "under": None})
            correctness = [points[0]]
        for p in correctness:
            p["tests"] = met

    numbered = "\n".join(
        f"{i + 1}. {'[tests: ' + p['tests'] + '] ' if p.get('tests') else ''}{p['point']}"
        + (f"  (under follow-up {p['under'] + 1})" if p.get("under") is not None else "")
        for i, p in enumerate(points))
    prompt = (f"Kind: {item.kind}, round: {meta.get('round', '')}"
              + (" (asked for the plan only: no code is expected, judge the plan)" if plan_only else "")
              + f"\n\n{transcript(item, exchange)}\n\n"
              f"Points (numbered):\n{numbered}\n\nModel answer:\n{item.data.get('reference_answer', '')}"
              + "".join(f"\n\nModel answer to follow-up {i + 1}:\n{f.get('answer', '')}"
                        for i, f in enumerate(follow_ups(item))
                        if any(t['by'] == 'interviewer' and t['n'] == i for t in exchange))
              + (f"\n\nTime: {over['minutes']} minutes against a budget of {over['budget']}." if over else "")
              + (f"\n\nTest results: {tests['passed']}/{tests['total']} passed." if tests else "")
              + ("\n\nThe learner's chat with the AI assistant (allowed in this round; judge the ai_use points on "
                 "it):\n" + "\n".join(f"{m['role']}: {m['content'][:1500]}" for m in pair[-16:]) if pair else ""))
    system = prompts.INTERVIEW_GRADER_SKEPTICAL if skeptical else prompts.INTERVIEW_GRADER
    lean = llm.structured("grade_interview", system, prompt, AnswerGrade, max_tokens=6000)
    if len(lean.points) != len(points):
        log.warning("item %s: %d judgements for %d interview points; regrading", item.id, len(lean.points), len(points))
        full = llm.structured("grade_interview", system, prompt, RubricGrade, max_tokens=6000)
        judged = [(p, rp.met, rp.note) for p, rp in zip(points, full.points, strict=False)]
        feedback, misconceptions = full.feedback, full.misconceptions
    else:
        judged = [(p, j.met, j.note) for p, j in zip(points, lean.points, strict=True)]
        feedback, misconceptions = lean.feedback, lean.misconceptions
    marked = []
    for p, met, note in judged:
        if p.get("tests"):
            met = p["tests"]  # the tests decide correctness, not the marker
        marked.append({**p, "met": met, "note": note, "counted": counted(p, stage, technique)})
    shown = [RubricPoint(point=p["point"], met=p["met"], note=p["note"]) for p in marked if p["counted"]]
    score = grade.rubric_score(RubricGrade(score=0, verdict="incorrect", feedback="", rubric_hits=[], missing=[],
                                           misconceptions=misconceptions, points=shown))
    if tests_ok is False:
        score = min(score, TESTS_FAIL_CAP)
    return grade.Outcome(round(score, 3), "claude", {
        "verdict": grade._verdict(score), "feedback": feedback, "points": marked,
        "rubric_hits": [p["point"] for p in marked if grade.is_met(p["met"]) and p["counted"]],
        "missing": [p["point"] for p in marked if not grade.is_met(p["met"]) and p["counted"]],
        "misconceptions": misconceptions, **tests, **extra, **grade._reveal(item),
        "evidence_points": [p for p in marked if p.get("dimension") != "technique" and int(p.get("tier") or 1) <= 2],
    })


def points_score(points: list[dict[str, Any]], misconceptions: list[str] | None = None) -> float:
    """grade.rubric_score over already-judged points."""
    if not points:
        return 0.0
    return grade.rubric_score(RubricGrade(
        score=0, verdict="incorrect", feedback="", rubric_hits=[], missing=[], misconceptions=misconceptions or [],
        points=[RubricPoint(point=p["point"], met=p["met"], note=p.get("note", "")) for p in points]))


# ---------------------------------------------------------------- an AI-allowed round

# What an AI-allowed coding round (engine/interview.py is_ai_round) is marked on, in order: how you
# used the assistant, not how much you typed. The hidden tests cap the mark.
AI_ROUND_POINTS = (
    ("decomposition", "Broke the task into steps before handing pieces to the AI"),
    ("steering", "Steered the AI: clear specs, caught and corrected what it got wrong"),
    ("verification", "Checked the work yourself: ran tests, tried edge cases, read the code"),
    ("explanation", "Explained what changed, why, and where the risk is"),
)
AI_ROUND_CHAT_TURNS = 30


def ai_round_edits(item: Item, files: dict[str, Any]) -> dict[str, str]:
    """Your changes to an AI round's project: its own files only, and only those you changed."""
    start = item.data.get("files") or {}
    return {p: str(t) for p, t in (files or {}).items() if p in start and str(t).rstrip("\n") != start[p].rstrip("\n")}


def grade_ai_round(item: Item, response: dict[str, Any], pair: list[dict[str, str]], runs: list[dict[str, Any]],
                   budget_minutes: float | None = None, elapsed_ms: int | None = None,
                   dont_know: bool = False) -> grade.Outcome:
    """Mark an AI-allowed coding round: the hidden tests run on your files, then Claude judges
    decomposition, steering, verification (from your runs of the tests) and your explanation, from
    your chat with the assistant. Failing any hidden test caps the mark at TESTS_FAIL_CAP.
    `verification` in the feedback is that point's own score (agt-verification's evidence)."""
    over = None
    if budget_minutes and elapsed_ms and elapsed_ms / 60000 > budget_minutes:
        over = {"minutes": round(elapsed_ms / 60000, 1), "budget": budget_minutes}
    extra = {"ai_round": True, "round": "coding", "pair_used": bool(pair), "runs": len(runs), "over_time": over,
             "stage": 3, "plan_only": False, "follow_up_answers": []}
    if dont_know:
        out = grade.grade(item, {}, dont_know=True)
        out.feedback.update(extra, points=[], evidence_points=[], verification=0.0)
        return out
    edits = ai_round_edits(item, response.get("files") or {})
    result = run_project({**(item.data.get("files") or {}), **edits}, item.data["tests"])
    tests = {"tests": [{"name": c.name, "passed": c.passed, "message": c.message} for c in result.cases],
             "passed": result.passed, "total": result.total,
             "error": result.error or ("Timed out" if result.timed_out else ""), "output": result.output[-4000:]}
    tests_ok = result.total > 0 and result.passed == result.total and not result.error
    history = "\n".join(
        f"{n + 1}. {r.get('passed', 0)}/{r.get('total', 0)} passed"
        + (" (with tests they wrote)" if r.get("own_tests") else " (the visible examples)")
        + (f", error: {r['error'][:200]}" if r.get("error") else "")
        for n, r in enumerate(runs)) or "They never ran the tests."
    chat = "\n".join(f"{m['role']}: {m['content'][:1500]}" for m in pair[-AI_ROUND_CHAT_TURNS:]) or \
        "They didn't use the assistant."
    changed = "\n\n".join(f"{p}:\n```python\n{t[:6000]}\n```" for p, t in edits.items()) or "No files changed."
    prompt = (f"The task:\n{item.prompt}\n\nThe project's files: {', '.join(sorted(item.data.get('files') or {}))}"
              f"\n\nTheir chat with the AI assistant:\n{chat}\n\nTheir test runs, in order:\n{history}"
              f"\n\nThe files they changed, as submitted:\n{changed}"
              f"\n\nHidden tests: {result.passed}/{result.total} passed"
              + (f" ({tests['error'][:300]})" if tests["error"] else "")
              + f"\n\nTheir explanation:\n{str(response.get('text') or '').strip()[:4000] or '(none)'}"
              f"\n\nModel approach:\n{item.data.get('reference_answer', '')}"
              + (f"\n\nTime: {over['minutes']} minutes against a budget of {over['budget']}." if over else ""))
    judged = llm.structured("grade_ai_round", prompts.AI_ROUND_GRADER, prompt, AiRoundGrade, max_tokens=4000)
    marked = [{"point": text, "dimension": dim, "topic_id": None, "tier": 1, "under": None,
               "met": getattr(judged, dim).met, "note": getattr(judged, dim).note, "counted": True}
              for dim, text in AI_ROUND_POINTS]
    score = points_score(marked)
    verification = points_score([p for p in marked if p["dimension"] == "verification"])
    if not tests_ok:
        score, verification = min(score, TESTS_FAIL_CAP), min(verification, TESTS_FAIL_CAP)
    return grade.Outcome(round(score, 3), "claude", {
        "verdict": grade._verdict(score), "feedback": judged.feedback, "points": marked,
        "rubric_hits": [p["point"] for p in marked if grade.is_met(p["met"])],
        "missing": [p["point"] for p in marked if not grade.is_met(p["met"])],
        "misconceptions": [], **tests, **extra, **grade._reveal(item),
        "verification": round(verification, 3), "evidence_points": [],
    })


def is_right(score: float) -> bool:
    return score >= CORRECT_SCORE


# ---------------------------------------------------------------- the interviewer


def pair_context(item: Item, draft: str) -> str:
    """What the AI pair sees: the problem and your code so far (it may write code: that's allowed)."""
    if item.data.get("files"):  # an AI round's project: the draft is its files, each headed by its path
        return f"The task:\n{item.prompt}\n\nThe candidate's project as it is now:\n{draft[:16000]}"
    return f"The problem:\n{item.prompt}\n\nThe candidate's code so far:\n```python\n{draft[:8000]}\n```"


def interviewer_context(db: Session, item: Item, answered: bool) -> str:
    """What the interviewer persona sees: the question, and the model answer only once you've
    answered (steering clarifications never needs it)."""
    app = db.get(JobApplication, item.application_id) if item.application_id else None
    lines = [f"Company: {app.company}, role: {app.role}" if app else "", f"Question:\n{item.prompt}"]
    meta = item.data.get("interview") or {}
    if meta.get("example_tests"):
        lines.append(f"Visible examples:\n{meta['example_tests']}")
    if answered:
        lines.append(f"The learner has answered. Model answer:\n{item.data.get('reference_answer', '')}")
    else:
        lines.append("The learner hasn't answered yet: clarify the problem only; no hints.")
    return "\n\n".join(x for x in lines if x)
