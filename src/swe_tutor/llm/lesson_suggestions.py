"""Lessons worth building, suggested from a code review (project milestones and LeetCode).

A review says what's wrong; this says what to learn so it doesn't happen again. One Claude call
reads the finished review's points beside the curriculum and the learner's levels, and suggests up
to MAX_LESSONS lessons: on the topic that already teaches the skill, or as a new topic. It's a call
of its own, after the review, so the review is never held up or lost by it, and a review from
before this can be read too. A review with nothing to learn from makes no call.

The learner can also ask for a lesson in their own words (`ask`), matched the same way, and build on
one they've built (`extend`): the lessons that take it further, suggested like the rest.

Suggestions are only kept (`LessonSuggestion`): nothing is written or added until the learner builds
one (engine/lesson_build.py). The same gap in a later review is added to the suggestion already there, which stays dismissed if it was.
Each review is read once: `lessons_checked` in its JSON says so, and a new review starts without it.
"""

import time
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import is_drill_track, is_repo_track
from swe_tutor.curriculum.subjects import SWE_ID
from swe_tutor.db.models import LeetCodeProblem, LeetCodeSubmission, LessonSuggestion, Milestone, utcnow
from swe_tutor.engine import mastery
from swe_tutor.engine.graph import Graph, load_graph
from swe_tutor.llm import prompts
from swe_tutor.llm.client import llm
from swe_tutor.llm.schemas import FollowOns, SuggestedLesson, SuggestedLessons

MAX_LESSONS = 3
MAX_FOLLOW_ONS = 4
MAX_REQUEST = 500
CLEAN_SCORE = 0.95  # a LeetCode solution this good has nothing to build a lesson from


def _milestone_points(m: Milestone) -> list[str]:
    """What the review found wrong, nits left out, then the criteria not met."""
    points = [f"({i['severity']}) {i['explanation']} Hint given: {i['hint']}"
              for i in m.review.get("issues") or [] if i.get("severity") != "nit"]
    met = m.review.get("acceptance_met") or []
    return points + [f"(criterion not met) {c}" for c, ok in zip(m.acceptance, met, strict=False) if not ok]


def _leetcode_points(review: dict[str, Any]) -> list[str]:
    score = review.get("score", 0.0)
    if score >= CLEAN_SCORE:
        return []
    points = [f"(missed) {p}" for p in review.get("missing") or []]
    points += [f"(wrong idea) {p}" for p in review.get("misconceptions") or []]
    if not points and score < mastery.CORRECT_SCORE and review.get("feedback"):
        points = [review["feedback"]]
    return points


def _teachable(graph: Graph, topic_id: str) -> bool:
    """A topic lessons can be built on: in this subject, not interview technique or a codebase's own."""
    topic = graph.topics.get(topic_id)
    return topic is not None and graph.in_scope(topic_id) and _teachable_track(graph, topic.track_id)


def _teachable_track(graph: Graph, track_id: str) -> bool:
    return (track_id in graph.tracks and track_id not in graph.idle
            and not is_drill_track(track_id) and not is_repo_track(track_id))


def _rows(db: Session) -> list[LessonSuggestion]:
    return list(db.scalars(select(LessonSuggestion).where(LessonSuggestion.subject_id == SWE_ID)
                           .order_by(LessonSuggestion.id)))


def _request(graph: Graph, edges: dict[str, int], rows: list[LessonSuggestion], about: str, points: list[str]) -> str:
    outline = []
    for track in sorted(graph.tracks.values(), key=lambda t: t.order_index):
        if _teachable_track(graph, track.id):
            outline.append(f"## {track.id}: {track.name}\n" + "\n".join(
                f"- {t}: {graph.topics[t].name} (at L{edges.get(t, 0)})" for t in graph.track_topics(track.id)))
    known = "\n".join(f"- id {r.id} ({r.status}): {r.title}" + (f" [topic {r.topic_id}, L{r.level}]" if r.topic_id else "")
                      for r in rows if r.status != "studied")
    return (f"{about}\n\nThe review's points:\n" + "\n".join(f"{n}. {p}" for n, p in enumerate(points, 1))
            + f"\n\nLessons already suggested:\n{known or '(none)'}"
            + "\n\nThe curriculum (track id: name, then topic ids, names and the learner's level):\n\n" + "\n\n".join(outline))


