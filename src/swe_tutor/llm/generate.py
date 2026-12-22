"""Generating questions and lessons, with mechanical validation of what Claude produces."""

import copy
import json
import logging
import random
import re
import threading
import time
from collections import Counter
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import and_, event, func, inspect, or_, select, tuple_
from sqlalchemy.orm import Session, defer
from sqlalchemy.orm.attributes import flag_modified, set_committed_value

from swe_tutor.curriculum import subjects
from swe_tutor.curriculum.loader import REPO_TRACK_PREFIX, is_drill_track
from swe_tutor.db.models import Attempt, Item, Lesson, Resource, Topic
from swe_tutor.engine import hard, languages
from swe_tutor.engine import notes as learner_notes
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import code_notes, open_book, prompt_runner, prompts, quality
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import Breakdown, GeneratedItem, ItemBatch, KeyCheck, LessonContent
from swe_tutor.runner import code_runner, node_runner, numeric, shell_runner, sql_runner
from swe_tutor.runner.code_runner import extract_code, run_code, run_tests

log = logging.getLogger(__name__)

CODE_TRACKS = {"python", "dsa", "javascript"}
# Code tracks whose code runs in another language than Python: no debugging labs or delegating to
# an agent (both are Python), and no code kinds at all where that language can't run.
OTHER_LANGUAGE_TRACKS = {"javascript": node_runner.available}
SHELL_TRACKS = {"tooling"}  # done in a sandboxed shell, not described
MATHS_TRACKS = subjects.SWE_MATHS_TRACKS  # quick numeric answers; numpy at L3
# Engineering tracks where reading a diff and estimating numbers are part of the job.
AGENT_TRACKS = {"agentic"}  # prompt problems and delegating to an agent, by doing
REVIEW_TRACKS = {"backend", "databases", "infra", "distributed", "data-eng", "mlops", "ai-eng", "security",
                 "frontend", "codebase", "systems", "networking"}


def kinds_for(track_id: str, level: int, diagnostic: bool = False, lab: str | None = None) -> list[str]:
    """Which question kinds suit a (track, level), or a lab topic's level (`Topic.lab`). The first
    kind is the most typical."""
    if track_id in OTHER_LANGUAGE_TRACKS:
        kinds = [k for k in _kinds_for(track_id, level, diagnostic, None) if k != "delegate"]
        if not OTHER_LANGUAGE_TRACKS[track_id]():
            kinds = [k for k in kinds if k not in RUN_KINDS] or ["short", "mcq"]
        return kinds
    return _kinds_for(track_id, level, diagnostic, lab)


RUN_KINDS = ("predict_output", "parsons", "code", "modify", "fix")


def written_kinds(graph: Graph, topic_id: str, level: int) -> list[str]:
    """The kinds a (topic, level) offers whose answer you produce (mastery.PRODUCED_KINDS), most
    typical first: a level offering any is learned only once one is answered right. Interview
    drills and codebases follow their own rules (none)."""
    from swe_tutor.engine import mastery

    topic = graph.topics[topic_id]
    if is_drill_track(topic.track_id) or topic.track_id.startswith(REPO_TRACK_PREFIX):
        return []
    return [k for k in kinds_for(topic.track_id, level, lab=topic.lab) if k in mastery.PRODUCED_KINDS]


# Theory subjects (curriculum/subjects.py): nothing to run, so ideas are applied to new cases and
# weighed against evidence. Applying an idea is asked from L1 rather than after recall is secure:
# retrieval practice on application questions transfers to application, and fact-only quizzing
# doesn't (Agarwal, 2019; Pan & Rickard, 2018). Studies are judged from L4 (critique), and positions
# argued from the evidence at L5 (argue). A track that calculates (`practice: numbers`, such as
# statistics) has numeric questions too.
THEORY_KINDS = {1: ["mcq", "short", "two_tier"], 2: ["short", "two_tier", "mcq"],
                3: ["scenario", "two_tier", "short", "mcq"], 4: ["critique", "scenario", "two_tier", "mcq"],
                5: ["argue", "critique", "scenario"]}


def _theory_kinds(level: int, diagnostic: bool, numbers: bool) -> list[str]:
    if diagnostic:
        return ["mcq", "two_tier", "short"] + (["numeric"] if numbers else [])
    kinds = list(THEORY_KINDS.get(level, THEORY_KINDS[5]))
    return [kinds[0], "numeric", *kinds[1:]] if numbers and level <= 4 else kinds


# Problems subjects (maths, physics): understanding is shown by working things out and by argument,
# never code. A track that mostly calculates has numbers and expressions first; one that mostly
# proves (`practice: proofs`) has written reasoning first. Judging a flawed argument (critique) comes
# before writing a whole one (argue): both are how proof is learned, and checking someone else's
# proof is a skill of its own (Selden & Selden, 2003).
PROBLEM_KINDS = {1: ["mcq", "numeric", "two_tier"], 2: ["numeric", "two_tier", "short", "mcq"],
                 3: ["numeric", "scenario", "two_tier"], 4: ["critique", "scenario", "numeric"],
                 5: ["argue", "critique", "scenario"]}
PROOF_KINDS = {1: ["mcq", "short", "two_tier"], 2: ["two_tier", "short", "numeric", "mcq"],
               3: ["scenario", "two_tier", "numeric"], 4: ["critique", "scenario", "two_tier"],
               5: ["argue", "critique", "scenario"]}


def _problem_kinds(level: int, diagnostic: bool, proofs: bool) -> list[str]:
    if diagnostic:
        return ["mcq", "two_tier", "numeric"] if proofs else ["mcq", "numeric", "two_tier"]
    kinds = PROOF_KINDS if proofs else PROBLEM_KINDS
    return list(kinds.get(level, kinds[5]))


def _kinds_for(track_id: str, level: int, diagnostic: bool, lab: str | None) -> list[str]:
    paper = subjects.paper_tracks().get(track_id)
    if paper is not None and paper["style"] == "problems":
        return _problem_kinds(level, diagnostic, paper["practice"] == "proofs")
    if paper is not None:
        return _theory_kinds(level, diagnostic, paper["practice"] == "numbers")
    code = track_id in CODE_TRACKS
    if diagnostic:
        # Quick, auto-graded kinds keep the diagnostic fast and cheap.
        if code and level >= 2:
            return ["predict_output", "mcq"]
        if track_id in MATHS_TRACKS:
            return ["mcq", "numeric", "two_tier"]
        if track_id == "ml":
            return ["mcq", "numeric", "short"]
        return ["mcq", "short"]
    if lab == "debug" and track_id in CODE_TRACKS:
        # Debugging is learned by doing it (Michaeli & Romeike, 2019): a package with a failing test,
        # the real traceback, a fix the tests check and a root cause in words.
        return {1: ["mcq", "predict_output", "short"], 2: ["debug", "fix", "predict_output", "short"],
                3: ["debug", "fix", "scenario"], 4: ["debug", "scenario", "review_diff"]}.get(level, ["design"])
    if lab == "debug":
        # Incidents: logs to search with the shell (log forensics), then a blameless postmortem.
        kinds = {1: ["mcq", "short"], 2: ["shell", "short", "mcq"], 3: ["shell", "scenario", "short"],
                 4: ["design", "scenario", "mcq"]}.get(level, ["design"])
        return kinds if shell_runner.available() else [k for k in kinds if k != "shell"]
    if lab == "security":
        # Security is learned by attacking and fixing: code with a hole an exploit test proves, to
        # make safe while its functional tests keep passing (the security lab); one file at L2, a
        # small package from L3, then trade-offs in words.
        return {1: ["mcq", "two_tier", "short"], 2: ["fix", "short", "two_tier"],
                3: ["fix", "debug", "scenario", "review_diff"], 4: ["scenario", "review_diff", "mcq"]}.get(level, ["design"])
    if lab == "torch":
        # PyTorch is learned by training a tiny model for real, on one CPU. Without the optional
        # extra installed there is nothing to run, so the same ideas are asked as numbers.
        from swe_tutor.capabilities import torch_installed

        kinds = {1: ["mcq", "numeric", "short"], 2: ["code", "numeric", "short"],
                 3: ["code", "numeric", "scenario"], 4: ["scenario", "numeric", "review_diff"]}.get(level, ["design"])
        return [k for k in kinds if k != "code" or torch_installed()]
    if track_id == "ml":
        # The models themselves, from scratch in NumPy (Xie, Loksa and Ko: read, then write a
        # little). Torch stays on the torch lab. Distributed training is numbers and one-process
        # simulations: the request forbids real workers.
        return {1: ["mcq", "numeric", "short"], 2: ["code", "numeric", "predict_output", "short"],
                3: ["code", "numeric", "scenario"], 4: ["scenario", "numeric", "review_diff"],
                5: ["design"]}.get(level, ["design"])
    if lab == "sql" and level <= 3:
        # SQL is learned by writing queries that run: one query on a throwaway database, marked on
        # its result (runner/sql_runner.py), recall first at L1.
        return {1: ["mcq", "sql", "short"], 2: ["sql", "two_tier", "short", "mcq"], 3: ["sql", "scenario", "short"]}[level]
    if track_id.startswith(REPO_TRACK_PREFIX):
        # A codebase you study (engine/codebase.py): where things are and the path a request takes
        # through them, then why they're built that way, then trade-offs and changes. Its
        # questions all come from its bank, written outside the app (engine/repo_import.py).
        return {1: ["mcq", "locate", "two_tier", "short"], 2: ["two_tier", "trace", "locate", "short", "mcq"],
                3: ["trace", "locate", "impact", "planted_bug", "change", "scenario", "two_tier", "short"],
                4: ["scenario", "review_diff", "change", "impact", "planted_bug", "two_tier", "short"]}.get(
            level, ["design", "scenario", "review_diff"])
    if is_drill_track(track_id):
        # Interview technique (engine/ladder.py): what a section of an answer is for and what a good
        # one holds, then doing one on a small case. Always in words, never code to run.
        return {1: ["mcq", "two_tier", "short"], 2: ["two_tier", "short", "mcq"]}.get(level, ["short", "scenario"])
    if track_id in MATHS_TRACKS:
        # Maths is quizzed by doing: numbers and expressions to produce, and which-and-why choices
        # for interpretation, never prose explanations. Conceptual knowledge needn't be put into
        # words (Rittle-Johnson & Schneider, 2015), and an essay graded on its wording measures
        # writing: written maths answers took much longer and were right much less often than
        # multiple choice on the same topics.
        return {1: ["mcq", "numeric"], 2: ["numeric", "two_tier", "mcq"], 3: ["numeric", "code", "two_tier"],
                4: ["scenario", "numeric", "two_tier"]}.get(level, ["design"])
    if track_id in AGENT_TRACKS:
        # Working with models is learned by doing it: prompts judged by what they make a model do
        # (Prompt Problems: Denny et al., 2024), specs judged by whether an agent's code passes
        # the tests, and agent-written code to review and fix.
        return {1: ["mcq", "two_tier"], 2: ["two_tier", "prompt", "mcq"],
                3: ["prompt", "delegate", "review_diff", "fix", "scenario"],
                4: ["scenario", "prompt", "delegate", "two_tier"]}.get(level, ["design"])
    if track_id in SHELL_TRACKS:
        # Shell skills are learned by doing them: tasks run in a throwaway, sandboxed folder. With no
        # bash to run them in (Windows without Git Bash), the other kinds still teach the topic.
        kinds = {1: ["mcq", "predict_output", "short"], 2: ["shell", "predict_output", "short", "mcq"],
                 3: ["shell", "scenario", "short"], 4: ["scenario", "mcq"]}.get(level, ["design"])
        return kinds if shell_runner.available() else [k for k in kinds if k != "shell"]
    # Programming is learned reading before writing: tracing code, then putting given lines in
    # order, then writing it (Xie, Loksa & Ko, 2019). So code tracks trace from L1 and write small
    # functions from L2, rather than mostly recognising answers.
    if level == 1:
        return ["predict_output", "mcq", "short"] if code else ["mcq", "short"]
    # Modifying working code bridges reading and writing it (PRIMM: Sentance et al., 2019), and
    # fixing a planted bug practises debugging, which novices rarely learn on their own.
    if level == 2:
        return ["parsons", "modify", "predict_output", "fix", "code", "short"] if code else ["short", "mcq"]
    if level == 3:
        if code:
            # Delegating to an agent comes only here, once the level below was learned by hand,
            # and is followed by a change you make yourself (session._change_it_yourself).
            return ["code", "modify", "fix", "parsons", "predict_output", "delegate"]
        if track_id == "ai-eng":  # building on models: prompts judged by what they do
            return ["scenario", "prompt", "review_diff", "short", "mcq"]
        return ["scenario", "review_diff", "short", "mcq"] if track_id in REVIEW_TRACKS else ["scenario", "short", "mcq"]
    if level == 4:
        return ["scenario", "numeric", "review_diff", "mcq"] if track_id in REVIEW_TRACKS else ["scenario", "mcq"]
    return ["design"]


