"""Ratchets on the frontend's sources: counts that may only fall.

- A `title=` on a plain element is a hint only a mouse can reach (keyboards, touch and most screen
  readers never see it): use `Tip` (components/ui.tsx). The few left repeat text the element already
  shows, cut short, or describe a control that's named another way.
- Colours are CSS variables (index.css), not hex in TypeScript. Monaco's editor themes and the brain's
  three.js scene need literal colours for both themes when they load, and the logo mark is fixed.
- Sizes come from the theme: the small end of the type scale is text-micro / text-label /
  text-compact, never text-[Npx], and other arbitrary px values may only become fewer.
- Text you read is 12px or more. Only tick marks and key labels are smaller.

When a count falls, lower its ceiling here so it can't creep back.
"""

import re
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1] / "frontend" / "src"

TAG = re.compile(r"<([A-Za-z][\w.]*)\b")
HEX = re.compile(r"#[0-9a-fA-F]{3,8}(?![\w-])")
TEXT_PX = re.compile(r"\btext-\[\d+(?:\.\d+)?px\]")
ARBITRARY_PX = re.compile(r"-\[-?\d+(?:\.\d+)?px\]")
DRAWN_TEXT = re.compile(r"\bfontSize\s*[:=]\s*[{\"']?\s*(\d+(?:\.\d+)?)")  # a chart's

MAX_TITLES = 8
# Components that pass `title` on to the page; theirs is `tip` (a Tip), so `title=` on them is never right.
TITLE_PASSING = {"Button", "LinkButton"}
HEX_ALLOWED = {
    "components/CodeEditor.tsx": 28,  # Monaco's two editor themes
    "brain/scene.ts": 16,  # the brain's palette, for three.js
    "theme.ts": 2,  # the browser's theme-color before the stylesheet loads
    "components/ui.tsx": 2,  # the logo mark's gradient
    "components/Ambience.tsx": 1,  # a fallback when a variable can't be read
}
MAX_ARBITRARY_PX = 14
SMALLEST_READ = 12
# Marks, not text: a symbol's letter in an outline, a tick box's number, the weekdays beside the study calendar.
TICKS = {"components/codebase/CodeViewer.tsx": 1, "components/session/Catchup.tsx": 1, "pages/Progress.tsx": 1}
# Folds that are gone when you come Back: what an import just did, and a past review in its dialog.
PASSING_FOLDS = {"pages/Codebases.tsx": 1, "pages/Interviews.tsx": 1, "pages/Library.tsx": 1}


def _sources() -> dict[str, str]:
    return {
        # Forward slashes on every platform, as the allowlist is written (Windows gives backslashes).
        f.relative_to(FRONTEND).as_posix(): f.read_text(encoding="utf-8")
        for f in [*FRONTEND.rglob("*.tsx"), *FRONTEND.rglob("*.ts")]
        if ".test." not in f.name and "test" not in f.relative_to(FRONTEND).parts
    }


def test_paths_are_written_as_the_allowlist_writes_them():
    assert "components/Ambience.tsx" in _sources()


def _tags(text: str):
    """Each JSX opening tag's name and attributes, read past `{...}` (so `() => x` doesn't end it)."""
    for m in TAG.finditer(text):
        depth, quote, i = 0, None, m.end()
        while i < len(text):
            c = text[i]
            if quote:
                quote = None if c == quote else quote
            elif c in "\"'`" and (depth or c == '"'):
                quote = c
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
            elif c == ">" and depth == 0:
                break
            i += 1
        yield m.group(1), text[m.end() : i]


def _hover_titles(text: str) -> int:
    return sum(
        1
        for name, attrs in _tags(text)
        if (name[0].islower() or name in TITLE_PASSING) and re.search(r"\stitle=", attrs)
    )


def test_hover_only_hints_do_not_come_back():
    found = {path: n for path, text in _sources().items() if (n := _hover_titles(text))}
    assert sum(found.values()) <= MAX_TITLES, f"use Tip, not title= on an element: {found}"


