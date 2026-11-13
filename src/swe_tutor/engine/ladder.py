"""The interview ladder: how big and how guided the next interview question is.

Full-length interview questions are where you end up, not where you start. Each kind of long
question has its own ladder of four rungs, shared by every application (one system design ladder,
ML design included, and one coding ladder); marking strictness stays per application
(engine/interview.py `record_mark`).

System design (the five sections: requirements, estimates, API and data model, high-level design,
deep dive):
  1. one section on its own, with a guide (each section needs one good answer to move on);
  2. a few linked sections of one system, with a guide;
  3. all five sections, with a checklist;
  4. all five, no help, in one timed sitting.
Coding:
  1. the plan only, no code: brute force, the better idea, its complexity;
  2. an easy problem, with the plan boxes guided;
  3. a medium problem in full;
  4. the role's real difficulty, timed, no help.

You move up after UP_AFTER good results in a row at a rung and back one rung after DOWN_AFTER poor
ones in a row. A result is one coding problem, or one unit of design (a section at rung 1, a chunk
at rung 2, a whole question at rungs 3-4, marked by the mean of its sections). Rungs 1-3 can be
left part-way and picked up later; rung 4 is one sitting.

Everything here is pure: the state is a plain dict kept in the `interview_ladder` setting.
"""

from copy import deepcopy
from typing import Any

from swe_tutor.engine.mastery import CORRECT_SCORE

KINDS = ("design", "coding")
RUNGS = (1, 2, 3, 4)
TOP = 4
UP_AFTER = 2
DOWN_AFTER = 2
# Below half marks counts as a poor result (between this and CORRECT_SCORE: neither).
POOR_BELOW = 0.5
RECENT = 8
SECTIONS = 5
SECTION_NAMES = ("Requirements", "Estimates", "API and data model", "High-level design", "Deep dive")
# Rung 2 asks a few linked sections at a time: these, in order through one question.
CHUNKS = ((0, 1, 2), (3, 4))
# The technique topic each design section teaches (curriculum/tracks/18-interviewing.yaml).
SECTION_TOPICS = (
    "iv-design-requirements",
    "iv-design-estimates",
    "iv-design-api-data",
    "iv-design-high-level",
    "iv-design-deep-dive",
)
ML_TOPIC = "iv-design-ml"
ML_SECTIONS = (2, 3)  # the data and serving sections are where ML design differs
# What each coding rung teaches first, when you haven't been taught it yet.
CODING_TOPICS = {1: ("iv-code-plan", "iv-code-complexity"), 2: ("iv-code-test",), 3: (), 4: ()}
# The problem difficulty each coding rung asks for (1 easy, 2 medium, 3 hard); rung 4 takes the role's.
CODING_DIFFICULTY = {1: 1, 2: 1, 3: 2, 4: 3}
CODING_MODES = {1: "plan", 2: "guided", 3: "full", 4: "timed"}
DESIGN_HELP = {1: "guide", 2: "guide", 3: "checklist", 4: None}
RUNG_NAMES = {
    "design": {
        1: "One section at a time",
        2: "A few sections together",
        3: "Whole question, with a checklist",
        4: "Whole question, timed, no help",
    },
    "coding": {
        1: "Plan only, no code",
        2: "Easy problems, guided",
        3: "Medium problems in full",
        4: "Interview difficulty, timed, no help",
    },
}


def new_kind() -> dict[str, Any]:
    return {"rung": 1, "good": 0, "poor": 0, "sections": [None] * SECTIONS, "unit": [], "marks": []}


def new_state() -> dict[str, Any]:
    return {"design": new_kind(), "coding": new_kind(), "taught": [], "placed": False}