# Kinds answered in a couple of minutes. Reviews check recall: practice tests beat restudying
# whatever their format, and a mix of multiple choice and short answers works best (Adesope et
# al., 2017); long scenario or design write-ups belong in practice, not in every review.
QUICK_KINDS = ("mcq", "short", "predict_output", "parsons", "numeric", "two_tier", "locate", "trace", "contrast")


def quick_kinds(kinds: list[str]) -> list[str]:
    return [k for k in kinds if k in QUICK_KINDS] or ["short", "mcq"]


# ---------------------------------------------------------------- phone reviews

# On the phone, away from a computer: multiple choice and one- or two-sentence answers about
# ideas, never code to read or write, nothing to calculate.
PHONE_KINDS = ("mcq", "two_tier", "short")
# A concept question is good evidence of recall and understanding, weak evidence of applying a
# skill. So hands-on tracks (code, the shell, maths) are reviewed on the phone up to L2 only, and
# the rest up to L4; deeper reviews wait for the Mac.
PHONE_SHALLOW_TRACKS = CODE_TRACKS | SHELL_TRACKS | {"codebase", "ml"}
PHONE_MAX_RUBRIC = 2
PHONE_RULES = """These questions are answered on a phone, away from a computer:
- Ask about ideas: what something is, why it's used, when to choose it, how two things differ, what goes wrong.
  No code blocks, and no code to read, trace, predict, write or put in order. A command, function or keyword
  may be named in backticks (at most two short ones).
- Nothing to calculate or work out on paper. For maths, ask what a concept means, when it applies, or how to
  read a result: never arithmetic, algebra or a matrix.
- short: answerable in one or two sentences, with a rubric of one or two points.
- mcq and two_tier: the question under 400 characters; each option a short phrase or sentence (under 120
  characters), so it fits a phone screen."""
_CODE_BLOCK = re.compile(r"```|<pre|\$\$|\\begin|pmatrix")
_INLINE_CODE = re.compile(r"`([^`]*)`")


def phone_eligible(track_id: str, level: int) -> bool:
    if track_id.startswith(REPO_TRACK_PREFIX):
        return False  # codebases you study stay on the Mac (their code may be private)
    if is_drill_track(track_id):
        return False  # interview technique is taught only in drills, which stay on the Mac
    return level <= 2 or (level <= 4 and track_id not in PHONE_SHALLOW_TRACKS and not subjects.is_maths(track_id))


def phone_kinds(track_id: str, level: int) -> list[str]:
    """The kinds a phone review of (track, level) is asked in: the review's own phone-friendly
    kinds first. Maths is never prose (kinds_for), so it stays multiple choice."""
    kinds = [k for k in kinds_for_step(track_id, "review", level) if k in PHONE_KINDS]
    extra = ["mcq", "two_tier"] if subjects.is_maths(track_id) else ["mcq", "short"]
    kinds += [k for k in extra if k not in kinds]
    return [k for k in kinds if k != "short"] if subjects.is_maths(track_id) else kinds


def phone_fit(item: Item, track_id: str) -> bool:
    """Can this question be answered well on a phone? Questions written for the phone always can;
    others only when they have no code or maths to read, short options and a small rubric.
    Maths only ever as questions written for the phone (the rest are mostly calculations)."""
    if item.kind not in PHONE_KINDS:
        return False
    d = item.data or {}
    if d.get("open_book"):
        return False  # its reference card goes beside it, and there's no room on a phone
    if d.get("format") == "phone":
        return True
    if subjects.is_maths(track_id):
        return False
    texts = [item.prompt, *(d.get("choices") or []), *(d.get("reasons") or [])]
    if any(_CODE_BLOCK.search(t or "") for t in texts):
        return False
    spans = [m for t in texts for m in _INLINE_CODE.findall(t or "")]
    if len(_INLINE_CODE.findall(item.prompt or "")) > 2 or any(len(m) > 25 for m in spans):
        return False
    if len(item.prompt or "") > 500 or any(len(c) > 140 for c in d.get("choices") or []) \
            or any(len(r) > 160 for r in d.get("reasons") or []):
        return False
    if item.kind == "short":
        from swe_tutor.llm.grade import is_optional

        required = [r for r in d.get("rubric") or [] if not is_optional(r)]
        return 0 < len(required) <= PHONE_MAX_RUBRIC and len(d.get("reference_answer") or "") <= 300
    return True


def kinds_for_step(track_id: str, step_type: str, level: int, lab: str | None = None) -> list[str]:
    """The question kinds a session step can be served with."""
    if step_type == "diagnostic":
        return kinds_for(track_id, level, diagnostic=True)
    kinds = kinds_for(track_id, level, lab=lab)
    if step_type in ("review", "recall", "retest"):
        return quick_kinds(kinds)
    if step_type == "pretest":
        # Before the lesson: a quick question to think about, not a program to write.
        return [k for k in ("mcq", "short") if k in kinds] or ["mcq"]
    if step_type == "try_first":
        # A try-first question should be answerable by reasoning, not a full program.
        kinds = [k for k in kinds if k not in ("code", "shell", "sql", "debug")] or kinds
    return kinds


# ---------------------------------------------------------------- validation


# Multiple choice: the writer tends to put the right answer first and make it the longest option
# (on this app's first 91 questions: first in 68%, longest in 82%), so a question could be
# answered without knowing the material. Options are shuffled when a question is saved, which
# breaks any explanation that names options by position, and a right answer much longer than
# every distractor gives itself away.
POSITIONAL = re.compile(
    r"\b(?:[Oo]ption|[Cc]hoice|[Aa]nswer)s?\s+\(?[A-E1-5]\b(?!')"
    r"|(?<![A-Za-z_])\([A-E]\)"
    r"|\b(?:[Ff]irst|[Ss]econd|[Tt]hird|[Ff]ourth|[Ff]ifth|[Ll]ast)\s+(?:option|choice|answer)s?\b"
)
MAX_ANSWER_LENGTH_RATIO = 1.5


def mcq_cue(choices: list[str], answer_index: int, explanation: str) -> str:
    """Why a multiple-choice question would give its answer away ('' if it doesn't)."""
    if POSITIONAL.search(explanation):
        return "names options by position"
    others = [len(c) for i, c in enumerate(choices) if i != answer_index]
    if others and len(choices[answer_index]) > MAX_ANSWER_LENGTH_RATIO * max(others):
        return "answer much longer than the other options"
    return ""


def shuffle_choices(choices: list[str], answer_index: int, rng: random.Random | None = None) -> tuple[list[str], int]:
    order = list(range(len(choices)))
    (rng or random).shuffle(order)
    return [choices[i] for i in order], order.index(answer_index)


# A prompt problem is kept only if its reference prompt actually works when run.
PROMPT_REFERENCE_PASS = 0.9


def _valid_prompt_problem(g: GeneratedItem, topic: str | None) -> bool:
    visible = [c for c in g.cases if c.visible]
    hidden = [c for c in g.cases if not c.visible]
    if g.check not in prompt_runner.CHECKS or not g.reference_answer.strip() or not 1 <= len(visible) <= 3 or len(hidden) < 5:
        return False
    if g.check == "label" and len({prompt_runner._clean_label(c.expected) for c in hidden}) < 2:
        return False  # one label for every case: any prompt that says it would pass
    results = prompt_runner.run_cases(g.reference_answer, [c.model_dump() for c in g.cases], g.check, topic)
    passed = sum(r.passed for r in results) / len(results)
    if passed < PROMPT_REFERENCE_PASS:
        log.info("dropping prompt problem: its reference prompt passed %.0f%% of cases", passed * 100)
        return False
    return True


# Every new multiple-choice question is answered blind by a second model before it's kept
# (tests switch this off; their questions have no real answers).
CHECK_KEYS = True


def check_key(g: GeneratedItem, topic: str | None) -> bool:
    """Whether a model answering the question from scratch, without its key, picks the keyed
    option (and reason). Writers working fast can work a problem out right in the explanation
    and still key the wrong option (`cd ../..` from /home/lee/data/raw keyed as /home/lee/data),
    or write a question none of whose options is right. If the check can't run, the question is
    kept: mechanical checks still apply, and it's logged."""
    letters = "ABCDEFGH"
    text = [g.prompt, "", "Options:", *(f"{letters[i]}. {c}" for i, c in enumerate(g.choices))]
    if g.kind == "two_tier":
        text += ["", "Reasons:", *(f"{letters[i]}. {r}" for i, r in enumerate(g.reasons))]

    def agrees(got: KeyCheck) -> bool:
        right = got.answer.strip().upper()[:1] == letters[g.answer_index]
        if g.kind == "two_tier":
            right = right and got.reason.strip().upper()[:1] == letters[g.reason_index]
        return right

    try:
        got = llm.structured("check_key", prompts.KEY_CHECKER, "\n".join(text), KeyCheck, max_tokens=4000, topic=topic)
    except LLMError as e:
        log.warning("couldn't check a question's answer key (%s); keeping it", e)
        return True
    right = agrees(got)
    if not right and llm._config("check_key_confirm")[0] != llm._config("check_key")[0]:
        # The fast checker disagrees: a stronger model answers it blind too before the question goes
        # (if that can't run, the fast one's answer stands).
        try:
            got = llm.structured("check_key_confirm", prompts.KEY_CHECKER, "\n".join(text), KeyCheck,
                                 max_tokens=4000, topic=topic)
            right = agrees(got)
        except LLMError as e:
            log.warning("couldn't confirm a question's answer key (%s)", e)
    if not right:
        log.info("dropping %s: answered blind as %s/%s, keyed %s", g.kind, got.answer, got.reason, letters[g.answer_index])
    return right


