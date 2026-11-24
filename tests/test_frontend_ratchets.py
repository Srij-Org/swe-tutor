"""Ratchets on the frontend's sources: counts that may only fall.

- A `title=` on a plain element is a hint only a mouse can reach (keyboards, touch and most screen
  readers never see it): use `Tip` (components/ui.tsx). The few left repeat text the element already
  shows, cut short, or describe a control that's named another way.
- Colours are CSS variables (index.css), not hex in TypeScript. Monaco's editor themes and the brain's
  three.js scene need literal colours for both themes when they load, and the logo mark is fixed.
- Sizes come from the theme: the small end of the type scale is text-micro / text-label /
  text-compact, never text-[Npx], and other arbitrary px values may only become fewer.

When a count falls, lower its ceiling here so it can't creep back.
"""

import re
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1] / "frontend" / "src"

TITLE = re.compile(r"<[a-z][a-z0-9]*\b[^<>]*?\stitle=", re.S)
HEX = re.compile(r"#[0-9a-fA-F]{3,8}(?![\w-])")
TEXT_PX = re.compile(r"\btext-\[\d+(?:\.\d+)?px\]")
ARBITRARY_PX = re.compile(r"-\[-?\d+(?:\.\d+)?px\]")

MAX_TITLES = 10
HEX_ALLOWED = {
    "components/CodeEditor.tsx": 28,  # Monaco's two editor themes
    "brain/scene.ts": 16,  # the brain's palette, for three.js
    "theme.ts": 2,  # the browser's theme-color before the stylesheet loads
    "components/ui.tsx": 2,  # the logo mark's gradient
    "components/Ambience.tsx": 1,  # a fallback when a variable can't be read
}
MAX_ARBITRARY_PX = 21


def _sources() -> dict[str, str]:
    return {
        # Forward slashes on every platform, as the allowlist is written (Windows gives backslashes).
        f.relative_to(FRONTEND).as_posix(): f.read_text(encoding="utf-8")
        for f in [*FRONTEND.rglob("*.tsx"), *FRONTEND.rglob("*.ts")]
        if ".test." not in f.name and "test" not in f.relative_to(FRONTEND).parts
    }


def test_paths_are_written_as_the_allowlist_writes_them():
    assert "components/Ambience.tsx" in _sources()


def test_hover_only_hints_do_not_come_back():
    found = {path: len(TITLE.findall(text)) for path, text in _sources().items() if TITLE.search(text)}
    assert sum(found.values()) <= MAX_TITLES, f"use Tip, not title= on an element: {found}"


def test_colours_are_variables_outside_the_few_that_need_literals():
    for path, text in _sources().items():
        count = len(HEX.findall(text))
        assert count <= HEX_ALLOWED.get(path, 0), f"{path} has {count} hex colours; use a CSS variable"


def test_text_sizes_come_from_the_type_scale():
    offenders = {path: TEXT_PX.findall(text) for path, text in _sources().items() if TEXT_PX.search(text)}
    assert offenders == {}, "use text-micro (10px), text-label (11px) or text-compact (13px)"


def test_arbitrary_pixel_sizes_only_become_fewer():
    total = sum(len(ARBITRARY_PX.findall(text)) for text in _sources().values())
    assert total <= MAX_ARBITRARY_PX


def test_the_heat_ramp_stops_at_orange():
    """Light stays red and orange, never yellow: the ramp's last stop is --heat-4."""
    ui = (FRONTEND / "components" / "ui.tsx").read_text()
    ramp = re.search(r"export const HEAT_RAMP = '([^']+)'", ui)
    assert ramp, "HEAT_RAMP not found"
    assert not re.search(r"heat-[56]", ramp.group(1))