def check(db: Session, kind: str, source_id: int) -> None:
    """Read one review for lessons worth building and keep what it suggests. ValueError when there's
    no such review; LLMError leaves the review unread, so it can be tried again."""
    row = db.get(Milestone if kind == "milestone" else LeetCodeSubmission, source_id)
    if row is None or not row.review:
        raise ValueError("There's no review to suggest lessons from yet.")
    if row.review.get("lessons_checked"):
        return
    if kind == "milestone":
        title, points = row.title, _milestone_points(row)
        about = (f"A project milestone's review. Project: {row.project.title}. Milestone: {row.title}. "
                 f"{row.description}\nThe review in short: {row.review.get('summary', '')}")
    else:
        problem = db.get(LeetCodeProblem, row.slug)
        title, points = problem.title, _leetcode_points(row.review)
        about = (f"A LeetCode solution's review. Problem: {problem.title} ({problem.difficulty}, pattern "
                 f"{problem.pattern}, topic {problem.topic_id}).\nThe review: {row.review.get('feedback', '')}")
    before, found = row.review, []
    if points:
        request = _request(load_graph(db, SWE_ID), mastery.topic_edges(db), _rows(db), about, points)
        db.commit()  # never hold a write lock during a Claude call
        found = llm.structured("lesson_suggestions", prompts.LESSON_SUGGESTER, request, SuggestedLessons,
                               max_tokens=6000).lessons
        db.refresh(row)
        if row.review != before:
            return  # reviewed again (or read by another request) meanwhile: these are about the old one
    rows = _rows(db)
    for r in rows:  # a milestone's earlier review no longer stands; what it showed still counts
        if any(_is(s, kind, source_id) for s in r.sources):
            r.sources = [{**s, "old": True} if _is(s, kind, source_id) else s for s in r.sources]
    _keep_all(db, rows, found, len(points), {"kind": kind, "id": source_id, "title": title})
    row.review = {**row.review, "lessons_checked": True}
    db.flush()