SQL_MAX_ROWS = 30  # an expected result small enough to read beside yours
DEBUG_MAX_FILES = 4
DEBUG_TRACEBACK_CHARS = 4000


def exploit_problem(before: code_runner.TestResult) -> str:
    """Why a security question's tests don't show an attack to stop ('' when they do): it needs
    functional tests and exploit tests, the starting code passing every functional one and failing
    an exploit one. (That the fix passes them all is checked like any fix.)"""
    attacks = before.attacks
    if not attacks or len(attacks) == len(before.cases):
        return "it needs both functional and exploit tests"
    if any(not c.passed for c in before.cases if c not in attacks):
        return "the starting code already fails a functional test"
    if all(c.passed for c in attacks):
        return "the attack doesn't work on the starting code"
    return ""


def validate_item(g: GeneratedItem, offline: bool = False, exploit: bool = False,
                  language: str = "python", rubric: bool = True, level: int = 0,
                  topic: str | None = None) -> GeneratedItem | None:
    """Check an item mechanically; fix what can be fixed, drop what can't. offline: no model
    calls (questions written outside the app, engine/interview_import.py): multiple-choice keys
    aren't answered blind again, and a delegate task's agent isn't run; code is still run.
    exploit: a security lab fix or debug question, whose tests must show the attack (`exploit_problem`).
    rubric: check that a written question asks for every point it marks (llm/quality.py); interview
    questions don't, leaving things unsaid on purpose. level: the depth it's for. topic: the id of the
    one it's for, whose subject its checks count towards (tests/test_call_subjects.py)."""
    if not g.prompt.strip():
        return None
    if g.kind == "mcq":
        if len(g.choices) < 2 or not 0 <= g.answer_index < len(g.choices):
            return None
        cue = mcq_cue(g.choices, g.answer_index, f"{g.explanation}\n{g.reference_answer}")
        if cue:
            log.info("dropping multiple-choice question that gives its answer away (%s)", cue)
            return None
        g.choices, g.answer_index = shuffle_choices(g.choices, g.answer_index)
        if CHECK_KEYS and not offline and not check_key(g, topic):
            return None
    elif g.kind == "prompt":
        if not _valid_prompt_problem(g, topic):
            return None
    elif g.kind == "delegate":
        if not (g.tests.strip() and g.reference_answer.strip()):
            return None
        if offline:
            return g
        try:
            code = prompt_runner.implement(g.reference_answer, topic)
            # The task only teaches specifying if the question alone isn't enough: an agent given
            # just the question (no spec) must miss something the tests check.
            naive = prompt_runner.implement(g.prompt, topic)
        except LLMError:
            return None
        result = run_tests(code, g.tests)
        if result.total == 0 or result.passed != result.total:
            log.info("dropping delegate item: an agent given the reference spec passed %s/%s", result.passed, result.total)
            return None
        unspecified = run_tests(naive, g.tests)
        if unspecified.total and unspecified.passed == unspecified.total:
            log.info("dropping delegate item: an agent given only the question already passes every test")
            return None
    elif g.kind == "two_tier":
        if len(g.choices) < 2 or not 0 <= g.answer_index < len(g.choices):
            return None
        if not 2 <= len(g.reasons) <= 5 or not 0 <= g.reason_index < len(g.reasons):
            return None
        text = f"{g.explanation}\n{g.reference_answer}"
        cue = mcq_cue(g.choices, g.answer_index, text) or mcq_cue(g.reasons, g.reason_index, text)
        if cue:
            log.info("dropping which-and-why question that gives its answer away (%s)", cue)
            return None
        g.choices, g.answer_index = shuffle_choices(g.choices, g.answer_index)
        g.reasons, g.reason_index = shuffle_choices(g.reasons, g.reason_index)
        if CHECK_KEYS and not offline and not check_key(g, topic):
            return None
    elif g.kind == "predict_output":
        script = extract_code(g.prompt, "bash")
        if script:  # a question about the shell: run it in the sandbox
            result = shell_runner.run_script(script)
        else:
            code = extract_code(g.prompt, language)
            if not code:
                return None
            result = run_code(code, language, timeout=5)
        if result.returncode != 0 or result.timed_out:
            return None
        # The real output is the answer. A writer who expected another either asked about something
        # else than running this block (importing it, say) or explains it wrongly: not kept.
        if g.expected_output.strip() and g.expected_output.split() != result.stdout.split():
            log.info("dropping output question: its code prints %r, its writer expected %r",
                     result.stdout[:200], g.expected_output[:200])
            return None
        g.expected_output = result.stdout
    elif g.kind == "parsons":
        g.parsons_lines = code_runner.without_blank_lines(g.parsons_lines)
        if len(g.parsons_lines) < 3:
            return None
        if language == "javascript":
            if not node_runner.syntax_ok("\n".join(g.parsons_lines)):
                return None
        else:
            try:
                compile("\n".join(g.parsons_lines), "<parsons>", "exec")
            except SyntaxError:
                return None
    elif g.kind == "code":
        if not g.tests.strip() or not g.reference_answer.strip():
            return None
        result = run_tests(g.reference_answer, g.tests, language=language)
        if result.total == 0 or result.passed != result.total:
            log.info("dropping code item whose reference solution fails its tests: %s", result.error or result.output[:300])
            return None
    elif g.kind in ("modify", "fix"):
        if not (g.tests.strip() and g.reference_answer.strip() and g.starter_code.strip()):
            return None
        fixed = run_tests(g.reference_answer, g.tests, language=language)
        before = run_tests(g.starter_code, g.tests, language=language)
        # The finished program passes; the starting one must not (or there's nothing to do).
        if fixed.total == 0 or fixed.passed != fixed.total or before.passed >= before.total:
            log.info("dropping %s item: reference %s/%s, starting code %s/%s", g.kind, fixed.passed, fixed.total,
                     before.passed, before.total)
            return None
        if exploit and g.kind == "fix" and (problem := exploit_problem(before)):
            log.info("dropping security fix: %s", problem)
            return None
    elif g.kind == "shell":
        if not (g.tests.strip() and g.reference_answer.strip()):
            return None
        if not shell_runner.run_task(g.starter_code, g.reference_answer, g.tests).passed:
            return None
        if shell_runner.run_task(g.starter_code, "", g.tests).passed:
            return None  # already done before any command
    elif g.kind == "sql":
        if not (g.starter_code.strip() and g.reference_answer.strip()):
            return None
        if problem := sql_runner.reference_problem(g.reference_answer):
            log.info("dropping sql question: %s", problem)
            return None
        ref = sql_runner.run_query(g.starter_code, g.reference_answer)
        if ref.setup_error or ref.error or ref.truncated or not 1 <= len(ref.rows) <= SQL_MAX_ROWS:
            log.info("dropping sql question: %s", ref.setup_error or ref.error or f"{len(ref.rows)} rows")
            return None
        again = sql_runner.run_query(g.starter_code, g.reference_answer)
        if not sql_runner.compare(ref.as_dict(), again, ordered=True).same:
            return None  # the same query gave two answers
        # The answer is the reference's result, worked out now: marking compares with it.
        g.expected_output = json.dumps({"columns": ref.columns, "rows": ref.rows,
                                        "ordered": sql_runner.sorts(g.reference_answer)})
    elif g.kind == "debug":
        files = {f.path: f.content for f in g.files}
        fixes = {f.path: f.content for f in g.reference_files}
        if not (2 <= len(files) <= DEBUG_MAX_FILES and fixes and g.tests.strip() and g.rubric):
            return None
        if not all(code_runner.safe_path(p) and p.endswith(".py") for p in files) or not set(fixes) <= set(files):
            return None
        broken = code_runner.run_project(files, g.tests)
        fixed = code_runner.run_project({**files, **fixes}, g.tests)
        if broken.total == 0 or broken.passed == broken.total or fixed.total == 0 or fixed.passed != fixed.total:
            log.info("dropping debug question: before %s/%s, fixed %s/%s", broken.passed, broken.total,
                     fixed.passed, fixed.total)
            return None
        if exploit and (problem := exploit_problem(broken)):
            log.info("dropping security debug question: %s", problem)
            return None
        # What the learner starts from: the real failing run, not one the writer imagined.
        g.expected_output = broken.output[-DEBUG_TRACEBACK_CHARS:]
    elif g.kind == "numeric":
        if numeric.parse_answer(g.expected_output) is None:
            return None
        if numeric.worked_answer_disagrees(g.expected_output, g.reference_answer) is not None:
            log.info("dropping numeric item: answer %s disagrees with its worked solution", g.expected_output)
            return None
        g.tolerance = g.tolerance if 0 < g.tolerance <= 1 else numeric.DEFAULT_TOLERANCE
    elif g.kind == "review_diff":
        if not g.rubric or "```diff" not in g.prompt:
            return None
    elif g.kind in ("short", "scenario", "design", "critique", "argue"):
        if not g.rubric:
            return None
        if rubric and not offline:
            return quality.fair_item(g, level, topic)
    elif g.kind == "contrast":
        labels, cases = g.choices, g.contrast_cases
        if not 2 <= len(labels) <= 3 or not 3 <= len(cases) <= 5:
            return None
        if any(not 0 <= c.answer_index < len(labels) or not c.text.strip() for c in cases):
            return None
        if {c.answer_index for c in cases} != set(range(len(labels))):
            return None  # every idea needs a situation, or one answer fits all
        for c in cases:
            words = set(re.findall(r"[a-z0-9]+", c.text.lower()))
            if any(set(re.findall(r"[a-z0-9]+", label.lower())) <= words for label in labels):
                log.info("dropping contrast question: a situation names its answer (%s)", c.text[:60])
                return None
    return g


def _to_row(topic_id: str, level: int, g: GeneratedItem, model: str, language: str = "python") -> Item:
    data = {
        "choices": g.choices,
        "answer_index": g.answer_index,
        "reasons": g.reasons,
        "reason_index": g.reason_index,
        "expected_output": g.expected_output,
        "lines": g.parsons_lines,
        "starter_code": g.starter_code,
        "tests": g.tests,
        "reference_answer": g.reference_answer,
        "rubric": g.rubric,
        "explanation": g.explanation,
        "tolerance": g.tolerance,
        "cases": [c.model_dump() for c in g.cases],
        "check": g.check,
        "contrast_cases": [c.model_dump() for c in g.contrast_cases],
        "files": {f.path: f.content for f in g.files},
        "reference_files": {f.path: f.content for f in g.reference_files},
        "concepts": [{**c.model_dump(), "phrase": usable_phrase(c.phrase, g.prompt)} for c in g.concepts],
        "key_concept": g.key_concept.strip(),
    }
    if g._rubric_checked:
        data["rubric_checked"] = quality.RULES
    if g._marked_on:
        data["marked_on"] = g._marked_on
    if language != "python":  # Python is the default: older questions don't say
        data["language"] = language
    return Item(topic_id=topic_id, level=level, kind=g.kind, prompt=g.prompt, data=data,
                difficulty=max(1, min(3, g.difficulty)), model=model)


