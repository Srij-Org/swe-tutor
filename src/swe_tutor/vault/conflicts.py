"""iCloud conflict copies in the vault.

When the Mac rewrites a note while you're editing it on the phone, iCloud keeps both: the second
as "Name 2.md". The tutor never deletes one (it might hold what you wrote); it lists them so you
can merge your text into the real note and delete the copy.
"""

import re
from pathlib import Path

import frontmatter

_COPY = re.compile(r"^(?P<base>.+) (?P<n>\d+)\.md$")


def scan(root: Path, real_notes: set[str] | None = None) -> list[str]:
    """Vault-relative paths of conflict copies of the tutor's notes. `real_notes`: paths that are
    genuine notes even though they look like copies (a topic called "Python 2")."""
    found = []
    if not root.exists():
        return found
    for path in root.rglob("*.md"):
        if ".obsidian" in path.parts or ".trash" in path.parts:
            continue
        m = _COPY.match(path.name)
        rel = path.relative_to(root).as_posix()
        if not m or rel in (real_notes or set()) or not path.with_name(f"{m['base']}.md").exists():
            continue
        try:
            if "tutor_version" in frontmatter.load(path).metadata:
                found.append(rel)
        except (OSError, ValueError):
            continue
    return sorted(found)
