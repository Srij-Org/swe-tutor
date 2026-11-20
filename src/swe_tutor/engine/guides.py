"""The help the interview ladder gives beside a question (engine/ladder.py): for each system design
section, what it's for, an outline of a good answer and a checklist; for coding, the same for each
mode. Written ahead in curriculum/interview/guides.yaml (no model calls)."""

from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

from swe_tutor.config import get_settings

GUIDES_FILE = Path("interview") / "guides.yaml"


def path() -> Path:
    return get_settings().curriculum_dir / GUIDES_FILE


def load() -> dict[str, Any]:
    p = path()
    return _read(p, p.stat().st_mtime) if p.exists() else {}


@lru_cache(maxsize=4)
def _read(p: Path, _mtime: float) -> dict[str, Any]:
    return yaml.safe_load(p.read_text(encoding="utf-8")) or {}


def _entry(raw: dict[str, Any] | None, name: str) -> dict[str, Any] | None:
    if not raw:
        return None
    return {
        "name": str(raw.get("name") or name),
        "goal": str(raw.get("goal") or "").strip(),
        "skeleton": [str(s) for s in raw.get("skeleton") or []],
        "checklist": [str(c) for c in raw.get("checklist") or []],
        "pitfalls": [str(c) for c in raw.get("pitfalls") or []],
    }


def section(index: int, ml: bool = False) -> dict[str, Any] | None:
    """The guide to one system design section (its ML design variant where there is one)."""
    from swe_tutor.engine.ladder import SECTION_NAMES

    sections = load().get("design") or []
    raw = next((s for s in sections if s.get("section") == index), None)
    if raw and ml and raw.get("ml"):
        raw = {**raw, **raw["ml"]}
    return _entry(raw, SECTION_NAMES[index] if 0 <= index < len(SECTION_NAMES) else "")


def coding(mode: str) -> dict[str, Any] | None:
    """The guide for a coding mode (plan, guided, full, timed)."""
    return _entry((load().get("coding") or {}).get(mode), mode)


def problems() -> list[str]:
    """What's wrong with the guides file, for its check (engine/method_import.py)."""
    from swe_tutor.engine.ladder import CODING_MODES, SECTIONS

    data = load()
    out = []
    have = {s.get("section") for s in data.get("design") or []}
    out += [f"guides.yaml: design section {i} is missing" for i in range(SECTIONS) if i not in have]
    for s in data.get("design") or []:
        for key in ("goal", "skeleton", "checklist"):
            if not s.get(key):
                out.append(f"guides.yaml: design section {s.get('section')} needs '{key}'")
    for mode in ("plan", "guided"):
        if mode not in (data.get("coding") or {}):
            out.append(f"guides.yaml: coding mode '{mode}' is missing")
    unknown = set(data.get("coding") or {}) - set(CODING_MODES.values())
    out += [f"guides.yaml: unknown coding mode '{m}'" for m in sorted(unknown)]
    return out