# ---------------------------------------------------------------- items


MAX_SOURCE_CHARS = 40_000


def source_files(topic: Topic) -> str:
    """The repo files a codebase-reading topic teaches from, as fenced blocks."""
    from swe_tutor.config import PROJECT_ROOT

    if topic.track_id.startswith(REPO_TRACK_PREFIX):
        return ""  # a codebase's files are in its own folder, and its questions come from its bank
    parts, total = [], 0
    for rel in topic.files or []:
        path = (PROJECT_ROOT / rel).resolve()
        if PROJECT_ROOT not in path.parents or not path.is_file():
            continue
        text = path.read_text(errors="replace", encoding="utf-8")
        room = MAX_SOURCE_CHARS - total
        if room <= 0:
            break
        if len(text) > room:
            text = text[:room] + "\n# ... (truncated)"
        lang = {".py": "python", ".ts": "ts", ".tsx": "tsx", ".md": "markdown", ".yaml": "yaml"}.get(path.suffix, "")
        parts.append(f"=== {rel} ===\n```{lang}\n{text}\n```")
        total += len(text)
    return "\n\n".join(parts)


def _topic_context(graph: Graph, topic: Topic, level: int, edges: dict[str, int]) -> str:
    track = graph.tracks[topic.track_id]
    known_prereqs = [graph.topics[e.prereq_id].name for e in graph.prereqs.get(topic.id, [])
                     if edges.get(e.prereq_id, 0) >= 1]
    context = (
        f"Track: {track.name}\n"
        f"Topic: {topic.name} ({topic.id})\n"
        f"Summary: {topic.summary}\n"
        f"Key concepts: {', '.join(topic.key_concepts) or '-'}\n"
        f"Target depth level: L{level} - {topic.levels.get(str(level), '')}\n"
        f"Prerequisites the learner has: {', '.join(known_prereqs) or 'none recorded yet'}"
    )
    language = languages.context(graph, topic.id, edges)
    if language:
        context += "\n" + language
    code = source_files(topic)
    if code:
        context += (
            "\n\nThis topic is a guided reading of the learner's own tutor app. Teach from, and ask about, this real "
            "code: quote specific functions, ask why a design choice was made and what would change at scale. "
            "Code questions must still be self-contained (they can't import the app).\n\n" + code
        )
    return context


def item_request(db: Session, graph: Graph, edges: dict[str, int], topic_id: str, level: int,
                 kinds: list[str], n: int, phone: bool = False, concepts: list[str] | None = None) -> str:
    """The prompt asking for `n` new questions (the system prompt is prompts.ITEM_WRITER). concepts:
    the key concepts they're needed on (the level waits for a right answer on each)."""
    topic = graph.topics[topic_id]
    existing = db.scalars(
        select(Item.prompt).where(Item.topic_id == topic_id, Item.level == level, Item.application_id.is_(None))
        .order_by(Item.created_at.desc()).limit(MAX_AVOID)
    ).all()
    avoid = "\n".join(f"- {' '.join(p.split())[:140]}" for p in existing) or "- (none yet)"
    asked = concepts_asked(db, topic_id, level)
    coverage = ""
    if topic.key_concepts:
        coverage = (
            "\n\nKey concepts, with how many questions on each the learner has answered at this level. Each "
            "question tests one of them (set key_concept to it, copied exactly). Write about the least-asked "
            "ones first, and not two questions on the same one: a new situation on a concept they've had "
            "several times is the same question again.\n"
            + "\n".join(f"- {c}: {asked.get(c, 0)}" for c in sorted(topic.key_concepts, key=lambda c: asked.get(c, 0)))
        )
    if concepts:
        coverage += ("\n\nThe learner still has to show these, so write one question on each first, with key_concept "
                     "set to it: " + ", ".join(concepts[:n]) + ".")
    return (
        f"{_topic_context(graph, topic, level, edges)}\n\n"
        f"Write {n} questions. Allowed kinds, in order of preference: {', '.join(kinds)}. "
        f"Use the first kind for at least half of them.\n"
        f"Vary difficulty (1-3) within the level.\n\n"
        f"Questions already written for this topic and level. Their situations are used up: each new "
        f"question needs a different situation (a different command, example, numbers or context), not "
        f"a rewording of one below, and should test a part of the topic these cover least. The new "
        f"questions must differ from each other in the same way.\n{avoid}"
        + coverage
        + (f"\n\n{PHONE_RULES}" if phone else "")
        + _contrast_request(topic_id, kinds)
        + _lab_request(topic, kinds)
        + _theory_request(topic, kinds, level)
        + _problems_request(topic, kinds)
    )


# Theory subjects' own rules for questions, in the request so each subject's cached system prompt
# stays the same.
THEORY_ITEM_RULES = """This is a theory subject: there is nothing to run, so understanding is shown by using ideas
on new cases and weighing evidence.
- Use a fresh, concrete situation in most questions (a person, a study, an everyday scene), never the
  textbook's own example. Even at L1, about one question in three asks which idea explains a short new case
  rather than what a term means.
- At L1-L2 some questions may ask the learner to predict what a classic study found before saying why: a
  good guess is not needed, a reasoned one is.
- Name researchers and years only when the question is about who showed what. Never invent a study, a
  number or a quotation; when a finding is disputed or failed to replicate, say so rather than presenting it
  as settled.
- mcq distractors and two_tier reasons come from the misconceptions listed below when there are any, written
  as beliefs a reasonable person holds.
- short and scenario rubrics reward the idea in the learner's own words, never a particular term."""
CRITIQUE_RULES = """- critique: describe one plausible study in 4-7 sentences (who took part and how many, what was done or
  measured, the result) and end with a headline claim drawn from it. Ask whether the claim follows and why
  not, in a short paragraph. Build in 1-2 real problems (correlation read as cause, a confound, a small or
  unrepresentative sample, a measure that doesn't capture the idea, no control group, one study treated as
  settled) and say none of them. Rubric of 3-4 points: each problem and why it matters, and what would
  test the claim properly. reference_answer: about 120 words."""
NUMBERS_RULES = """- This track has calculations: about one question in three is numeric, working a quantity out from
  a short study's numbers (a mean, a correlation's direction and size, an effect size, a percentage), then
  saying in the explanation what the number means for the claim."""
ARGUE_RULES = """- argue: state a contested claim in the field and ask for a short argument (about 250 words) taking a
  position on it. Rubric of 4-5 points: a clear position; the strongest evidence for it, described
  accurately; the strongest evidence or objection against it and an answer to it; the limits of what is
  known; clear writing a reader could follow. Any defensible position earns full marks."""


PROBLEMS_ITEM_RULES = """This subject is learned by solving problems and building arguments, on paper. There is no code
in it: anything above about code, engineering or numpy doesn't apply here.
- Written answers are fine: short, scenario, critique and argue ask for reasoning in words and maths. mcq and
  two_tier test a definition's exact conditions, which result applies, or what goes wrong when a condition is
  dropped, never which formula looks familiar.
- Work every problem through yourself before writing it down, checking each step and every condition a result
  needs. Choose numbers that come out cleanly. State all assumptions (the domain, that a function is
  differentiable, that a matrix is square); never rely on the learner guessing one.
- State the conventions the answer depends on when textbooks differ (whether 0 is a natural number, which
  Fourier or inner-product convention).
- mcq distractors and two_tier reasons come from the misconceptions listed below when there are any, and from
  real slips (a lost sign, a forgotten condition, a swapped quantifier)."""
PROBLEMS_NUMERIC_RULES = """- numeric: one number or one expression, which the app checks by its value. Never ask for a set, an
  interval, a list, a vector, a matrix, an equation, true or false, or a value with a unit: ask for one entry,
  the number of solutions, the larger root, the dimension or the coefficient instead. For an expression say which
  variables to use. An antiderivative has a constant, so ask for a definite integral or fix the constant.
  expected_output is plain text a computer algebra system reads: 3/4, sqrt(2)/2, 2*x*exp(x^2)."""
PROBLEMS_SCENARIO_RULES = """- scenario: a problem to solve with the method shown, or a short claim to prove in 3-8 lines. Don't
  name the method when choosing it is part of the skill. Rubric of 2-3 points: the right method or idea and why it
  applies, the key step, the conclusion. Any correct route earns full marks, and the points are worded so it can."""
PROBLEMS_CRITIQUE_RULES = """- critique: give a claim with a short argument for it (4-8 numbered lines) that contains exactly one
  real error: a condition not checked, a division by something that may be zero, the converse used, a swapped
  quantifier, limits exchanged without reason, a case missed. Ask whether the argument is right, where it first
  goes wrong and why. The claim itself may be true or false: ask which, and the rubric covers it. Never hint that
  there's an error in a particular line. Rubric of 2-3 points. reference_answer: about 100 words."""
PROBLEMS_ARGUE_RULES = """- argue: state one result to prove (or a claim to prove or disprove) that a careful student can settle in
  about 15 minutes from what the topic gives them, and say what may be assumed. Rubric of 3-5 points: a sound
  strategy, each essential step justified, the conditions used where they're needed, a clear conclusion. Any
  correct proof earns full marks, so no point names one route. reference_answer: a complete proof."""


def _wrong_ideas(topic: Topic) -> list[str]:
    from swe_tutor.curriculum import misbeliefs

    wrong = misbeliefs.for_topic(topic.id)
    if not wrong:
        return []
    return ["Misconceptions people hold about this topic (use them for distractors and reasons):\n"
            + "\n".join(f"- {m.belief} (in fact: {m.correct})" for m in wrong)]


def _problems_request(topic: Topic, kinds: list[str]) -> str:
    """A problems subject's rules for its questions, and its misconceptions on this topic."""
    if topic.track_id not in subjects.problem_tracks():
        return ""
    rules = {"numeric": PROBLEMS_NUMERIC_RULES, "scenario": PROBLEMS_SCENARIO_RULES,
             "critique": PROBLEMS_CRITIQUE_RULES, "argue": PROBLEMS_ARGUE_RULES}
    return "\n\n" + "\n".join([PROBLEMS_ITEM_RULES, *(r for k, r in rules.items() if k in kinds), *_wrong_ideas(topic)])


def _theory_request(topic: Topic, kinds: list[str], level: int) -> str:
    """A theory subject's rules for its questions, and its misconceptions on this topic."""
    track_id = topic.track_id
    if track_id not in subjects.theory_tracks():
        return ""
    parts = [THEORY_ITEM_RULES]
    if "numeric" in kinds:
        parts.append(NUMBERS_RULES)
    if "critique" in kinds:
        parts.append(CRITIQUE_RULES)
    if "argue" in kinds:
        parts.append(ARGUE_RULES)
    parts += _wrong_ideas(topic)
    return "\n\n" + "\n".join(parts)