def test_buttons_take_a_tip_not_a_title():
    assert _hover_titles('<Button onClick={() => go()} title="Hint">') == 1  # read past the arrow
    assert _hover_titles('<PageHeader title="Map" />') == 0  # a heading, not a hint
    found = {
        path: [n for n, a in _tags(text) if n in TITLE_PASSING and re.search(r"\stitle=", a)]
        for path, text in _sources().items()
    }
    assert not any(found.values()), f"pass tip=, not title=: {found}"


def test_colours_are_variables_outside_the_few_that_need_literals():
    for path, text in _sources().items():
        count = len(HEX.findall(text))
        assert count <= HEX_ALLOWED.get(path, 0), f"{path} has {count} hex colours; use a CSS variable"


def test_text_sizes_come_from_the_type_scale():
    offenders = {path: TEXT_PX.findall(text) for path, text in _sources().items() if TEXT_PX.search(text)}
    assert offenders == {}, "use text-label (12px) or text-compact (13px)"


def test_text_you_read_is_at_least_12px():
    ticks = {path: n for path, text in _sources().items() if (n := text.count("text-micro"))}
    assert ticks == TICKS, "text-micro (10px) is for tick marks and key labels: use text-xs or text-label"
    drawn = {path: small for path, text in _sources().items()
             if (small := [n for n in DRAWN_TEXT.findall(text) if float(n) < SMALLEST_READ])}
    assert drawn == {"components/charts.tsx": ["11"]}, "only a chart's axis ticks (axisTick) are smaller"
    css = re.sub(r"/\*.*?\*/", "", (FRONTEND / "index.css").read_text(encoding="utf-8"), flags=re.S)
    rules = re.findall(r"([^{}]+)\{[^{}]*?\bfont-size: ([\d.]+)rem", css)
    assert [rule.strip() for rule, rem in rules if float(rem) * 16 < SMALLEST_READ] == ["kbd"], "only a key's label is smaller"
    scale = re.findall(r"--text-([a-z]+): ([\d.]+)rem", css)
    assert [name for name, rem in scale if float(rem) * 16 < SMALLEST_READ] == ["micro"]


def test_a_pages_folds_are_found_as_you_left_them():
    found = {path: n for path, text in _sources().items() if path.startswith("pages/") and (n := text.count("<details"))}
    assert found == PASSING_FOLDS, "use Fold (components/Fold.tsx), which Back finds as it was left"


def test_arbitrary_pixel_sizes_only_become_fewer():
    total = sum(len(ARBITRARY_PX.findall(text)) for text in _sources().values())
    assert total <= MAX_ARBITRARY_PX


def test_the_day_is_the_one_where_you_are():
    """`toISOString` gives the day in London in winter: in the evening, or further east, the wrong one."""
    found = [path for path, text in _sources().items() if re.search(r"toISOString\(\)\.(slice|substring|split)", text)]
    assert found == [], "use localDay() (text.ts)"


def test_every_wait_that_says_how_long_is_timed():
    """One shown (components/Waiting.tsx) but never timed (waits.ts) would never learn how long it takes here."""
    kind = r"['\"`]([a-z-]+:?)[^'\"`]*['\"`]"  # `mark:${item.kind}` is "mark:"
    shown, timed = set(), set()
    for text in _sources().values():
        shown |= {k for name, attrs in _tags(text) if name == "Waiting" for k in re.findall(r"\bkind=\{?" + kind, attrs)}
        shown |= {k for call in re.findall(r"useWaiting\([^\n]+", text) for k in re.findall(kind + r"(?=,| :)", call)}
        timed |= set(re.findall(r"\b(?:timed|noteWait)\(\s*" + kind, text))
    assert len(timed) > 10 and shown - {"unmarked"} == timed  # ("I don't know": nobody marks it)


def test_the_heat_ramp_stops_at_orange():
    """Light stays red and orange, never yellow: the ramp's last stop is --heat-4."""
    ui = (FRONTEND / "components" / "ui.tsx").read_text()
    ramp = re.search(r"export const HEAT_RAMP = '([^']+)'", ui)
    assert ramp, "HEAT_RAMP not found"
    assert not re.search(r"heat-[56]", ramp.group(1))
