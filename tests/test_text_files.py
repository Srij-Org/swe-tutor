"""Text files are read and written the same way on every OS (docs/plans/windows-support.md, phase 2).

Without an encoding, Python on Windows uses the locale's code page (often cp1252), and text mode
writes CRLF there: bash scripts break and notes and diffs change on every line. So every read
names UTF-8, and every write names UTF-8 and LF. Ruff's PLW1514 only sees calls on values it knows
are Paths, so this walks the code itself.
"""

import ast
from pathlib import Path

from swe_tutor.config import PROJECT_ROOT

SOURCES = sorted([*(PROJECT_ROOT / "src").rglob("*.py"), *(PROJECT_ROOT / "scripts").glob("*.py")])


def _keywords(call: ast.Call) -> set[str]:
    return {k.arg for k in call.keywords if k.arg}


def _text_mode(call: ast.Call, mode_index: int) -> tuple[bool, bool]:
    """(is text mode, writes) from the call's mode argument."""
    mode = next((k.value for k in call.keywords if k.arg == "mode"), None)
    if mode is None and len(call.args) > mode_index:
        mode = call.args[mode_index]
    text = mode.value if isinstance(mode, ast.Constant) and isinstance(mode.value, str) else "r"
    return "b" not in text, any(c in text for c in "wax+")


def problems(path: Path, root: Path = PROJECT_ROOT) -> list[str]:
    found = []
    for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
        if not isinstance(node, ast.Call):
            continue
        func, kw = node.func, _keywords(node)
        need: set[str] = set()
        if isinstance(func, ast.Attribute) and func.attr == "read_text":
            need = {"encoding"}
        elif isinstance(func, ast.Attribute) and func.attr == "write_text":
            need = {"encoding", "newline"}
        elif (
            isinstance(func, ast.Attribute)
            and func.attr == "open"
            and not (isinstance(func.value, ast.Name) and func.value.id in {"os", "webbrowser", "tarfile", "zipfile"})
        ):
            text, writes = _text_mode(node, 0)  # Path.open(mode)
            need = ({"encoding", "newline"} if writes else {"encoding"}) if text else set()
        elif (isinstance(func, ast.Name) and func.id == "open") or (
            isinstance(func, ast.Attribute) and func.attr == "fdopen"
        ):
            text, writes = _text_mode(node, 1)  # open(file, mode), os.fdopen(fd, mode)
            need = ({"encoding", "newline"} if writes else {"encoding"}) if text else set()
        if missing := need - kw:
            rel = path.relative_to(root).as_posix()
            found.append(f"{rel}:{node.lineno} needs {', '.join(sorted(missing))}=")
    return found


def test_every_text_read_and_write_names_its_encoding_and_line_ending():
    found = [p for path in SOURCES for p in problems(path)]
    assert not found, "\n".join(found)


def test_the_check_catches_what_it_should(tmp_path: Path):
    bad = tmp_path / "bad.py"
    bad.write_text(
        "p.read_text()\np.write_text(t, encoding='utf-8')\nopen(f, 'w', encoding='utf-8')\np.open()\n"
        "os.fdopen(fd, 'w')\nopen(f, 'rb')\np.read_text(encoding='utf-8')\n"
        "p.write_text(t, encoding='utf-8', newline='\\n')\n",
        encoding="utf-8",
        newline="\n",
    )
    lines = [p.split(":")[1].split()[0] for p in problems(bad, tmp_path)]
    assert sorted(lines) == ["1", "2", "3", "4", "5"]


def test_lf_survives_a_write_on_any_os(tmp_path: Path):
    path = tmp_path / "x.sh"
    path.write_text("echo a\necho b\n", encoding="utf-8", newline="\n")
    assert path.read_bytes() == b"echo a\necho b\n"