GIT_RULES = """This is a git topic: its shell tasks are done in a real repository.
- starter_code builds the repository: `git init -q`, then commits made with `git commit -qm`, each with
  its own fixed GIT_AUTHOR_DATE and GIT_COMMITTER_DATE (for example
  `GIT_AUTHOR_DATE=2026-01-05T10:00:00 GIT_COMMITTER_DATE=2026-01-05T10:00:00 git commit -qm "..."`), branches made
  with `git switch -c`. The default branch is main.
- Tasks worth doing for real: staging part of a change by file, amending a commit, undoing with restore or
  revert, resolving a merge conflict (say what the merged file should contain), finding the commit that
  broke a check with `git bisect run`, rebasing a branch onto main, folding fixups in with
  `git rebase --autosquash` (with GIT_SEQUENCE_EDITOR=true), recovering a lost commit from `git reflog`.
- No editor or prompt can be answered: never `git rebase -i` without GIT_SEQUENCE_EDITOR, never `add -p`,
  never a commit without -m, never a remote or the network.
- tests checks the repository itself (git log, git rev-parse, git status --porcelain, git show), not
  the text the commands printed."""

LOG_RULES = """This is an incidents topic: its shell tasks are log forensics. starter_code writes realistic
logs (an access log, an app log with timestamps and request ids, 40-200 lines made with a loop or a
heredoc) holding one incident: an error spike, a slow endpoint, one bad deploy, one noisy client. The
task asks a question the logs answer (which endpoint, when it started, which request id, how many
5xx) and says exactly what to write where (e.g. the answer alone in answer.txt). tests checks that file.
The reference answer uses grep, awk, sort, uniq, cut or jq."""

POSTMORTEM_RULES = """This is an incidents topic: its design questions are blameless postmortems. Give the
incident's facts (alerts, a timeline of what was seen and done, the impact) and ask for the postmortem.
rubric: a timeline, the impact in user terms, the root cause and the contributing factors (process
and tooling, never a person to blame), detection and response, and 2-4 action items each with an owner
role and a way to tell it worked."""


SECURITY_RULES = """This is a security lab topic: its fix and debug questions are an attack to stop, run for real
with the network off.
- tests holds two sorts of test. Functional tests (test_...) check what the code is for, with ordinary input;
  the starting code passes them all. Exploit tests (named test_exploit_...) each try one attack and assert it
  fails (no other user's rows, no file outside the folder, no request to an internal address, no tool call the
  user didn't ask for); on the starting code at least one fails. The fixed code passes every test. Questions
  that don't behave like this are thrown away.
- Everything is local and repeatable: SQL on sqlite3 ":memory:"; files under pytest's tmp_path; shell commands
  through subprocess with harmless programs (echo, ls), the proof of injection a file the attack would create
  in the working folder. A URL fetcher takes its fetch function (and any DNS resolver) as a parameter, and the
  tests pass fakes that record what was asked: never the real network. An LLM feature calls a fake model, a
  small function in the code that obeys any instruction it finds in its input (say, it calls send_email when
  the text asks it to), so the exploit test shows injected text taking control.
- The fix is the standard defence for the topic: parameters or argument lists rather than escaping; resolving
  a path, then checking it's inside the folder; an allowlist of schemes and hosts, refusing private, loopback
  and link-local addresses; an ownership check on every object; hmac.compare_digest and the secrets module;
  output encoding; tools allowed per task, with untrusted text kept as data. A blocklist of bad strings must
  not pass: include a variant of the attack that gets round the obvious filter.
- The prompt says what the code is for and the kind of attack to stop (a fix; its tests stay hidden) or what a
  tester reported (debug), never the line or the fix. rubric: what let the attack through and why the fix
  stops it (for debug, where it was too). reference_answer: the hole and the fix in a few sentences."""


ML_NUMPY_RULES = """This is a machine-learning topic, done from scratch. code questions use only the Python
standard library and numpy: one function or a short script, under 40 lines, no network, no GPU and
no torch. tests is pytest. numeric questions have one number or expression as the answer."""

ML_TORCH_RULES = """This is a PyTorch lab topic. code questions import torch and train or run a tiny model
on tensors the question builds itself (no downloads, no files to fetch). Use CPU only: never
.cuda() and never a device check that skips the test. One process, so never torch.distributed and
never multiprocessing. tests is pytest and finishes in a few seconds on CPU."""

ML_DISTRIBUTED_RULES = """Distributed training is asked as numbers and single-process simulations only:
a formula, an estimate, or one small Python function that simulates a step on plain numbers or
numpy. Never start worker processes, never torch.distributed, never a GPU."""


def _lab_request(topic: Topic, kinds: list[str]) -> str:
    """A lab topic's own rules for its hands-on kinds (in the request, so the cached system prompt
    stays the same)."""
    parts = []
    if topic.track_id == "ml" and topic.id == "ml-distributed-training":
        parts.append(ML_DISTRIBUTED_RULES)
    elif topic.lab == "torch" and "code" in kinds:
        parts.append(ML_TORCH_RULES)
    elif topic.track_id == "ml" and "code" in kinds:
        parts.append(ML_NUMPY_RULES)
    if topic.lab == "security" and {"fix", "debug"} & set(kinds):
        parts.append(SECURITY_RULES)
    if topic.lab == "git" and "shell" in kinds:
        parts.append(GIT_RULES)
    if topic.lab == "debug" and topic.track_id not in CODE_TRACKS:
        if "shell" in kinds:
            parts.append(LOG_RULES)
        if "design" in kinds:
            parts.append(POSTMORTEM_RULES)
    return "".join(f"\n\n{p}" for p in parts)


def _contrast_request(topic_id: str, kinds: list[str]) -> str:
    """For contrast questions: the ideas to tell apart (one pair per topic, curriculum/contrasts.yaml)."""
    from swe_tutor.curriculum import contrasts

    pair = contrasts.for_anchor(topic_id) if "contrast" in kinds else None
    if pair is None:
        return ""
    return (f"\n\nFor contrast questions, the labels to tell apart, in this order: {' | '.join(pair.labels)}. "
            f"Why people mix them up: {pair.confused}")


def store_items(db: Session, topic_id: str, level: int, kinds: list[str], batch: ItemBatch, model: str,
                phone: bool = False, track_id: str = "", retest_of: Item | None = None) -> list[Item]:
    """Validate Claude's questions and add the good ones to the bank. Phone questions are tagged
    (data.format) and kept only if they really fit a phone. retest_of: the question these re-test,
    whose key concept they share."""
    rows = []
    topic = db.get(Topic, topic_id)
    security = topic is not None and topic.lab == "security"
    language = languages.in_db(db, topic_id) or "python"
    for g in batch.items:
        if g.kind not in kinds:
            continue
        valid = validate_item(g, exploit=security, language=language, level=level, topic=topic_id)
        if valid is not None:
            row = _to_row(topic_id, level, valid, model, language)
            if phone:
                row.data = {**row.data, "format": "phone"}
                untagged = Item(kind=row.kind, prompt=row.prompt, data={**row.data, "format": None})
                if not phone_fit(untagged, "" if subjects.is_maths(track_id) else track_id):
                    log.info("dropped a phone question that doesn't fit a phone: %s", row.prompt[:80])
                    continue
            db.add(row)
            rows.append(row)
    if topic is not None and retest_of is not None:
        quality.inherit(rows, topic, retest_of)
    if topic is not None:
        quality.tag(rows, topic)
    open_book.tag(rows, track_id)
    db.flush()
    return rows


def generate_items(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    topic_id: str,
    level: int,
    kinds: list[str],
    n: int = 3,
    purpose: str = "generate_items",
    phone: bool = False,
    concepts: list[str] | None = None,
) -> list[Item]:
    """Write and store `n` questions, first on `concepts` (key concepts the level still needs). One no
    valid question comes out on is noted: after a few tries it stops holding the level back."""
    prompt = item_request(db, graph, edges, topic_id, level, kinds, n, phone=phone, concepts=concepts)
    batch = llm.structured(purpose, prompts.ITEM_WRITER, prompt, ItemBatch, topic=topic_id)
    rows = store_items(db, topic_id, level, kinds, batch, llm._config(purpose)[0], phone=phone,
                       track_id=graph.topics[topic_id].track_id)
    from swe_tutor.engine import mastery

    for concept in set((concepts or [])[:n]) - {r.data.get("key_concept") for r in rows}:
        mastery.not_written(db, topic_id, level, concept)
    return rows


# Existing questions shown to the writer, so it doesn't reuse their situations.
MAX_AVOID = 40
# A question sharing this much of its wording with one you've answered is the same situation
# reworded (e.g. `echo "a" > log.txt` twice vs `echo "first" > log.txt` twice): it counts as seen.
NEAR_DUPLICATE = 0.5
MAX_QUICK_RUBRIC = 3
_STOPWORDS = set(
    "a an the and or of to in on at is are be it its this that with for from as by you your what which how why when "
    "does do did can will would should into than then there their they them we our".split()
)


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9_~./-]+", text.lower()) if len(w) > 1 and w not in _STOPWORDS}


def similarity(a: set[str], b: set[str]) -> float:
    """Word overlap (Jaccard) of two questions' wording."""
    return len(a & b) / len(a | b) if a and b else 0.0


Bank = dict[tuple[str, int], tuple[list[Item], set[int]]]


# A session's preparation looks at every question of every step still ahead, after every step, and
# picking among them reads their wording and data: megabytes a session from the shared database
# (Supabase meters it). A question's wording doesn't change once written, so it's read once and kept
# here (as stored: a private codebase's placeholder is filled in each time). An edit through the ORM
# forgets that question; BANK_TEXT_FRESH_S passing forgets them all (for edits from elsewhere).
BANK_TEXT_FRESH_S = 3600
_bank_text: dict[int, tuple[str, Any]] = {}
_bank_text_since = [time.monotonic()]
_bank_text_lock = threading.Lock()


def forget_bank_text(ids: list[int] | None = None) -> None:
    with _bank_text_lock:
        if ids is None:
            _bank_text.clear()
            _bank_text_since[0] = time.monotonic()
        for i in ids or []:
            _bank_text.pop(i, None)


def _with_text(db: Session, items: list[Item]) -> None:
    """Fill in the questions' prompt and data (deferred in their query): kept, or read once."""
    from swe_tutor.db import private

    if time.monotonic() - _bank_text_since[0] > BANK_TEXT_FRESH_S:
        forget_bank_text()
    todo = [i for i in items if {"prompt", "data"} & inspect(i).unloaded]
    with _bank_text_lock:
        missing = [i.id for i in todo if i.id not in _bank_text]
    if missing:
        rows = {i: (p, d) for i, p, d in db.execute(select(Item.id, Item.prompt, Item.data).where(Item.id.in_(missing)))}
        with _bank_text_lock:
            _bank_text.update(rows)
    with _bank_text_lock:
        text = {i.id: _bank_text.get(i.id) for i in todo}
    for item in todo:
        if text[item.id] is None:
            continue  # gone since: its own load reads it
        prompt, data = text[item.id]
        set_committed_value(item, "prompt", prompt)
        set_committed_value(item, "data", copy.deepcopy(data))  # its own: an edit never reaches the kept one
        private.fill(item)


@event.listens_for(Session, "before_flush")
def _forget_edited(session: Session, _ctx, _instances) -> None:
    edited = [o.id for o in (*session.dirty, *session.deleted) if isinstance(o, Item) and o.id is not None]
    if edited:
        forget_bank_text(edited)
        session.info.setdefault("edited_items", []).extend(edited)


@event.listens_for(Session, "after_commit")
def _forget_committed(session: Session) -> None:
    if edited := session.info.pop("edited_items", None):
        forget_bank_text(edited)  # another request may have kept the old wording before the commit