def normal(state: dict[str, Any] | None) -> dict[str, Any]:
    """A stored state with anything missing filled in (and nothing shared with the input)."""
    out = new_state()
    state = deepcopy(state or {})
    for kind in KINDS:
        out[kind] = {**out[kind], **(state.get(kind) or {})}
        out[kind]["rung"] = max(1, min(TOP, int(out[kind]["rung"])))
        sections = list(out[kind]["sections"])[:SECTIONS]
        out[kind]["sections"] = sections + [None] * (SECTIONS - len(sections))
    out["taught"] = list(dict.fromkeys(state.get("taught") or []))
    out["placed"] = bool(state.get("placed"))
    return out


def kind_of(round_type: str) -> str | None:
    """The ladder a round climbs: design and coding rounds; knowledge questions are short already."""
    return round_type if round_type in KINDS else None


def is_good(score: float) -> bool:
    return score >= CORRECT_SCORE


def is_poor(score: float) -> bool:
    return score < POOR_BELOW


# ---------------------------------------------------------------- where you start


def place(design_sections: list[list[float]], design_sets: list[float], coding: list[float]) -> dict[str, Any]:
    """Where a learner starts, from the marks they already have: each design section's scores
    (oldest first), whole design questions' mean scores, and coding scores. Never above rung 3:
    the top rung is earned in drills (or chosen by hand)."""
    state = new_state()
    sections = [scores[-1] if scores else None for scores in (list(design_sections) + [[]] * SECTIONS)[:SECTIONS]]
    d = state["design"]
    d["sections"] = sections
    if all(s is not None and is_good(s) for s in sections):
        recent = design_sets[-2:]
        d["rung"] = 3 if len(recent) == 2 and all(is_good(s) for s in recent) else 2
    c = state["coding"]
    recent = coding[-4:]
    if recent:
        mean = sum(recent) / len(recent)
        c["rung"] = 3 if mean >= CORRECT_SCORE else 2 if mean >= POOR_BELOW else 1
    c["marks"] = [round(s, 3) for s in coding[-RECENT:]]
    d["marks"] = [round(s, 3) for s in design_sets[-RECENT:]]
    state["placed"] = True
    return state


# ---------------------------------------------------------------- what to ask


def needed_section(state: dict[str, Any]) -> int:
    """The design section to practise at rung 1: the first one, in order, without a good answer."""
    sections = normal(state)["design"]["sections"]
    for i, s in enumerate(sections):
        if s is None or not is_good(s):
            return i
    return min(range(SECTIONS), key=lambda i: sections[i])


def chunk_of(stage: int) -> tuple[int, ...]:
    return next(c for c in CHUNKS if stage in c)


def design_stages(rung: int, pointer: int = 0, section: int | None = None) -> list[int]:
    """The sections of one question to ask now: at rung 1 just `section` (or the pointer), at
    rung 2 the rest of the pointer's chunk, at rung 3 the rest of the question, at rung 4 all of it
    (a sitting left part-way starts again)."""
    if rung == 1:
        return [pointer if section is None else section]
    if rung == 2:
        return [s for s in chunk_of(pointer) if s >= pointer]
    if rung == 3:
        return list(range(pointer, SECTIONS))
    return list(range(SECTIONS))


def shape(state: dict[str, Any], kind: str) -> dict[str, Any]:
    """How the next question of a kind is asked: its rung, how much help, and (design) which
    section rung 1 needs or (coding) the mode and difficulty."""
    st = normal(state)
    rung = st[kind]["rung"]
    out = {
        "kind": kind,
        "rung": rung,
        "name": RUNG_NAMES[kind][rung],
        "timed": rung == TOP,
        "pausable": rung < TOP,
        "tutor": rung < TOP,
    }
    if kind == "design":
        out["help"] = DESIGN_HELP[rung]
        out["section"] = needed_section(st) if rung == 1 else None
    else:
        out["help"] = "guide" if rung <= 2 else None
        out["mode"] = CODING_MODES[rung]
        out["difficulty"] = CODING_DIFFICULTY[rung]
    return out


