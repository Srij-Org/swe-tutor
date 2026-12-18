"""Comparing what a learner says a program prints with what it really prints.

A missing space or 1 for 1.0 isn't the same as a wrong value, so differences come in three sizes:
layout (spaces around punctuation, quote style, a set's order), a slip (the right values, but a type,
bracket, comma or space in text differs) and a wrong value. Spaces inside quotes are part of the
value. Lines are compared as lists of tokens, so 12 is never taken for 1 2.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import cached_property

LAYOUT_SCORE = 0.9  # right
SLIP_SCORE = 0.75  # partly right
WRONG_CAP = 0.55  # a miss, however many other lines are right: the missed line may be the point

NOTES = {
    "layout": "Right values: only the layout (spacing, quotes or line breaks) differs from what it prints.",
    "slip": "Right values, with a small slip: a type, a bracket, some punctuation or a space differs from what it prints.",
}

_CLASS = re.compile(r"<\s*class\s*=?\s*(['\"]?)([\w.]+)\1\s*>")
_SET = re.compile(r"\{([^{}:()\[\]\n]+)\}")  # flat sets only: a tuple inside keeps its commas
_THOUSANDS = re.compile(r"(?<![\w.,])\d{1,3}(?:,\d{3})+(?![\w,])")
_TOKEN = re.compile(r"""
    (?P<str>(?<!\w)(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")(?!\w))
  | (?P<version>\d+(?:\.\d+){2,})
  | (?P<num>(?:(?<![\w)\]])-)?\d+(?:\.\d*)?(?:e[+-]?\d+)?(?!\w))
  | (?P<word>\w+)
  | (?P<sym>\S)
""", re.VERBOSE)
_TIGHT = set(",:[](){}")  # spaces beside these are layout
_OPEN, _CLOSE = set("[({"), set("])}")
_DROPPED = set(",:;")
_NAMES = {name.lower(): name for name in ("None", "True", "False", "NoneType")}

Token = tuple[str, str]


def normalise(text: str) -> str:
    return "\n".join(line.rstrip() for line in text.strip().splitlines())


def _sort_set(m: re.Match) -> str:
    return "{" + ", ".join(sorted((x.strip() for x in m[1].split(",")), key=lambda x: x.strip("'\""))) + "}"


def _tokens(text: str) -> list[tuple[str, str, bool]]:
    """(kind, text, whether a space or line break comes before it). A string's text is what's inside."""
    out, end = [], 0
    for m in _TOKEN.finditer(text):
        kind = "word" if m.lastgroup == "version" else m.lastgroup or "sym"
        out.append((kind, m[0][1:-1] if kind == "str" else m[0], m.start() > end))
        end = m.end()
    return out


def _number(text: str) -> str:
    """Its value, whatever its type and trailing zeros; 110.00000000000001 is 110."""
    if text.lstrip("-").isdigit():
        return str(int(text))
    value = float(f"{float(text):.12g}")
    return str(int(value)) if value.is_integer() else repr(value)


def _value(kind: str, text: str) -> Token:
    if kind == "num":
        return "num", _number(text)
    if kind == "word":
        return "word", _NAMES.get(text.lower(), text)
    if kind == "sym":
        return "sym", "(" if text in _OPEN else ")" if text in _CLOSE else text
    return kind, text


class _Text:
    """One text (a line, or the whole output) in the forms it's compared in."""

    def __init__(self, text: str):
        self.text = text
        self.tokens = _tokens(_SET.sub(_sort_set, _CLASS.sub(r"<class '\2'>", text)))

    @cached_property
    def layout(self) -> list[Token]:
        out: list[Token] = []
        before = ""
        for kind, text, gap in self.tokens:
            tight = before in _TIGHT or (kind == "sym" and text in _TIGHT)
            if gap and out and not tight:
                out.append(("gap", " "))
            out.append((kind, text))
            before = text if kind == "sym" else "a"
        return out

    @cached_property
    def slips(self) -> list[list[Token]]:
        """Ways to read it with one sort of slip forgiven, without the <class '...'> around a type's
        name. Kept apart, as together they'd let a different value through (['a b'] is not ['a', 'b']).
        Sets as typed, then sorted: {3, 18} is a slip for both [3, 18] and {18, 3.0}."""
        bare = _CLASS.sub(r"\2", self.text)
        return [*_slips(bare), *_slips(_SET.sub(_sort_set, bare))]


def _slips(source: str) -> list[list[Token]]:
    tokens = _tokens(source)

    def unquoted(toks: list[tuple[str, str, bool]], phrases: bool) -> list[Token]:
        """Quotes dropped: from one-word strings, and with `phrases` from any without odd spacing."""
        out: list[Token] = []
        for kind, text, _ in toks:
            inner = _tokens(text) if kind == "str" and text and " ".join(text.split()) == text else []
            if inner and (phrases or len(inner) == 1):
                out += [_value(k, t) for k, t, _ in inner]
            else:
                out.append(_value(kind, text))
        return out

    def unpunctuated(text: str) -> list[Token]:
        kept = [t for t in _tokens(text) if not (t[0] == "sym" and t[1] in _DROPPED)]
        return unquoted(kept, phrases=False)

    joined: list[Token] = []  # spaces inside text dropped, never between two numbers
    bare = False
    for kind, text, _ in tokens:
        value = _value(kind, text)
        if bare and kind in ("word", "num") and (joined[-1][1][-1].isalpha() or text[0].isalpha()):
            joined[-1] = ("word", joined[-1][1] + value[1])
        else:
            joined.append(value)
        bare = kind in ("word", "num")
    return [
        unpunctuated(source),
        unpunctuated(_THOUSANDS.sub(lambda m: m[0].replace(",", ""), source)),
        unquoted(tokens, phrases=True),
        joined,
    ]


def _credit(a: _Text, b: _Text) -> float:
    if a.text == b.text:
        return 1.0
    if a.layout == b.layout:
        return LAYOUT_SCORE
    return SLIP_SCORE if any(x == y for x, y in zip(a.slips, b.slips, strict=True)) else 0.0


@dataclass(frozen=True)
class Match:
    score: float
    kind: str  # exact | layout | slip | wrong

    @property
    def note(self) -> str:
        return NOTES.get(self.kind, "")


def compare(expected: str, given: str) -> Match:
    """How close `given` is to the real output. The worst line sets the mark; with a wrong value, or a
    line missing or extra, it's the share of lines right, up to WRONG_CAP."""
    expected, given = normalise(expected), normalise(given)
    if given == expected:
        return Match(1.0, "exact")
    if not given:
        return Match(0.0, "wrong")
    want = [_Text(x) for x in expected.splitlines()]
    got = [_Text(x) for x in given.splitlines()]
    by_line = min(map(_credit, want, got), default=0.0) if len(want) == len(got) else 0.0
    best = max(by_line, _credit(_Text(expected), _Text(given)))
    if best >= SLIP_SCORE:
        return Match(best, "layout" if best >= LAYOUT_SCORE else "slip")
    # The most credit from lines matched up in order.
    dp = [[0.0] * (len(got) + 1) for _ in range(len(want) + 1)]
    for i, x in enumerate(want):
        for j, y in enumerate(got):
            dp[i + 1][j + 1] = max(dp[i][j] + _credit(x, y), dp[i][j + 1], dp[i + 1][j])
    return Match(min(WRONG_CAP, round(dp[-1][-1] / max(len(want), len(got)), 3)), "wrong")