def load_bank(db: Session, pairs: set[tuple[str, int]]) -> Bank:
    """The live questions for many (topic, level)s and which of them you've answered, in two
    queries (not two per level: on the shared database each query is a round trip)."""
    bank: Bank = {pair: ([], set()) for pair in pairs}
    if not pairs:
        return bank
    # Interview questions belong to their application's drills (engine/interview.py), not the bank.
    items = list(db.scalars(select(Item).where(tuple_(Item.topic_id, Item.level).in_(list(pairs)),
                                               Item.retired.is_(False), Item.application_id.is_(None))
                            .options(defer(Item.prompt), defer(Item.data))))
    _with_text(db, items)
    for i in items:
        bank[(i.topic_id, i.level)][0].append(i)
    by_id = {i.id: i for i in items}
    for item_id in db.scalars(select(Attempt.item_id).where(Attempt.item_id.in_(list(by_id)))):
        i = by_id[item_id]
        bank[(i.topic_id, i.level)][1].add(item_id)
    return bank


def concepts_asked(db: Session, topic_id: str, level: int) -> Counter:
    """How many answered questions at (topic, level) tested each key concept."""
    return Counter(c for c in db.scalars(
        select(Item.data["key_concept"].as_string()).join(Attempt, Attempt.item_id == Item.id)
        .where(Item.topic_id == topic_id, Item.level == level, Item.application_id.is_(None))) if c)


def _concept_ranker(items: list[Item], attempted: set[int]) -> Callable[[Item], float]:
    """How often you've answered a question on this item's key concept (unnamed: last)."""
    asked = Counter(i.data.get("key_concept") for i in items if i.id in attempted and i.data.get("key_concept"))

    def rank(i: Item) -> float:
        concept = (i.data or {}).get("key_concept")
        return asked[concept] if concept else float("inf")

    return rank


def unseen_items(db: Session, topic_id: str, level: int, kinds: list[str], exclude: set[int] | None = None,
                 bank: Bank | None = None, phone: bool = False, track_id: str = "") -> list[Item]:
    """Bank items for (topic, level) of an allowed kind that you haven't answered, nor a near
    copy of. Those on the key concept you've been asked least come first (a reworded question on
    the same idea is still the same question), then the least like what you've answered; items
    from before questions named their concept come last. `bank`: preloaded (load_bank). phone:
    only questions that fit a phone (phone_fit; `track_id` is the topic's)."""
    exclude = exclude or set()
    if bank is None or (topic_id, level) not in bank:
        bank = load_bank(db, {(topic_id, level)})
    items, attempted = bank[(topic_id, level)]
    answered = [_words(i.prompt) for i in items if i.id in attempted]

    def closest(item: Item) -> float:
        words = _words(item.prompt)
        return max((similarity(words, a) for a in answered), default=0.0)

    # Quick steps (reviews, re-tests, checks) skip written questions in the older long style,
    # with more key points than a two-minute answer covers; practice can still use them.
    quick = set(kinds) <= set(QUICK_KINDS)

    def fits(i: Item) -> bool:
        if phone:
            return phone_fit(i, track_id)
        return not (quick and i.kind == "short" and len(i.data.get("rubric", [])) > MAX_QUICK_RUBRIC)

    concept_rank = _concept_ranker(items, attempted)
    scored = [(closest(i), i) for i in items
              if i.kind in kinds and i.id not in exclude and i.id not in attempted and fits(i)]
    scored.sort(key=lambda pair: (concept_rank(pair[1]), pair[0]))
    return [i for sim, i in scored if sim < NEAR_DUPLICATE]


def select_item(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    topic_id: str,
    level: int,
    kinds: list[str],
    exclude: set[int] | None = None,
    purpose: str = "generate_items",
    generate: bool = True,
    difficulty: int | None = None,
    phone: bool = False,
    after_miss: bool = False,
    concepts: list[str] | None = None,
    wait_for_concept: bool = True,
) -> Item | None:
    """Reuse an unseen (or least recently used) bank item; generate more when needed. Among
    unseen items: one on the key concept you've been asked least, then the closest to
    `difficulty` (1-3, if given), then the most typical kind. after_miss: the last answer here was
    a miss, so getting the difficulty right comes before moving to a new concept. concepts: the key
    concepts the level still needs right (gates.py): a question on one of them, written now if there's
    none waiting, before any other (wait_for_concept=False: only if one is waiting). phone:
    only questions that fit a phone. Otherwise questions written for the phone come last, so the
    Mac doesn't use up the phone's stock."""
    exclude = exclude or set()
    track_id = graph.topics[topic_id].track_id
    if track_id.startswith(REPO_TRACK_PREFIX):
        from swe_tutor.engine import codebase

        return codebase.select_item(db, graph, topic_id, level, kinds, exclude, difficulty)  # never written here
    bank = load_bank(db, {(topic_id, level)})
    unseen = unseen_items(db, topic_id, level, kinds, exclude, bank, phone=phone, track_id=track_id)
    concept_rank = _concept_ranker(*bank[(topic_id, level)])

    def rank(c: Item) -> tuple[float, float, float]:
        kind = kinds.index(c.kind) if c.kind in kinds else len(kinds)
        saved_for_phone = 0 if phone or (c.data or {}).get("format") != "phone" else 10
        fit = kind if difficulty is None else abs(c.difficulty - difficulty) + 0.5 * kind
        if after_miss and difficulty is not None:
            return saved_for_phone, abs(c.difficulty - difficulty), concept_rank(c) + 0.1 * kind
        return saved_for_phone + concept_rank(c), fit, 0

    wanted = set(concepts or [])

    def on_wanted(c: Item) -> bool:
        return not wanted or (c.data or {}).get("key_concept") in wanted

    unseen.sort(key=lambda c: (quality.too_long(c), not on_wanted(c), *rank(c)))
    if unseen and (not generate or (not quality.too_long(unseen[0]) and (on_wanted(unseen[0]) or not wait_for_concept))):
        return _mark_used(unseen[0])
    if generate:
        # A diagnostic shows one question per topic: write 2 (one spare), not 3.
        n = 2 if purpose == "generate_diagnostic" else 3
        try:
            new = generate_items(db, graph, edges, topic_id, level, kinds, n=n, purpose=purpose, phone=phone,
                                 concepts=concepts)
        except LLMError:
            if not unseen:
                raise
            new = []  # Claude can't write one on what's still needed: another question waiting will do
        if new := [*new, *unseen]:
            new.sort(key=lambda c: (quality.too_long(c), not on_wanted(c), *rank(c)))
            return _mark_used(new[0])
    candidates = [
        i for i in db.scalars(
            select(Item).where(Item.topic_id == topic_id, Item.level == level, Item.retired.is_(False),
                               Item.application_id.is_(None))
        )
        if i.kind in kinds and i.id not in exclude and (not phone or phone_fit(i, track_id))
    ]
    if candidates:
        def last_used(c: Item) -> tuple[bool, datetime]:
            return quality.too_long(c), c.last_used_at or datetime.min.replace(tzinfo=UTC)
        return _mark_used(min(candidates, key=last_used))
    return None


# ---------------------------------------------------------------- re-testing a mistake


def answer_text(item: Item, response: dict) -> str:
    """The learner's answer as text, whatever the kind of question."""
    if item.kind in ("mcq", "two_tier"):
        choices, i = item.data.get("choices", []), response.get("choice")
        text = choices[i] if isinstance(i, int) and 0 <= i < len(choices) else "(no option chosen)"
        reasons, r = item.data.get("reasons", []), response.get("reason")
        if item.kind == "two_tier" and isinstance(r, int) and 0 <= r < len(reasons):
            text += f", because: {reasons[r]}"
        return text
    if item.kind == "predict_output":
        return response.get("output", "")
    if item.kind == "parsons":
        return "\n".join(response.get("lines", []))
    if item.kind in ("code", "modify", "fix"):
        return response.get("code", "")
    if item.kind == "debug":
        changed = ", ".join(sorted(response.get("files") or {})) or "nothing"
        return f"{response.get('root_cause', '')}\n\n(Changed: {changed})"
    return response.get("text", "")


def retest_item_ids(db: Session, attempt_id: int, exclude: set[int] | None = None) -> list[int]:
    """The ids of questions written to re-test an answer that you haven't answered yet (ids only:
    checking whether one is ready shouldn't fetch whole questions from the shared database)."""
    ids = list(db.scalars(select(Item.id).where(Item.data["retest_of"].as_integer() == attempt_id,
                                                Item.retired.is_(False)).order_by(Item.id)))
    answered = set(db.scalars(select(Attempt.item_id).where(Attempt.item_id.in_(ids)))) if ids else set()
    return [i for i in ids if i not in answered and i not in (exclude or set())]


def retest_items(db: Session, attempt_id: int, exclude: set[int] | None = None) -> list[Item]:
    """Questions written to re-test an answer that you haven't answered yet."""
    ids = retest_item_ids(db, attempt_id, exclude)
    return list(db.scalars(select(Item).where(Item.id.in_(ids)).order_by(Item.id))) if ids else []


def _missed(attempt: Attempt) -> bool:
    from swe_tutor.engine import mastery

    return attempt.score < mastery.CORRECT_SCORE or bool(attempt.dont_know)


def missed_text(attempt: Attempt) -> str:
    """A question and the answer you gave it, for Claude to write what comes next."""
    item = attempt.item
    f = attempt.feedback or {}
    return (
        f"The learner answered this question {'wrongly' if _missed(attempt) else 'right, but said they were unsure'}.\n"
        f"Question:\n{item.prompt}\n"
        + (f"Options: {' | '.join(item.data.get('choices', []))}\n" if item.kind in ("mcq", "two_tier") else "")
        + f"Their answer:\n{'(they said they did not know)' if attempt.dont_know else answer_text(item, attempt.response)[:2000]}\n"
        + (f"Misconceptions spotted: {'; '.join(f['misconceptions'])}\n" if f.get("misconceptions") else "")
        + (f"Feedback they were given: {f['feedback']}\n" if f.get("feedback") else "")
    )


def retest_request(db: Session, graph: Graph, attempt: Attempt) -> tuple[str, list[str]]:
    """The prompt for a question on the same idea as one you missed (or got right unsure)."""
    item = attempt.item
    topic = graph.topics[item.topic_id]
    kinds = quick_kinds([item.kind] + [k for k in kinds_for(topic.track_id, item.level, lab=topic.lab) if k != item.kind])
    from swe_tutor.engine import mastery

    missed = _missed(attempt)
    return (
        f"{_topic_context(graph, topic, item.level, mastery.topic_edges(db))}\n\n{missed_text(attempt)}"
        f"{learner_notes.for_claude(db, item.topic_id, item.level)}\n"
        f"Write 1 new question that tests the same idea"
        f"{', and specifically whether they can now produce the answer' if attempt.dont_know else ', and specifically whether that misconception is now fixed' if missed else ''}, in a different "
        f"situation (different example, numbers or context), so it can't be answered by remembering the "
        f"original. Allowed kinds, in order of preference: {', '.join(kinds)}.",
        kinds,
    )