def ask(db: Session, text: str) -> None:
    """Suggest lessons for what the learner asked for, in their words. ValueError when it's empty or
    nothing in the curriculum could hold it."""
    text = " ".join(text.split())[:MAX_REQUEST]
    if not text:
        raise ValueError("Say what you'd like a lesson on.")
    request = _request(load_graph(db, SWE_ID), mastery.topic_edges(db), _rows(db),
                       "Not a review this time: the learner is asking for a lesson. Suggest the one that answers them, "
                       "or up to three if it's really several.", [f"(asked for) {text}"])
    db.commit()  # never hold a write lock during a Claude call
    found = llm.structured("lesson_suggestions", prompts.LESSON_SUGGESTER, request, SuggestedLessons, max_tokens=6000).lessons
    source = {"kind": "request", "id": time.time_ns() // 1_000_000, "title": text if len(text) <= 80 else text[:79] + "…"}
    if not _keep_all(db, _rows(db), found, 1, source):
        raise ValueError("That didn't match anything to teach. Try naming the skill, such as \"how to structure tests\".")


def extend(db: Session, suggestion_id: int) -> None:
    """Build on this: suggest the lessons that take a built one further, as suggestions of their own.
    A new topic among them is linked to this lesson's topic (and to the ones before it in the list)
    when it's built (lesson_build). ValueError when there's nowhere further to go."""
    parent = db.get(LessonSuggestion, suggestion_id)
    if parent is None or parent.status not in ("built", "studied"):
        raise ValueError("Build this lesson first, then build on it.")
    if any(_is(s, "follow_on", parent.id) for r in _rows(db) for s in r.sources):
        return  # already done: each of those can be built on in turn
    graph, edges = load_graph(db, SWE_ID), mastery.topic_edges(db)
    topic = graph.topics.get(parent.topic_id)
    if topic is None:
        raise ValueError("The topic this lesson was for is no longer in the curriculum.")
    request = _request(graph, edges, [r for r in _rows(db) if r.id != parent.id],
                       f"The lesson to build on: {parent.title}. Topic {topic.id}: {topic.name}, at L{parent.level}. "
                       f"It covers: {'; '.join(parent.covers) or topic.summary}", ["Take this lesson further."])
    db.commit()  # never hold a write lock during a Claude call
    found = llm.structured("lesson_suggestions", prompts.LESSON_EXTENDER, request, FollowOns, max_tokens=8000).lessons
    rows = [r for r in _rows(db) if r.id != parent.id]
    source = {"kind": "follow_on", "id": parent.id, "title": parent.title, "points": [1]}
    graph, now, kept = load_graph(db, SWE_ID), utcnow(), {}
    for n, lesson in enumerate(found, 1):
        if len(kept) == MAX_FOLLOW_ONS:
            break
        topic_id, level = _place(graph, lesson)
        if topic_id and level <= max(edges.get(topic_id, 0), parent.level if topic_id == parent.topic_id else 0):
            continue  # the lesson itself again, or a level already learned
        row = _keep(db, graph, rows, lesson, {**source, "why": lesson.why.strip()}, now)
        if row is None:
            continue
        kept[n] = row
        if row.topic_id is None:
            before = [kept[a].id for a in lesson.after if a in kept and a < n and kept[a].id != row.id]
            p = row.proposal
            row.proposal = {**p, "builds_on": sorted({*p.get("builds_on", []), parent.id}),
                            "after": sorted({*p.get("after", []), *before})}
    if not kept:
        raise ValueError("This one stands on its own: nothing further to suggest from it.")
    db.flush()


def _keep_all(db: Session, rows: list[LessonSuggestion], found: list[SuggestedLesson], points: int,
              source: dict[str, Any]) -> int:
    """Keep up to MAX_LESSONS of what Claude suggested from one source with this many points."""
    graph, kept, now = load_graph(db, SWE_ID), 0, utcnow()  # one time for them all: their order is kept
    for lesson in found:
        numbers = [n for n in dict.fromkeys(lesson.points) if 1 <= n <= points]
        if numbers and kept < MAX_LESSONS:
            kept += _keep(db, graph, rows, lesson, {**source, "why": lesson.why.strip(), "points": numbers}, now) is not None
    return kept


def _place(graph: Graph, s: SuggestedLesson) -> tuple[str | None, int]:
    """The existing topic a suggestion is on (by id, or by a new topic's name that exists after all)
    and its level; (None, 1) for a new topic."""
    by_name = {t.name.lower(): t.id for t in graph.topics.values()}
    topic_id = s.topic_id if s.topic_id in graph.topics else by_name.get(" ".join(s.new_name.split()).lower())
    return topic_id, min(max(s.level, 1), mastery.MAX_LEVEL) if topic_id else 1


def _is(source: dict[str, Any], kind: str, source_id: int) -> bool:
    return source["kind"] == kind and source["id"] == source_id


def _keep(db: Session, graph: Graph, rows: list[LessonSuggestion], s: SuggestedLesson, source: dict[str, Any],
          now: datetime) -> LessonSuggestion | None:
    """Keep one suggestion: its row, the same gap's when there is one (`rows`, which a new row
    joins). None when it fits nowhere in the curriculum."""
    name = " ".join(s.new_name.split())
    topic_id, level = _place(graph, s)
    if topic_id is not None and not _teachable(graph, topic_id):
        return None
    if topic_id is None and (not name or not _teachable_track(graph, s.new_track_id)):
        return None

    def same(r: LessonSuggestion) -> bool:
        if r.status == "studied":
            return False  # seen again after its lesson: worth suggesting afresh
        if r.id == s.already_suggested:
            return True
        if topic_id:
            return r.topic_id == topic_id and r.level == level
        return r.topic_id is None and r.proposal.get("name", "").lower() == name.lower()

    row = next((r for r in rows if same(r)), None)
    if row is not None:
        # One entry per review: two of its lessons can turn out to be the same one.
        if not any(_is(x, source["kind"], source["id"]) and not x.get("old") for x in row.sources):
            row.sources = [x for x in row.sources if not _is(x, source["kind"], source["id"])] + [source]
            row.last_seen = now
        if source["kind"] == "request" and row.status == "dismissed":
            row.status = "suggested"  # you asked for it after all
        return row
    proposal = {} if topic_id else {
        "track_id": s.new_track_id, "name": name, "summary": s.new_summary.strip(),
        "key_terms": [k for k in s.new_key_terms if k.strip()][:5],
        "prereq_ids": [p for p in dict.fromkeys(s.new_prereq_ids) if _teachable(graph, p)]}
    row = LessonSuggestion(subject_id=SWE_ID, title=" ".join(s.title.split()) or name or graph.topics[topic_id].name,
                           covers=[c.strip() for c in s.covers if c.strip()][:4], topic_id=topic_id, level=level,
                           proposal=proposal, sources=[source], status="suggested", last_seen=now)
    db.add(row)
    db.flush()
    rows.append(row)
    return row


def as_dicts(db: Session, graph: Graph) -> list[dict[str, Any]]:
    """Every suggestion in this subject, the gaps seen in most reviews first, then the latest. `fit`
    says how it sits with what you know now: new (a topic to add), learn (a level still to learn) or
    refresh (a level you've passed). One whose topic has since been removed is left out."""
    if graph.studying() not in (None, SWE_ID):
        return []
    from swe_tutor.engine import lesson_build

    edges = mastery.topic_edges(db)
    out, every = [], _rows(db)
    waiting = {r.id: r.title for r in every if r.status == "suggested"}
    extended = {s["id"] for r in every for s in r.sources if s["kind"] == "follow_on"}
    for r in sorted(every, key=lambda r: (-len(r.sources), -r.last_seen.timestamp(), r.id)):
        topic = graph.topics.get(r.topic_id) if r.topic_id else None
        if r.topic_id and topic is None:
            continue
        track = graph.tracks.get(topic.track_id if topic else r.proposal.get("track_id", ""))
        edge = edges.get(r.topic_id, 0) if topic else 0
        out.append({
            "id": r.id, "title": r.title, "covers": r.covers, "level": r.level, "status": r.status,
            "fit": "new" if topic is None else "refresh" if edge >= r.level else "learn",
            "topic": {"id": topic.id, "name": topic.name, "edge": edge} if topic else None,
            "new_topic": None if topic else r.proposal.get("name", ""),
            "track": track.name if track else "", "sources": r.sources,
            # Built: how many topics its session checks first.
            "checks_first": lesson_build.checks_first(db, graph, r, edges) if r.status == "built" else 0,
            "extended": r.id in extended,  # built on already: its follow-ons are suggestions too
            # A follow-on's earlier steps, while they're still only suggestions.
            "best_after": [waiting[a] for a in r.proposal.get("after", []) if a in waiting] if topic is None else [],
        })
    return out
