"""Run a learner's prompt or spec for real, and check what comes back.

Prompt problems (Denny et al., 2024; the Promptly tool): you write a prompt, and it's judged by
what the model does with it on test cases, not by how it reads. Your prompt is the system
prompt; each case's input is the user message, as in a real classifier or extractor. Outputs
are checked mechanically:

- label: the reply, trimmed and lower-cased (surrounding quotes and a full stop dropped), must
  equal the expected label. Asking for only the label is part of the skill.
- json: the reply (a ```json fence is fine) must parse, and every expected field must match.
- contains: every expected piece of text (separated by " | ") must appear, ignoring case.
- regex: the trimmed reply must match the expected regular expression in full.

Delegating: an agent (Claude, with no tests in sight) implements your spec, and the tests decide.
"""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from typing import Any

from swe_tutor.llm.client import LLMError, llm
from swe_tutor.runner.code_runner import extract_code

CHECKS = ("label", "json", "contains", "regex")
MAX_OUTPUT_TOKENS = 600
PARALLEL = 6


@dataclass
class CaseResult:
    input: str
    expected: str
    output: str
    passed: bool
    error: str = ""


def _clean_label(text: str) -> str:
    return text.strip().strip("\"'`").strip().rstrip(".").strip().lower()


def _json_of(text: str) -> Any:
    fenced = re.search(r"```(?:json)?\s*\n(.*?)```", text, re.DOTALL)
    body = fenced.group(1) if fenced else text
    start = min([i for i in (body.find("{"), body.find("[")) if i >= 0], default=-1)
    return json.loads(body[start:] if start >= 0 else body)


def _same(a: Any, b: Any) -> bool:
    if isinstance(a, str) and isinstance(b, str):
        return a.strip().lower() == b.strip().lower()
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        return abs(a - b) <= 1e-6 * max(1.0, abs(b))
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b, strict=True))
    return a == b


def check(kind: str, output: str, expected: str) -> bool:
    if kind == "label":
        return _clean_label(output) == _clean_label(expected)
    if kind == "json":
        try:
            got, want = _json_of(output), json.loads(expected)
        except (ValueError, TypeError):
            return False
        if isinstance(want, dict):
            return isinstance(got, dict) and all(k in got and _same(got[k], v) for k, v in want.items())
        return _same(got, want)
    if kind == "contains":
        return all(part.strip().lower() in output.lower() for part in expected.split(" | ") if part.strip())
    if kind == "regex":
        try:
            return re.fullmatch(expected, output.strip(), re.DOTALL) is not None
        except re.error:
            return False
    return False


def run_one(prompt: str, case_input: str, topic: str | None) -> str:
    """The model's reply to one case, with your prompt as the system prompt."""
    result = llm.text("run_learner_prompt", prompt, [{"role": "user", "content": case_input}],
                      max_tokens=MAX_OUTPUT_TOKENS, topic=topic)
    return result.text


def run_cases(prompt: str, cases: list[dict[str, str]], kind: str, topic: str | None) -> list[CaseResult]:
    """Run the prompt on every case (in parallel) and check each reply. topic: the question's, whose
    subject pays: the threads the cases run in don't know which subject a request is in."""
    def one(case: dict[str, str]) -> CaseResult:
        try:
            out = run_one(prompt, case["input"], topic)
        except LLMError as e:
            return CaseResult(case["input"], case["expected"], "", False, str(e))
        return CaseResult(case["input"], case["expected"], out, check(kind, out, case["expected"]))

    if not prompt.strip():
        return [CaseResult(c["input"], c["expected"], "", False, "Empty prompt") for c in cases]
    # Each call logs its cost in the database: an in-memory one (tests) is a single shared
    # connection that mustn't be used from several threads at once.
    from swe_tutor.db.base import get_engine

    try:
        workers = 1 if get_engine().url.database in (None, "", ":memory:") else PARALLEL
    except RuntimeError:  # no database at all: nothing shared to protect
        workers = PARALLEL
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(one, cases))


AGENT_SYSTEM = """\
You are a coding agent. Implement exactly what the spec below asks, as a single Python 3.13
module called solution.py using only the standard library unless the spec says otherwise.
Follow the spec literally: where it is silent, make the simplest reasonable choice and don't
invent requirements. Reply with the complete module in one ```python block and nothing else."""


def implement(spec: str, topic: str | None) -> str:
    """An agent's implementation of the spec (it never sees the tests)."""
    result = llm.text("delegate_impl", AGENT_SYSTEM, [{"role": "user", "content": spec}], max_tokens=6000, topic=topic)
    return extract_code(result.text) or result.text