def select_retest(db: Session, graph: Graph, attempt_id: int, exclude: set[int]) -> Item | None:
    """A question re-testing an answer: one written ahead if there is one, else written now."""
    attempt = db.get(Attempt, attempt_id)
    if attempt is not None and attempt.item.repo_id is not None:
        from swe_tutor.engine import codebase

        return codebase.select_retest(db, graph, attempt_id, exclude)  # from its bank, never written here
    found = retest_items(db, attempt_id, exclude)
    if not found and attempt is not None:
        found = [i for i in write_retest(db, graph, attempt) if i.id not in exclude]
    return _mark_used(min(found, key=quality.too_long)) if found else None


def write_retest(db: Session, graph: Graph, attempt: Attempt) -> list[Item]:
    prompt, kinds = retest_request(db, graph, attempt)
    batch = llm.structured("generate_items", prompts.ITEM_WRITER, prompt, ItemBatch, topic=attempt.item.topic_id)
    rows = store_items(db, attempt.item.topic_id, attempt.item.level, kinds, batch, llm._config("generate_items")[0],
                       retest_of=attempt.item)
    for row in rows:
        row.data = {**row.data, "retest_of": attempt.id}
    db.flush()
    return rows


# ---------------------------------------------------------------- build tasks


def build_items(db: Session, topics: list[str], exclude: set[int] | None = None) -> list[Item]:
    """Build tasks written for this set of topics that you haven't answered yet."""
    # Which tasks are for these topics, from that one field (each task's text is kilobytes, and this
    # is asked after every step); then the tasks themselves.
    ids = [i for i, for_topics in db.execute(select(Item.id, Item.data["build_topics"]).where(
        Item.kind == "code", Item.retired.is_(False), Item.data["build_topics"].as_string().is_not(None)))
        if for_topics == topics]
    if not ids:
        return []
    answered = set(db.scalars(select(Attempt.item_id).where(Attempt.item_id.in_(ids))))
    left = [i for i in ids if i not in answered and i not in (exclude or set())]
    return list(db.scalars(select(Item).where(Item.id.in_(left)).order_by(Item.id))) if left else []


def build_request(db: Session, graph: Graph, topics: list[str]) -> str:
    from swe_tutor.engine import mastery

    edges = mastery.topic_edges(db)
    lines = [f"- {graph.topics[t].name} ({t}, {graph.tracks[graph.topics[t].track_id].name}): {graph.topics[t].summary}"
             for t in topics]
    return (
        "Topics the learner has learned recently:\n" + "\n".join(lines) + "\n\n"
        f"Python they can use: {', '.join(sorted(graph.topics[t].name for t, e in edges.items() if t.startswith('py-') and e >= 2)) or 'basics'}.\n\n"
        "Write 1 'code' question that is a small build task: a piece of a real product, in 2-4 functions "
        "(a reference solution of about 30-60 lines), that needs at least two of the topics above working "
        "together. Say what each function must do in starter_code docstrings, with examples. tests: 5-8 "
        "focused tests, edge cases included. Only use what the learner can already write; no new ideas. "
        "difficulty 2."
    )


def write_build(db: Session, graph: Graph, topics: list[str], primary: str) -> list[Item]:
    batch = llm.structured("generate_items", prompts.ITEM_WRITER, build_request(db, graph, topics), ItemBatch, topic=primary)
    rows = store_items(db, primary, 3, ["code"], batch, llm._config("generate_items")[0])
    for row in rows:
        row.data = {**row.data, "build_topics": topics}
    db.flush()
    return rows


def select_build(db: Session, graph: Graph, topics: list[str], primary: str, exclude: set[int]) -> Item | None:
    found = build_items(db, topics, exclude) or [i for i in write_build(db, graph, topics, primary) if i.id not in exclude]
    return _mark_used(found[0]) if found else None


# ---------------------------------------------------------------- what a question relies on


def usable_phrase(phrase: str, prompt: str) -> str:
    """A phrase the app can highlight in the rendered question: words that really are in it,
    outside maths and code (those are rendered, so the source text never matches)."""
    phrase = phrase.strip()
    if not phrase or phrase not in prompt or any(ch in phrase for ch in "$\\`"):
        return ""
    return phrase


def breakdown(db: Session, graph: Graph, item: Item) -> list[dict]:
    """The ideas a question relies on (for "New to me"): written with the question when it was
    generated, otherwise worked out now and cached on the item."""
    from sqlalchemy.orm.attributes import flag_modified

    if item.data.get("concepts"):
        return item.data["concepts"]
    topic = graph.topics[item.topic_id]
    prompt = (f"Topic: {topic.name} - {topic.summary}\nLevel: L{item.level}\n\nQuestion:\n{item.prompt}"
              + (f"\n\nOptions: {' | '.join(item.data.get('choices', []))}" if item.kind in ("mcq", "two_tier") else ""))
    result = llm.structured("breakdown", prompts.BREAKDOWN, prompt, Breakdown, max_tokens=2000, topic=item.topic_id)
    concepts = [{**c.model_dump(), "phrase": usable_phrase(c.phrase, item.prompt)} for c in result.concepts[:6]]
    item.data = {**item.data, "concepts": concepts}
    flag_modified(item, "data")
    db.flush()
    return concepts


def part_text(content: dict, part: int | None) -> str:
    """A lesson part as plain text for Claude: its skill, explanation and worked example (the
    whole lesson for one written before lessons came in parts)."""
    if part is None:
        body = [content.get("title", ""), content.get("explanation_md", "")]
        worked = content.get("worked_example") or {}
    else:
        p = content["parts"][part]
        body = [f"Part {part + 1}: {p.get('skill', '')}", p.get("explanation_md", "")]
        worked = p.get("worked_example") or {}
    if worked.get("problem"):
        body += ["Worked example:", worked["problem"]] + [st.get("step", "") for st in worked.get("steps", [])]
        body.append(worked.get("final_answer", ""))
    return "\n\n".join(x.strip() for x in body if x and x.strip())


def lesson_breakdown(db: Session, graph: Graph, lesson, part: int | None) -> list[dict]:
    """The ideas a lesson part takes for granted (for "New to me" on a lesson): worked out the
    first time it's asked for and cached on the part."""
    from sqlalchemy.orm.attributes import flag_modified

    content = lesson.content
    parts = content.get("parts") or []
    if part is not None and not 0 <= part < len(parts):
        raise ValueError("That lesson has no such part.")
    holder = parts[part] if part is not None else content
    if holder.get("concepts"):
        return holder["concepts"]
    topic = graph.topics[lesson.topic_id]
    prompt = f"Topic: {topic.name} - {topic.summary}\nLevel: L{lesson.level}\n\nThe lesson part:\n{part_text(content, part)}"
    result = llm.structured("breakdown", prompts.LESSON_BREAKDOWN, prompt, Breakdown, max_tokens=2000,
                            topic=lesson.topic_id)
    concepts = [{**c.model_dump(), "phrase": ""} for c in result.concepts[:6]]
    if part is None:
        lesson.content = {**content, "concepts": concepts}
    else:
        lesson.content = {**content, "parts": [{**p, "concepts": concepts} if i == part else p for i, p in enumerate(parts)]}
    flag_modified(lesson, "content")
    db.flush()
    return concepts


# ---------------------------------------------------------------- questions about a finished resource

RESOURCE_KINDS = ["short", "mcq"]


def resource_request(db: Session, graph: Graph, resource: Resource, n: int) -> str:
    """The prompt for questions about a resource, with its text when the page can be read."""
    from swe_tutor.llm.resources import read_page

    topic = graph.topics[resource.topic_id]
    description, text = read_page(resource.url)
    asked = db.scalars(select(Item.prompt).where(Item.resource_id == resource.id)).all()
    return (
        f"Resource: {resource.title} ({resource.kind}{f', {resource.author}' if resource.author else ''})\n"
        f"URL: {resource.url}\n"
        f"Topic it was chosen for: {topic.name} - {topic.summary}\n"
        f"What it covers: {resource.why or '-'}\n"
        f"Page description: {description or '-'}\n\n"
        + (f"Resource text:\n{text}\n\n" if text else "The resource's text isn't available (e.g. it's a video); "
           "use the title and descriptions above.\n\n")
        + f"Write {n} questions. Allowed kinds: {', '.join(RESOURCE_KINDS)}.\n"
        + ("Already asked (don't repeat):\n" + "\n".join(f"- {p[:160]!r}" for p in asked) if asked else "")
    )


def resource_items(db: Session, graph: Graph, resource: Resource, n: int = 4) -> list[Item]:
    """Write and store retrieval questions about a resource the learner finished."""
    prompt = resource_request(db, graph, resource, n)
    batch = llm.structured("generate_items", prompts.RESOURCE_QUIZ_WRITER, prompt, ItemBatch, topic=resource.topic_id)
    model = llm._config("generate_items")[0]
    language = languages.in_db(db, resource.topic_id) or "python"  # (read in the loop, it would save the rows so far
    rows = []  # and hold the database while the next question is checked)
    for g in batch.items:
        if g.kind not in RESOURCE_KINDS or validate_item(g, language=language, topic=resource.topic_id) is None:
            continue
        # Recognising a fact is recall (L1); explaining an idea in your own words is L2.
        row = _to_row(resource.topic_id, 1 if g.kind == "mcq" else 2, g, model)
        row.resource_id = resource.id
        db.add(row)
        rows.append(row)
    quality.tag(rows, graph.topics[resource.topic_id])
    db.flush()
    return rows


def unseen_resource_items(db: Session, resource_id: int, exclude: set[int] | None = None) -> list[Item]:
    exclude = exclude or set()
    items = [i for i in db.scalars(select(Item).where(Item.resource_id == resource_id, Item.retired.is_(False))
                                   .order_by(Item.id)) if i.id not in exclude]
    attempted = set(db.scalars(select(Attempt.item_id).where(Attempt.item_id.in_([i.id for i in items]))))
    return [i for i in items if i.id not in attempted]


def select_resource_item(db: Session, graph: Graph, resource_id: int, exclude: set[int] | None = None,
                         generate: bool = True) -> Item | None:
    """An unanswered question about this resource, writing some first if there are none."""
    unseen = unseen_resource_items(db, resource_id, exclude)
    if unseen:
        return _mark_used(unseen[0])
    resource = db.get(Resource, resource_id)
    if generate and resource is not None and resource.topic_id in graph.topics:
        rows = resource_items(db, graph, resource)
        if rows:
            return _mark_used(rows[0])
    return None


def _mark_used(item: Item) -> Item:
    item.times_used += 1
    item.last_used_at = datetime.now(UTC)
    return item


# ---------------------------------------------------------------- lessons


# Quick kinds for the questions inside a lesson: each is answered right after its worked example.
CHECK_KINDS = ("mcq", "short", "predict_output", "parsons", "numeric", "two_tier", "locate", "trace")


def check_kinds(track_id: str, level: int) -> list[str]:
    return [k for k in kinds_for(track_id, level) if k in CHECK_KINDS] or ["mcq", "short"]


