"""Languages in the curriculum: JavaScript taught from Python, its questions run with Node, and
frontend topics built on the JavaScript basics."""

import pytest

from swe_tutor.engine import frontier, languages
from swe_tutor.llm import generate, grade
from swe_tutor.llm.schemas import GeneratedItem, ItemBatch
from swe_tutor.runner import node_runner

needs_node = pytest.mark.skipif(not node_runner.available(), reason="needs Node")

JS_TESTS = """import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as s from './solution.mjs';
test('doubles', () => { assert.deepEqual(s.double([1, 2]), [2, 4]) });
"""


def _item(**kw) -> GeneratedItem:
    base = {
        "kind": "short",
        "difficulty": 1,
        "prompt": "Q",
        "choices": [],
        "answer_index": -1,
        "expected_output": "",
        "parsons_lines": [],
        "starter_code": "",
        "tests": "",
        "reference_answer": "",
        "rubric": [],
        "explanation": "",
        "concepts": [],
    }
    return GeneratedItem(**{**base, **kw})


def _python_known(graph) -> dict[str, int]:
    return dict.fromkeys(graph.track_topics("python"), 3)


def test_tracks_and_topics_know_their_language(graph):
    assert languages.topic_language(graph, "py-loops") == "python"
    assert languages.topic_language(graph, "js-closures-this") == "javascript"
    assert languages.topic_language(graph, "fe-react") == "javascript"
    assert languages.topic_language(graph, "fe-html-css") is None  # markup, not JavaScript
    assert languages.topic_language(graph, "net-tcp-udp") is None
    assert languages.foundation(graph, "javascript") == "javascript"


def test_a_language_is_known_once_half_its_basics_are_at_l2(graph):
    assert languages.known_languages(graph, {}) == []
    python = graph.track_topics("python")
    half = dict.fromkeys(python[: len(python) // 2], 2)
    assert languages.known_languages(graph, half) == ["python"]
    assert languages.known_languages(graph, dict.fromkeys(python[: len(python) // 2 - 1], 2)) == []


def test_javascript_is_taught_from_python_when_python_is_known(db, graph):
    request = generate.item_request(db, graph, _python_known(graph), "js-functions", 2, ["parsons"], 2)
    assert "write all code as JavaScript run by Node" in request
    assert "already knows Python well but is new to JavaScript" in request
    # Someone new to both isn't shown Python, and Python topics aren't bridged from anything.
    assert "already knows" not in generate.item_request(db, graph, {}, "js-functions", 2, ["parsons"], 2)
    assert "already knows" not in generate.lesson_request(db, graph, _python_known(graph), "py-loops", 2)
    assert "write all code as" not in generate.item_request(db, graph, {}, "fe-html-css", 1, ["mcq"], 2)


def test_frontend_waits_for_the_javascript_basics(graph):
    edges = {**_python_known(graph), "fe-html-css": 3, "fe-javascript": 3, "fe-typescript": 3, "net-rest": 3}
    assert not frontier.is_unlocked(graph, edges, "fe-react")
    basics = dict.fromkeys(graph.track_topics("javascript"), 2)
    assert frontier.is_unlocked(graph, {**edges, **basics}, "fe-react")
    assert "js-functions" in graph.ancestors("fe-javascript")


def test_javascript_gets_runnable_kinds_but_no_python_only_ones(monkeypatch):
    assert generate.kinds_for("javascript", 1)[0] == "predict_output"
    assert "parsons" in generate.kinds_for("javascript", 2)
    assert "code" in generate.kinds_for("javascript", 3) and "delegate" not in generate.kinds_for("javascript", 3)
    monkeypatch.setitem(generate.OTHER_LANGUAGE_TRACKS, "javascript", lambda: False)  # no Node
    for level in (1, 2, 3):
        assert not set(generate.kinds_for("javascript", level)) & set(generate.RUN_KINDS)


@needs_node
def test_javascript_questions_are_checked_by_running_them(db):
    predict = _item(
        kind="predict_output",
        prompt="What does this print?\n```javascript\nconsole.log([1, 2] + [3])\n```",
        expected_output="1,23",
    )
    guess = predict.model_copy(update={"expected_output": "[1,2,3]"})
    code = _item(
        kind="code",
        prompt="Double each number.",
        tests=JS_TESTS,
        reference_answer="export function double(xs) { return xs.map(x => x * 2) }",
    )
    wrong = _item(
        kind="code",
        prompt="Double each number.",
        tests=JS_TESTS,
        reference_answer="export function double(xs) { return xs }",
    )
    rows = generate.store_items(
        db,
        "js-functions",
        2,
        ["predict_output", "code"],
        ItemBatch(items=[predict, guess, code, wrong]),
        "test",
        track_id="javascript",
    )
    assert [r.kind for r in rows] == ["predict_output", "code"]  # the wrong output and reference are dropped
    assert rows[0].data["expected_output"] == "1,23\n"  # exactly as Node prints it
    assert all(r.data["language"] == "javascript" for r in rows)
    assert grade.grade(rows[1], {"code": "export const double = xs => xs.map(x => 2 * x)"}).score == 1.0
    assert grade.grade(rows[1], {"code": "export const double = xs => xs"}).score == 0.0


@needs_node
def test_javascript_parsons_lines_must_parse():
    lines = ["function greet(name) {", "  return `hi ${name}`", "}", "console.log(greet('a'))"]
    assert generate.validate_item(_item(kind="parsons", parsons_lines=lines), language="javascript")
    broken = ["function greet(name) {", "  return `hi ${name}`", "console.log(greet('a'))"]
    assert generate.validate_item(_item(kind="parsons", parsons_lines=broken), language="javascript") is None
