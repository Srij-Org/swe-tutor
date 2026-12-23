"""The frontend keeps copies of a few backend facts (thresholds, the names of question kinds).
These tests read the TypeScript sources and keep the copies in step, so a new kind can't ship
showing its raw code and the screen can't disagree with the engine about what "right" means."""

import re
import typing
from pathlib import Path

from swe_tutor.engine import mastery
from swe_tutor.engine.session import EXPECTED_SECONDS
from swe_tutor.llm.schemas import ItemKind

FRONTEND = Path(__file__).resolve().parents[1] / "frontend" / "src"
KINDS = set(typing.get_args(ItemKind))


def _ts_number(path: Path, name: str) -> float:
    match = re.search(rf"export const {name} = ([0-9.]+)", path.read_text())
    assert match, f"{name} not found in {path.name}"
    return float(match.group(1))


def _ts_record_keys(path: Path, name: str) -> set[str]:
    """The keys of an exported `Record<string, string>` object literal."""
    body = re.search(rf"export const {name}: Record<string, string> = \{{(.*?)\n\}}", path.read_text(), re.S)
    assert body, f"{name} not found in {path.name}"
    return set(re.findall(r"(\w+):\s*'", body.group(1)))


def test_the_screen_and_the_engine_share_one_meaning_of_right_and_partly_right():
    api = FRONTEND / "api.ts"
    assert _ts_number(api, "CORRECT_SCORE") == mastery.CORRECT_SCORE
    # "Partly right" on screen is exactly the engine's: progress, no re-test, FSRS "Hard".
    assert _ts_number(api, "PARTLY_SCORE") == mastery.PARTLY_SCORE == mastery.FORGOTTEN_BELOW


def test_the_plan_page_offers_as_many_deep_areas_as_the_plan_allows():
    from swe_tutor.curriculum import depth

    assert _ts_number(FRONTEND / "api.ts", "MAX_DEEP_TRACKS") == depth.MAX_DEEP_TRACKS


def test_the_page_starts_in_the_theme_the_app_will_show():
    """index.html picks the theme before the app's script runs: its key and grounds are theme.ts's."""
    theme, page = (FRONTEND / "theme.ts").read_text(), (FRONTEND.parent / "index.html").read_text()
    grounds = re.search(r"BG = \{ dark: '(#\w+)', light: '(#\w+)' \}", theme)
    key = re.search(r"THEME_KEY = '([\w.]+)'", theme)
    assert grounds and key
    assert f"localStorage.getItem('{key[1]}')" in page
    assert set(re.findall(r"background: (#\w+)", page)) == {grounds[1], grounds[2]}
    assert set(re.findall(r"content = '(#\w+)'", page)) == {grounds[2]}


def test_every_place_named_in_settings_or_plan_is_there():
    """Messages and guides say where to go as "Settings → Spending", which has to be a section by that name (nav.ts).
    (The vault's notes mean Obsidian's own Settings; a few guides mean macOS's or another site's.)"""
    nav, root = (FRONTEND / "components" / "nav.ts").read_text(), FRONTEND.parents[1]
    sections = {page: re.findall(rf"^  {page.lower()}\('[\w-]+', '([^']+)'", nav, re.M) for page in ("Settings", "Plan")}
    assert all(sections.values())
    files = [root / "README.md", root / "START-HERE.md", root / ".env.example", *(root / "docs").glob("*.md"),
             *(root / "scripts").glob("*.sh"), *FRONTEND.rglob("*.ts*"),
             *(f for f in (root / "src").rglob("*.py") if f.parent.name != "vault")]
    strays = []
    for file in files:
        text = re.sub(r"[\s*]+", " ", file.read_text())
        for page, place in re.findall(r"(?<!System )(?<!Project )(?<!→ )\b(Settings|Plan) → (.{,40})", text):
            if not re.match(rf"(?:{'|'.join(sections[page])})\b(?! [A-Z])", place):
                strays.append(f"{file.name}: {page} → {place}")
    assert strays == []


def test_every_long_job_has_a_name_on_screen():
    """The header leaves out a kind it hasn't heard of (jobs.ts), so what came of it would never show."""
    from swe_tutor.llm import subject_builder

    sources = "\n".join(f.read_text(encoding="utf-8") for f in (FRONTEND.parents[1] / "src").rglob("*.py"))
    started = {*re.findall(r"jobs\.start\(\s*\"(\w+)\"", sources), subject_builder.JOB}
    named = re.search(r"export type JobKind = (.*)", (FRONTEND / "api.ts").read_text(encoding="utf-8"))
    assert len(started) > 5 and started == set(re.findall(r"'(\w+)'", named[1]))


def test_every_question_kind_has_a_name_on_screen():
    """Without one, a question shows its raw code ("planted bug", "two tier")."""
    assert KINDS - _ts_record_keys(FRONTEND / "labels.ts", "KIND_LABEL") == set()


def test_every_question_kind_has_an_expected_time():
    """It decides when an answer counts as slow (session._slow)."""
    assert KINDS - EXPECTED_SECONDS.keys() == set()


def test_every_model_purpose_has_a_plain_english_name():
    """Settings lists every purpose's model, and Progress' spend names each: both from labels.ts."""
    from swe_tutor.db.settings_store import DEFAULTS

    labels = (FRONTEND / "labels.ts").read_text()
    named = set(re.findall(r"\['(\w+)', ['\"]", labels[labels.index("export const PURPOSES"):]))
    assert set(DEFAULTS["models"]) - named == set()


def test_the_screen_offers_the_accent_colours_the_server_accepts():
    from swe_tutor.curriculum.subjects import ACCENTS

    match = re.search(r"export const ACCENTS = \[(.*?)\] as const", (FRONTEND / "api.ts").read_text())
    assert match and tuple(re.findall(r"'(\w+)'", match.group(1))) == ACCENTS
    css = (FRONTEND / "index.css").read_text()
    for accent in ACCENTS:  # each has its colour for the switcher's dots; all but the palette's own, both themes
        assert f"--subject-{accent}:" in css, accent
        if accent != ACCENTS[0]:
            assert f':root[data-accent="{accent}"]' in css and f':root[data-theme="light"][data-accent="{accent}"]' in css


def test_the_screen_offers_silly_mistake_on_the_steps_the_engine_can_erase():
    from swe_tutor.engine.slip import SLIP_STEPS

    match = re.search(r"export const SLIP_STEPS = \[(.*?)\] as const", (FRONTEND / "api.ts").read_text())
    assert match and set(re.findall(r"'(\w+)'", match.group(1))) == SLIP_STEPS


def test_formulas_are_laid_out_and_styled_by_the_same_katex():
    """rehype-katex lays them out with its own KaTeX; the page styles them with the app's (index.css). Of
    different versions, arrows fell under their letters and powers were drawn full size, with no error."""
    lock = (FRONTEND.parent / "pnpm-lock.yaml").read_text(encoding="utf-8")
    versions = set(re.findall(r"^  katex@([\d.]+):", lock, re.M))
    assert len(versions) == 1, f"hold `katex` in package.json to the range rehype-katex needs: {sorted(versions)}"