def cached_lesson(db: Session, topic_id: str, level: int, any_format: bool = False,
                  since: str | None = None) -> Lesson | None:
    """The latest lesson for (topic, level). Lessons from before lessons came in parts (one skill
    each, with questions) are only for rereading (any_format): a new session writes a new one.
    since: only a lesson written after this time (a re-teach, engine/pace.py)."""
    q = select(Lesson).where(Lesson.topic_id == topic_id, Lesson.level == level)
    if since:
        q = q.where(Lesson.created_at > datetime.fromisoformat(since))
    for lesson in db.scalars(q.order_by(Lesson.created_at.desc())):
        if any_format or lesson.content.get("parts"):
            return lesson
    return None


def latest_lesson_id(db: Session, topic_id: str, level: int, since: str | None = None) -> int | None:
    """The id of the lesson cached_lesson would find, without reading it (a lesson is tens of
    kilobytes, and this is asked of every step after every step)."""
    parts, private = Lesson.content["parts"].as_string(), Lesson.content["private"].as_string()
    q = select(Lesson.id, private).where(Lesson.topic_id == topic_id, Lesson.level == level,
                                         or_(and_(parts.is_not(None), parts != "[]"), private.is_not(None)))
    if since:
        q = q.where(Lesson.created_at > datetime.fromisoformat(since))
    found = db.execute(q.order_by(Lesson.created_at.desc()).limit(1)).first()
    if found is None:
        return None
    if found[1] is not None:  # a private codebase's: its content, on this Mac only, says which
        lesson = cached_lesson(db, topic_id, level, since=since)
        return lesson.id if lesson is not None else None
    return found[0]


def has_lesson(db: Session, topic_id: str, level: int, since: str | None = None) -> bool:
    """Whether cached_lesson would find one, without reading it."""
    return latest_lesson_id(db, topic_id, level, since=since) is not None


def lesson_request(db: Session, graph: Graph, edges: dict[str, int], topic_id: str, level: int, notes: str = "",
                   since: str | None = None, focus: str = "") -> str:
    """The prompt asking for a lesson (the system prompt is prompts.LESSON_WRITER). since: a
    re-teach after the learner struggled with the level's earlier lesson and practice. focus: the gap
    it's built around (engine/lesson_build.py); by default, that of lessons built on this topic."""
    from swe_tutor.engine import lesson_build

    topic = graph.topics[topic_id]
    misconceptions = []
    for a in db.scalars(
        select(Attempt).join(Item).where(Item.topic_id == topic_id).order_by(Attempt.created_at.desc()).limit(10)
    ):
        misconceptions += a.feedback.get("misconceptions", [])
    return (
        f"{_topic_context(graph, topic, level, edges)}\n\n"
        f"Write the lesson for this topic at depth L{level}.\n"
        f"Allowed kinds for the questions in each part, in order of preference: "
        f"{', '.join(check_kinds(topic.track_id, level))}.\n"
        f"Misconceptions this learner has shown on this topic: {json.dumps(misconceptions[:6]) if misconceptions else 'none yet'}\n"
        + (f"\nThe learner's own notes on this topic (build on them, correct them if wrong):\n{notes[:3000]}\n" if notes.strip() else "")
        + learner_notes.for_claude(db, topic_id, level)
        + ((RETEACH_MINI if retaught(db, topic_id, level, since) else RETEACH) if since else "")
        + (SMALL_STEPS if hard.is_hard(db, topic_id, level) else "")
        + _concepts_lesson_request(topic)
        + _theory_lesson_request(topic)
        + (focus or lesson_build.focus(db, topic_id, level))
    )


def _concepts_lesson_request(topic: Topic) -> str:
    """Which of the topic's key concepts each part's questions test: a level is learned only once
    every one has been answered right, and the lesson's questions count."""
    if not topic.key_concepts:
        return ""
    return (
        "\n\nThe topic's key concepts are below. Between them the parts should teach as many as fit this level and "
        "the parts' length, without adding parts to fit more in. Both questions of a part test the same one: set "
        "key_concept on every question to it, copied exactly (never blank unless the question tests none of them).\n"
        + "\n".join(f"- {c}" for c in topic.key_concepts)
    )


THEORY_LESSON_RULES = """This is a theory subject: there is nothing to run, so lessons teach by cases and evidence.
- When misconceptions are listed below, open the part they belong to by stating the most common one as its
  holders would put it, saying plainly that it's wrong and showing why from the evidence, then giving the
  correct idea. Correcting a belief needs the wrong idea named, not only the right one taught.
- Before a classic study's result, ask the learner to predict it in a line, then give it.
- Worked examples apply the idea to a concrete new case (a person, a scene, a described study) and reason
  through it step by step; the hook says why the idea matters in everyday life or in the field.
- findings: the 1-4 studies or reviews the lesson relies on, each with how well it holds up. A famous finding
  that failed to replicate is labelled so, and the text says so too. Never invent a study, number or quote:
  when unsure of details, cite the review or textbook consensus instead."""


PROBLEMS_LESSON_RULES = """This subject is learned by solving problems and building arguments, on paper. There is no code in it.
- When misconceptions are listed below, open the part they belong to by stating the most common one as its
  holders would put it, saying plainly that it's wrong and showing it fail on a small example, then giving the
  correct idea.
- Motivate a definition before stating it: the question it answers, an example that fits it and one that just
  misses. Then state it exactly, with every condition.
- For a result, say what it's for, state it exactly, then give the idea of why it's true before any formal
  steps. Show what breaks when a condition is dropped.
- Worked examples are complete solutions, one step per line, each with its reason. Check every line of
  arithmetic and algebra, and check the answer at the end as a careful student would (substitute it back, try a
  special case, look at the size or sign).
- Pictures help: describe a graph or diagram in words when it makes the idea clearer.
- A part's numeric check has one number or expression as its answer, never a set, vector, matrix or equation.
- findings stays empty: it's for studies."""


def _theory_lesson_request(topic: Topic) -> str:
    from swe_tutor.curriculum import misbeliefs

    if topic.track_id in subjects.problem_tracks():
        rules = PROBLEMS_LESSON_RULES
    elif topic.track_id in subjects.theory_tracks():
        rules = THEORY_LESSON_RULES
    else:
        return ""
    wrong = misbeliefs.for_topic(topic.id)
    listed = "".join(f"\n- {m.belief} Why it's wrong: {m.why} Instead: {m.correct}" for m in wrong)
    return f"\n\n{rules}" + (f"\n\nCommon misconceptions about this topic:{listed}" if listed else "")


def retaught(db: Session, topic_id: str, level: int, since: str) -> bool:
    """Whether the level already had a new lesson after its practice began and before `since` (its
    latest struggle): its full re-teach is done, so the next one is short and aimed at the mistakes."""
    from swe_tutor.engine import pace

    began = db.scalar(select(func.min(Attempt.created_at)).join(Item, Item.id == Attempt.item_id)
                      .where(Item.topic_id == topic_id, Item.level == level,
                             Attempt.context.in_(pace.PRACTICE_CONTEXTS)))
    if began is None:
        return False
    return db.scalar(select(func.count()).select_from(Lesson).where(
        Lesson.topic_id == topic_id, Lesson.level == level, Lesson.created_at > began,
        Lesson.created_at < datetime.fromisoformat(since))) > 0


SMALL_STEPS = (
    "\n\nThis level has been hard for the learner: many answers without it settling. Teach it in smaller steps "
    "than usual: more parts, each one idea, each opening with a fully worked example before its check, and nothing "
    "in a later part that an earlier part didn't set up."
)

RETEACH_MINI = (
    "\n\nThe learner has had this level's lesson and a full re-teach, and it still isn't settling. Write a short "
    "lesson, one or two parts, aimed only at the misconceptions above: name each wrong idea, show a small example "
    "where it gives the wrong answer and the right idea gives the right one, then check exactly that."
)

RETEACH = (
    "\n\nThe learner has already had a lesson at this level and practised it in several sessions without it "
    "settling. Teach it another way: start from the misconceptions above, use different examples and a different "
    "angle from a standard explanation, and build up in smaller steps."
)


_MERMAID_BLOCK = re.compile(r"```mermaid\n(.*?)```", re.DOTALL)
_QUOTED_MESSAGE = re.compile(r':\s*"([^"\n]*)"\s*$')


def tidy_diagrams(markdown: str) -> str:
    """Sequence-diagram messages are plain text in Mermaid: quotes around them are drawn as quotes."""
    def fix(m: re.Match) -> str:
        code = m.group(1)
        if code.lstrip().startswith("sequenceDiagram"):
            code = "\n".join(_QUOTED_MESSAGE.sub(r": \1", line) if "->" in line or "-)" in line or "-x" in line else line
                             for line in code.split("\n"))
        return f"```mermaid\n{code}```"
    return _MERMAID_BLOCK.sub(fix, markdown)


def store_lesson(db: Session, topic_id: str, level: int, style: str, content: LessonContent, model: str = "") -> Lesson:
    """Save a lesson. Each part's questions are checked like any question and go in the bank,
    tagged with their part; the lesson keeps their ids (`parts[i].item_ids`)."""
    data = content.model_dump()
    topic = db.get(Topic, topic_id)
    language = languages.in_db(db, topic_id) or "python"
    # Code the writer left unexplained, before any write.
    code_notes.try_explain(data, topic.name, level, language, topic_id=topic_id)
    # The questions' checks call Claude, whose calls are logged in their own session: all of them
    # before the first write, or the lesson's open write would lock that log out (SQLite).
    allowed = check_kinds(topic.track_id, level)
    checked = [[_to_row(topic_id, level, v, model, language) for g in part.questions
                if g.kind in allowed and (v := validate_item(g, language=language, level=level, topic=topic_id))]
               for part in content.parts]
    quality.tag([row for rows in checked for row in rows], topic)
    lesson = Lesson(topic_id=topic_id, level=level, style=style, content=data)
    db.add(lesson)
    db.flush()
    for i, (part, raw, rows) in enumerate(zip(content.parts, data["parts"], checked, strict=True)):
        ids = []
        for row in rows:
            row.data = {**row.data, "lesson_id": lesson.id, "part": i, "skill": part.skill}
            db.add(row)
            db.flush()
            ids.append(row.id)
        raw.pop("questions", None)
        raw["item_ids"] = ids
        raw["explanation_md"] = tidy_diagrams(raw.get("explanation_md", ""))
    flag_modified(lesson, "content")
    db.flush()
    return lesson


def get_lesson(
    db: Session,
    graph: Graph,
    edges: dict[str, int],
    topic_id: str,
    level: int,
    style: str,
    notes: str = "",
    regenerate: bool = False,
    since: str | None = None,
    focus: str = "",
) -> Lesson:
    if not regenerate:
        cached = cached_lesson(db, topic_id, level, since=since)
        if cached is not None:
            return cached
    if graph.topics[topic_id].track_id.startswith(REPO_TRACK_PREFIX):
        cached = cached_lesson(db, topic_id, level)
        if cached is not None:
            return cached  # a re-teach of a codebase topic is its own lesson again
        raise LLMError(f"This codebase has no lesson for {graph.topics[topic_id].name} L{level} yet: ask Claude Code "
                       "to top it up (its page says how).")
    prompt = lesson_request(db, graph, edges, topic_id, level, notes, since=since, focus=focus)
    content = llm.structured("lesson", prompts.LESSON_WRITER, prompt, LessonContent, topic=topic_id)
    return store_lesson(db, topic_id, level, style, content, llm._config("lesson")[0])
