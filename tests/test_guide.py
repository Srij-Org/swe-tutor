"""The in-app guide (frontend/src/guide/sections.ts) and docs/GUIDE.md say the same things, and every
"Why?" link beside a feature opens a part of the guide that exists."""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend" / "src"


def _sections() -> list[dict[str, str]]:
    text = (FRONTEND / "guide" / "sections.ts").read_text()
    body = text[text.index("export const SECTIONS") : text.index("export const SECTION_IDS")]
    out = []
    for block in re.findall(r"\{\n(.*?)\n  \}", body, re.S):
        fields = dict(re.findall(r"^    (\w+): '((?:[^'\\]|\\.)*)'", block, re.M))
        out.append({k: v.replace("\\'", "'") for k, v in fields.items()})
    return out


def test_the_guide_has_its_parts():
    sections = _sections()
    assert len(sections) >= 20
    assert all({"id", "title", "how", "why"} <= set(s) for s in sections)


def test_every_why_link_opens_a_part_that_exists():
    ids = {s["id"] for s in _sections()}
    used = set()
    for path in FRONTEND.rglob("*.tsx"):
        if ".test." not in path.name:
            used |= set(re.findall(r'<WhyLink id="([^"]+)"', path.read_text()))
    assert len(used) >= 3
    assert used <= ids, used - ids


def test_docs_guide_says_the_same_things():
    doc = (ROOT / "docs" / "GUIDE.md").read_text()
    part = doc[doc.index("## How to use it well") : doc.index("## The pages")]
    for s in _sections():
        assert f"### {s['title']}\n\n{s['how']}" in part, s["id"]
        assert f"*Why it works:* {s['why']}" in part, s["id"]
    assert part.count("\n### ") == len(_sections())  # nothing in the doc the app doesn't have
