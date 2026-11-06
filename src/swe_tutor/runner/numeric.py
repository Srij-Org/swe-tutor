"""Checking a maths answer typed as a number or an expression.

For a learner strong in maths, writing out an explanation measures writing more than maths; a
number or expression is quick to give and checked exactly. Accepted: plain numbers (0.25, 1e-3,
45%), fractions (3/4), constants and functions (pi, e, sqrt(2)/2, log(8, 2)), ^ for powers,
implicit multiplication (2x) and simple LaTeX from the maths keyboard ($\\frac{1}{2}$,
\\sqrt{2}, \\cdot, \\pi). Answers with variables are compared at random points.
"""

from __future__ import annotations

import math
import random
import re
from functools import cache
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import sympy

DEFAULT_TOLERANCE = 0.01  # relative


@cache
def _parser():
    """sympy, loaded on first use: it takes most of a second to import, and the phone's
    deployment (no maths answers to check) starts faster without it."""
    import sympy
    from sympy.parsing.sympy_parser import (
        convert_xor,
        implicit_multiplication_application,
        parse_expr,
        standard_transformations,
    )

    return sympy, parse_expr, (*standard_transformations, implicit_multiplication_application, convert_xor)


def _from_latex(text: str) -> str:
    text = text.strip().strip("$").strip()
    for _ in range(5):  # innermost first, so fractions and roots can nest
        text = re.sub(r"\\[dt]?frac\{([^{}]*)\}\{([^{}]*)\}", r"((\1)/(\2))", text)
        text = re.sub(r"\\sqrt\[([^\]]+)\]\{([^{}]*)\}", r"root(\2, \1)", text)
        text = re.sub(r"\\sqrt\{([^{}]*)\}", r"sqrt(\1)", text)
    replacements = {r"\cdot": "*", r"\times": "*", r"\pi": "pi", r"\left": "", r"\right": "", r"\ln": "log",
                    r"\log": "log", r"\exp": "exp", r"\infty": "oo", "{": "(", "}": ")", r"\,": "", "−": "-"}
    for old, new in replacements.items():
        text = text.replace(old, new)
    return text


def parse_answer(text: str) -> sympy.Expr | None:
    """The answer as an expression, or None if it can't be read."""
    sympy, parse_expr, transforms = _parser()
    raw = _from_latex(text or "")
    if not raw:
        return None
    percent = raw.endswith("%")
    raw = raw.rstrip("%").replace(",", "") if re.fullmatch(r"[\d,.\s%-]+", raw) else raw.rstrip("%")
    try:
        expr = parse_expr(raw, transformations=transforms, local_dict={"e": sympy.E, "E": sympy.E})
    except Exception:  # sympy raises many kinds of errors on bad input
        return None
    if not isinstance(expr, sympy.Expr):
        return None
    return expr / 100 if percent else expr


def _close(a: complex, b: complex, tolerance: float) -> bool:
    if math.isnan(abs(a)) or math.isnan(abs(b)):
        return False
    return abs(a - b) <= max(tolerance * abs(b), 1e-9)


def equivalent(given: str, expected: str, tolerance: float = DEFAULT_TOLERANCE) -> bool:
    g, e = parse_answer(given), parse_answer(expected)
    if g is None or e is None:
        return False
    tolerance = tolerance if tolerance and tolerance > 0 else DEFAULT_TOLERANCE
    symbols = sorted(g.free_symbols | e.free_symbols, key=str)
    try:
        if not symbols:
            return _close(complex(g.evalf()), complex(e.evalf()), tolerance)
        rng = random.Random(0)
        for _ in range(4):
            point = {s: rng.uniform(0.5, 2.5) for s in symbols}
            if not _close(complex(g.evalf(subs=point)), complex(e.evalf(subs=point)), tolerance):
                return False
        return True
    except (TypeError, ValueError, ZeroDivisionError):
        return False


# Values a worked solution states as results: what follows "=" or "≈" ("3 * 8 * 5 = 120").
_STATED = re.compile(r"[=≈]\s*\$?\s*([-−+]?\d+(?:,\d{3})*(?:\.\d+)?(?:\s*/\s*\d+(?:\.\d+)?)?%?)")
_NUMBER = re.compile(r"[-−]?\d+(?:\.\d+)?(?:/\d+)?")


def stated_results(text: str) -> list[str]:
    return [v.replace("−", "-") for v in _STATED.findall(text or "")]


def worked_answer_disagrees(expected: str, reference: str) -> str | None:
    """The answer a question's worked solution arrives at (the last value it states), when the
    stored answer is none of the values it states: the question contradicts itself. A writer can
    work a problem through correctly and still slip in the answer field (240 for 3 * 8 * 5)."""
    stated = stated_results(reference)
    if not stated or any(equivalent(v, expected) for v in stated):
        return None
    return stated[-1]


def mentions(text: str, value: str) -> bool:
    """Whether a number equal to `value` appears anywhere in the text."""
    return any(equivalent(n.replace("−", "-"), value) for n in _NUMBER.findall(text or ""))
