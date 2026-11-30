"""Programming languages in the curriculum: which language a topic's code is in, and which the
learner already knows, so a new language is taught from one they read fluently.

A track may say `language: <id>` (its code is written in it); one track per language says
`teaches_language: true` (its basics, which every other track in that language builds on; the
curriculum test checks). No model calls here.
"""

from sqlalchemy.orm import Session

from swe_tutor.db.models import Item, Topic, Track
from swe_tutor.engine.graph import Graph

# How the question and lesson writers should write each language's code.
WRITE_AS = {
    "python": "Python 3.13, standard library only unless the topic is about a library",
    "javascript": "JavaScript run by Node 26 as an ES module (import/export, no packages, no browser APIs "
    "unless the topic is about the browser). Programs print with console.log. For code, modify and fix, "
    "the solution is solution.mjs and exports the functions it defines (starter_code too, e.g. "
    "`export function slugify(title) {`); tests is a node:test file starting with "
    "`import { test } from 'node:test'; import assert from 'node:assert/strict'; "
    "import * as s from './solution.mjs';` with one `test('name', () => {...})` per case",
}
NAMES = {"python": "Python", "javascript": "JavaScript"}
KNOWN_SHARE = 0.5  # a language is known once half its foundation track's topics are at L2 or deeper
KNOWN_EDGE = 2


def name(language: str) -> str:
    return NAMES.get(language, language.title())


def of(topic: Topic | None, track: Track | None) -> str | None:
    """The language a topic's code is in: its own, else its track's (None for "none" or neither)."""
    if topic is None or topic.language == "none":
        return None
    return topic.language or (track.language if track else None)


def topic_language(graph: Graph, topic_id: str) -> str | None:
    topic = graph.topics.get(topic_id)
    return of(topic, graph.tracks.get(topic.track_id) if topic else None)


def in_db(db: Session, topic_id: str) -> str | None:
    topic = db.get(Topic, topic_id)
    return of(topic, db.get(Track, topic.track_id) if topic else None)


def of_item(item: Item) -> str:
    """The language a question's code runs in (Python unless it says otherwise)."""
    return (item.data or {}).get("language") or "python"


def foundation(graph: Graph, language: str) -> str | None:
    """The id of the track that teaches `language`, if there is one."""
    return next((t.id for t in graph.tracks.values() if t.teaches_language and t.language == language), None)


def known_languages(graph: Graph, edges: dict[str, int]) -> list[str]:
    """Languages whose foundation track the learner has mostly learned to L2 or deeper."""
    known = []
    for track in sorted(graph.tracks.values(), key=lambda t: t.order_index):
        if not (track.teaches_language and track.language):
            continue
        topics = graph.track_topics(track.id)
        if topics and sum(edges.get(t, 0) >= KNOWN_EDGE for t in topics) >= KNOWN_SHARE * len(topics):
            known.append(track.language)
    return known


def context(graph: Graph, topic_id: str, edges: dict[str, int]) -> str:
    """Lines for a question or lesson request: the language to write in and, when the learner
    already reads another language well, to teach this one from it. Empty for language-free topics."""
    language = topic_language(graph, topic_id)
    if not language:
        return ""
    lines = [f"Language: write all code as {WRITE_AS.get(language, name(language))}."]
    known = known_languages(graph, edges)
    others = [k for k in known if k != language]
    if others and language not in known:
        from_ = name(others[0])
        lines.append(
            f"The learner already knows {from_} well but is new to {name(language)}. Where it helps, show the "
            f"{from_} equivalent side by side and name the differences that trip {from_} programmers up."
        )
    return "\n".join(lines)