def lessons_for(state: dict[str, Any], kind: str, stages: list[int] | None = None, ml: bool = False) -> list[str]:
    """Technique topics to teach before the next unit, the first time it needs them (none at the
    top rung: a timed sitting isn't interrupted)."""
    st = normal(state)
    rung = st[kind]["rung"]
    if rung == TOP:
        return []
    if kind == "design":
        wanted = [SECTION_TOPICS[s] for s in stages or []]
        if ml and any(s in ML_SECTIONS for s in stages or []):
            wanted.append(ML_TOPIC)
    else:
        wanted = [t for r in range(1, rung + 1) for t in CODING_TOPICS[r]]
    return [t for t in dict.fromkeys(wanted) if t not in st["taught"]]


def mark_taught(state: dict[str, Any], topic_id: str) -> dict[str, Any]:
    st = normal(state)
    if topic_id not in st["taught"]:
        st["taught"].append(topic_id)
    return st


# ---------------------------------------------------------------- after an answer


def record(
    state: dict[str, Any], kind: str, score: float, *, section: int | None = None, start: bool = True, end: bool = True
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """One marked answer. `section` is the design section it was (its latest score is kept);
    `start`/`end` say whether it opened or closed a unit (a coding problem is both). Returns the
    new state and, when a unit closed, what happened: {result, moved: "up"|"down"|None, rung}."""
    st = normal(state)
    k = st[kind]
    if section is not None and 0 <= section < SECTIONS:
        k["sections"][section] = round(score, 3)
    if start:
        k["unit"] = []
    k["unit"] = k["unit"] + [round(score, 3)]
    if not end:
        return st, None
    result = round(sum(k["unit"]) / len(k["unit"]), 3)
    k["unit"] = []
    k["marks"] = (k["marks"] + [result])[-RECENT:]
    before = k["rung"]
    if is_good(result):
        k["good"], k["poor"] = k["good"] + 1, 0
    elif is_poor(result):
        k["good"], k["poor"] = 0, k["poor"] + 1
    else:
        k["good"], k["poor"] = 0, 0
    if kind == "design" and k["rung"] == 1:
        # Rung 1 is passed section by section: every section with a good answer.
        if all(s is not None and is_good(s) for s in k["sections"]):
            k["rung"] = 2
    elif k["good"] >= UP_AFTER and k["rung"] < TOP:
        k["rung"] += 1
    if k["poor"] >= DOWN_AFTER and k["rung"] > 1 and k["rung"] == before:
        k["rung"] -= 1
    moved = "up" if k["rung"] > before else "down" if k["rung"] < before else None
    if moved:
        k["good"], k["poor"] = 0, 0
    return st, {"result": result, "moved": moved, "rung": k["rung"], "name": RUNG_NAMES[kind][k["rung"]]}


def jump(state: dict[str, Any], kind: str, rung: int) -> dict[str, Any]:
    """Choose a rung by hand: the run of results starts again there."""
    if kind not in KINDS or rung not in RUNGS:
        raise ValueError(f"no rung {rung} for {kind}")
    st = normal(state)
    st[kind].update(rung=rung, good=0, poor=0, unit=[])
    return st


def summary(state: dict[str, Any]) -> dict[str, Any]:
    """The ladders as the Interviews page shows them."""
    st = normal(state)
    out: dict[str, Any] = {}
    for kind in KINDS:
        k = st[kind]
        out[kind] = {
            "rung": k["rung"],
            "name": RUNG_NAMES[kind][k["rung"]],
            "good": k["good"],
            "poor": k["poor"],
            "up_after": UP_AFTER,
            "down_after": DOWN_AFTER,
            "marks": k["marks"],
            "rungs": [{"rung": r, "name": RUNG_NAMES[kind][r]} for r in RUNGS],
        }
    out["design"]["sections"] = [
        {"name": n, "score": s, "good": s is not None and is_good(s)}
        for n, s in zip(SECTION_NAMES, st["design"]["sections"], strict=True)
    ]
    out["taught"] = st["taught"]
    return out
