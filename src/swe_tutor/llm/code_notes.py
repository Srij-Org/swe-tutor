"""Explanations for the code in lessons (purpose `code_notes`).

Every code block in a lesson is followed straight away by a fenced block tagged `explain`, which the
app shows under the code as "What this code does" (components/Markdown.tsx) and the vault as a folded
callout (vault/notes.py). The lesson writer is asked for them (prompts.LESSON_WRITER); this module
finds code left without one and writes the missing ones in a single call, for a new lesson before
it's saved (generate.store_lesson) and for an older lesson when it's next opened (engine/prepare.py).
"""

import logging
import re
from collections.abc import Callable
from typing import Any

from swe_tutor.llm import prompts
from swe_tutor.llm.client import LLMError, llm
from swe_tutor.llm.schemas import CodeNotes

log = logging.getLogger(__name__)

EXPLAIN = "explain"
NOT_CODE = {EXPLAIN, "mermaid"}  # a diagram is drawn, not read as code
_OPEN = re.compile(r"^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)")


def _blocks(md: str) -> list[tuple[int, int, str, str]]:
    """Fenced blocks as (first line, last line, language, code), by line index."""
    lines, out, i = md.split("\n"), [], 0
    while i < len(lines):
        m = _OPEN.match(lines[i])
        if not m:
            i += 1
            continue
        fence, lang = m.group(1), m.group(2).lower()
        end = i + 1
        while end < len(lines) and not re.match(rf"^ {{0,3}}{re.escape(fence[0])}{{{len(fence)},}}\s*$", lines[end]):
            end += 1
        out.append((i, min(end, len(lines) - 1), lang, "\n".join(lines[i + 1 : end])))
        i = end + 1
    return out


def _needing(md: str) -> list[tuple[int, int, str, str]]:
    """Code blocks with no explain block straight after them (blank lines between are fine)."""
    blocks = _blocks(md)
    lines = md.split("\n")
    out = []
    for n, block in enumerate(blocks):
        if block[2] in NOT_CODE:
            continue
        after = blocks[n + 1] if n + 1 < len(blocks) else None
        between = lines[block[1] + 1 : after[0]] if after else []
        if after and after[2] == EXPLAIN and not any(s.strip() for s in between):
            continue
        out.append(block)
    return out


def unexplained(md: str) -> list[str]:
    """The code of each block that has no explanation."""
    return [code for *_, code in _needing(md)]


_SHOWS = re.compile(r"\n+(?=What it shows:)")


def tidy(note: str) -> str:
    """A blank line before "What it shows:", so markdown doesn't fold it into the list item above."""
    return _SHOWS.sub("\n\n", note.strip())


def _fence(note: str) -> str:
    run = max((len(r) for r in re.findall(r"`{3,}", note)), default=2)
    ticks = "`" * max(3, run + 1)
    return f"{ticks}{EXPLAIN}\n{tidy(note)}\n{ticks}"


def splice(md: str, notes: list[str]) -> str:
    """Put each note in an explain block after its unexplained code block, in order."""
    lines = md.split("\n")
    for (_, last, _, _), note in reversed(list(zip(_needing(md), notes, strict=True))):
        lines[last + 1 : last + 1] = ["", _fence(note)]
    return "\n".join(lines)


def _slots(content: dict[str, Any]) -> list[tuple[str, Callable[[str], None]]]:
    """Every piece of a lesson's markdown that may hold code, with a way to replace it."""
    slots: list[tuple[str, Callable[[str], None]]] = []

    def slot(holder: dict[str, Any], key: str) -> None:
        if isinstance(holder.get(key), str):
            slots.append((holder[key], lambda text: holder.__setitem__(key, text)))

    for part in content.get("parts") or []:
        slot(part, "explanation_md")
        example = part.get("worked_example") or {}
        slot(example, "problem")
        for step in example.get("steps") or []:
            slot(step, "step")
        slot(example, "final_answer")
    if not content.get("parts"):
        slot(content, "explanation_md")  # a lesson from before lessons came in parts
    return slots


def lesson_unexplained(content: dict[str, Any]) -> bool:
    return any(unexplained(text) for text, _ in _slots(content))


def explain_lesson(content: dict[str, Any], topic: str, level: int, language: str = "", *, topic_id: str) -> bool:
    """Write the missing explanations into `content` (a lesson's JSON) in one call. Returns whether
    anything changed; a reply that doesn't match the blocks one for one changes nothing."""
    todo = [(text, put, unexplained(text)) for text, put in _slots(content)]
    todo = [t for t in todo if t[2]]
    if not todo:
        return False
    sections, n = [], 0
    for text, _, codes in todo:
        sections.append(f"Lesson text:\n{text}\n")
        for code in codes:
            n += 1
            sections.append(f"Code block {n} (in the text above):\n{code}\n")
    prompt = (
        f"Lesson: {content.get('title', '')}: {topic}, depth L{level}"
        + (f", in {language}" if language else "")
        + f".\nWrite {n} explanations, one per numbered code block.\n\n"
        + "\n".join(sections)
    )
    notes = llm.structured("code_notes", prompts.CODE_NOTES, prompt, CodeNotes, topic=topic_id).notes
    if len(notes) != n:
        log.warning("code notes: %d explanations for %d code blocks in %s L%d", len(notes), n, topic, level)
        return False
    i = 0
    for text, put, codes in todo:
        put(splice(text, notes[i : i + len(codes)]))
        i += len(codes)
    return True


def try_explain(content: dict[str, Any], topic: str, level: int, language: str = "", *, topic_id: str) -> bool:
    """explain_lesson, but a failure (budget, network) leaves the lesson as it was: it's tried again
    the next time the lesson is opened."""
    try:
        return explain_lesson(content, topic, level, language, topic_id=topic_id)
    except LLMError as e:
        log.info("code notes skipped for %s L%d: %s", topic, level, e)
        return False


def carry(before: dict[str, Any], explained: dict[str, Any], current: dict[str, Any]) -> dict[str, Any]:
    """`current` (the lesson as saved now) with each piece of markdown that was explained, where it
    hasn't changed since `before` was read."""
    for (old, _), (new, _), (now, put) in zip(_slots(before), _slots(explained), _slots(current), strict=False):
        if new != old and now == old:
            put(new)
    return current


def render_notes(md: str, render: Callable[[str], str]) -> str:
    """`md` with each explain block replaced by `render(its text)` (the vault's folded callout)."""
    lines = md.split("\n")
    for first, last, lang, text in reversed(_blocks(md)):
        if lang == EXPLAIN:
            lines[first : last + 1] = render(tidy(text)).split("\n")
    return "\n".join(lines)
