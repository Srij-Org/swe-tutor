"""Sync conflict copies in the vault (iCloud, OneDrive, Dropbox).

When the computer rewrites a note while you're editing it on the phone, the sync client keeps both:
the second as "Name 2.md" (iCloud), "Name-PCNAME.md" (OneDrive) or "Name (... conflicted copy ...).md"
(Dropbox). The tutor never deletes one (it might hold what you wrote); it lists them so you
can merge your text into the real note and delete the copy.
"""

import re
from pathlib import Path

import frontmatter

# A sync client's second copy of a note: iCloud "Name 2.md", OneDrive "Name-PCNAME.md" (a Windows
# computer name: capitals, digits and hyphens, up to 15), Dropbox "Name (Sam's conflicted copy ...).md".
_COPIES = [
    re.compile(r"^(?P<base>.+) \d+\.md$"),
    re.compile(r"^(?P<base>.+) \([^()]*conflicted copy[^()]*\)\.md$"),
]
_PC_NAME = re.compile(r"[A-Z0-9][A-Z0-9-]{0,14}")


def _copy_of(path: Path) -> Path | None:
    """The note `path` is a sync conflict copy of, if it is one and that note exists."""
    bases = [m["base"] for pattern in _COPIES if (m := pattern.match(path.name))]
    stem = path.name.removesuffix(".md")
    # OneDrive: the computer name may hold hyphens itself (DESKTOP-4F2K9JQ), so try each split.
    bases += [stem[:i] for i, c in enumerate(stem) if c == "-" and i and _PC_NAME.fullmatch(stem[i + 1:])]
    for base in bases:
        if (original := path.with_name(f"{base}.md")).exists():
            return original
    return None


def scan(root: Path, real_notes: set[str] | None = None) -> list[str]:
    """Vault-relative paths of conflict copies of the tutor's notes. `real_notes`: paths that are
    genuine notes even though they look like copies (a topic called "Python 2")."""
    found = []
    if not root.exists():
        return found
    for path in root.rglob("*.md"):
        if ".obsidian" in path.parts or ".trash" in path.parts:
            continue
        rel = path.relative_to(root).as_posix()
        if rel in (real_notes or set()) or _copy_of(path) is None:
            continue
        try:
            if "tutor_version" in frontmatter.load(path).metadata:
                found.append(rel)
        except (OSError, ValueError):
            continue
    return sorted(found)
