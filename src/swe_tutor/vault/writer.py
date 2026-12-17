"""Write the learner's knowledge into an Obsidian vault as plain markdown.

Ownership rules (so the tutor and the learner can both edit notes safely):
- The tutor only rewrites content between `<!-- tutor:start NAME -->` and
  `<!-- tutor:end NAME -->` markers, plus the frontmatter keys it owns.
- Everything else - the "My notes" section, any section or text you add, and your tags -
  belongs to the learner and is never changed. If the learner deletes a tutor block, it is not
  re-added.
- When the tutor's note layout changes (VAULT_VERSION goes up), an older note is rebuilt once
  from the new template, and everything the learner wrote in it is carried over (see `rebuild`).
- Wikilinks mirror the prerequisite graph and the core concepts, so Obsidian's graph view is a
  map of what you know.
"""

import errno
import logging
import os
import re
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import frontmatter
import yaml

from swe_tutor.config import launcher_name
from swe_tutor.vault import obsidian

log = logging.getLogger(__name__)

# Bump when note templates gain sections; existing notes are upgraded on their next write.
VAULT_VERSION = 19  # 18: a folder per subject (vault/layout.py moves the notes). 19: unlocks, graph_size

BLOCK_RE = re.compile(r"<!-- tutor:start (?P<name>[\w-]+) -->\n?(?P<body>.*?)<!-- tutor:end (?P=name) -->", re.DOTALL)
MY_NOTES_HEADING = "## My notes"
MY_NOTES_PLACEHOLDER = (
    "_Write anything here. The tutor never changes this section, and reads it when preparing your lessons._"
)
# Sections the learner writes in, and the placeholder each starts with.
USER_SECTIONS = {
    MY_NOTES_HEADING: MY_NOTES_PLACEHOLDER,
    "## Reflections": "_What clicked today? What's still fuzzy?_",
    "## Build log": "_Decisions, problems and what you learned._",
}
# Headings older layouts put outside tutor blocks; on a rebuild they're the tutor's to drop.
RETIRED_HEADINGS = {"## Lessons", "## My explanation", "## Misconceptions I've had", "## Resources",
                    "## Questions answered", "## Tutor Q&A"}
# Frontmatter keys older layouts wrote and the current one doesn't.
RETIRED_KEYS = ("mastery",)
GITIGNORE = ".obsidian/workspace*\n.obsidian/cache\n.trash/\n.DS_Store\n.*.swe-tmp\n"
# The folders inside each subject's folder (the vault had them at its root before subjects had folders).
FOLDERS = ("Topics", "Concepts", "Lessons", "Tracks", "Sessions", "Projects", "Interviews", "Codebases")
TUTOR_TAG_PREFIXES = ("swe-tutor", "track/", "status/", "lesson", "concept", "session", "project", "needs-work",
                      "interview")
# The tutor's cssclasses (for the notes snippet) start with this; yours are kept alongside.
TUTOR_CLASS_PREFIX = "swe-"


def safe_filename(name: str) -> str:
    return re.sub(r'[\\/:*?"<>|#^\[\]]', "-", name).strip()


def block(name: str, body: str) -> str:
    return f"<!-- tutor:start {name} -->\n{body.rstrip()}\n<!-- tutor:end {name} -->"


def merge_blocks(existing: str, blocks: dict[str, str]) -> str:
    """Replace the bodies of tutor blocks present in `existing`; leave everything else alone."""

    def replace(m: re.Match) -> str:
        name = m.group("name")
        if name not in blocks:
            return m.group(0)
        return block(name, blocks[name])

    return BLOCK_RE.sub(replace, existing)


def _h2_sections(text: str) -> list[tuple[str | None, str]]:
    """Split markdown into (`## heading` or None for the text before the first one, body) pairs.
    Lines inside code fences are never headings."""
    sections: list[tuple[str | None, list[str]]] = [(None, [])]
    fenced = False
    for line in text.splitlines():
        if line.lstrip().startswith(("```", "~~~")):
            fenced = not fenced
        if not fenced and line.startswith("## "):
            sections.append((line.strip(), []))
        else:
            sections[-1][1].append(line)
    return [(h, "\n".join(body)) for h, body in sections]


def rebuild(old: str, fresh: str) -> str:
    """The new layout `fresh`, plus everything the learner wrote in the old note `old`.

    Tutor blocks, the title and the old layout's own headings are dropped. The learner's
    sections (My notes, Reflections, ...) keep their text; any other section or stray text the
    learner added is appended at the end, in its original order.
    """
    learner = BLOCK_RE.sub("", old)
    kept: dict[str, str] = {}
    extra: list[str] = []
    for heading, body in _h2_sections(learner):
        text = body.strip()
        if heading is None:
            text = "\n".join(line for line in text.splitlines() if not line.startswith("# ")).strip()
        if heading in USER_SECTIONS:
            if text and text != USER_SECTIONS[heading]:
                kept[heading] = text
        elif heading is not None and heading not in RETIRED_HEADINGS:
            extra.append(f"{heading}\n{body.strip()}".strip())
        elif text:
            extra.append(text)
    out = fresh
    for heading, text in kept.items():
        placeholder = f"{heading}\n{USER_SECTIONS[heading]}"
        if placeholder in out:
            out = out.replace(placeholder, f"{heading}\n{text}", 1)
        else:
            extra.append(f"{heading}\n{text}")
    if extra:
        out = out.rstrip() + "\n\n" + "\n\n".join(extra) + "\n"
    return out


def quote(text: str) -> str:
    """Prefix every line so multi-line markdown stays inside a blockquote or callout."""
    return "\n".join(f"> {line}" if line else ">" for line in text.strip().splitlines())


def extract_section(body: str, heading: str) -> str:
    """Text under a markdown heading up to the next heading of the same or higher level."""
    level = len(heading) - len(heading.lstrip("#"))
    lines = body.splitlines()
    out, inside = [], False
    for line in lines:
        if line.strip() == heading:
            inside = True
            continue
        if inside and re.match(rf"^#{{1,{level}}}\s", line):
            break
        if inside:
            out.append(line)
    return "\n".join(out).strip()


def _is_tutor_tag(tag: str) -> bool:
    return any(tag == p or tag.startswith(p) for p in TUTOR_TAG_PREFIXES)


# The last failure to write the vault, shown in the app; cleared by the next successful write.
_last_error: str | None = None


def vault_error() -> str | None:
    return _last_error


def error_message(e: OSError, platform: str = sys.platform) -> str:
    """What to tell you when the vault can't be written, with the setting to change where the OS blocks it."""
    if platform == "darwin" and isinstance(e, PermissionError) and e.errno == errno.EPERM:  # privacy protection
        app = launcher_name()  # the name macOS lists it under (an older install's is SWE Tutor)
        return ("macOS is blocking access to your Obsidian vault folder. In System Settings → Privacy & "
                f"Security → Files and Folders, allow {app} to use your Documents folder, then quit and "
                f"reopen {app}.")
    if platform == "win32" and isinstance(e, PermissionError):
        return ("Windows is blocking Personal Tutor from your Obsidian vault folder. If Controlled folder access is on "
                "(Windows Security → Virus & threat protection → Ransomware protection), choose \"Allow an app "
                f"through Controlled folder access\" and add {sys.executable}, then quit and reopen Personal Tutor.")
    return f"Couldn't write to your Obsidian vault: {e}"


def record_error(e: OSError) -> None:
    global _last_error
    _last_error = error_message(e)
    log.warning("vault write failed: %s", e)


# Lines that change on every write without the note changing: a note whose only difference is
# these isn't rewritten (in iCloud, each needless write is a sync, and a chance of a conflict copy
# when you're editing the same note on the phone).
_STAMP = re.compile(r"^(updated: .*|_Updated .*_)$", re.MULTILINE)


def _unstamped(text: str) -> str:
    return _STAMP.sub("", text)


# Windows won't replace a file another program has open (Obsidian, antivirus, a sync client) for a
# moment: try again after these pauses (seconds) before giving up.
RETRY_DELAYS = (0.05, 0.1, 0.25, 0.5, 1.0)


def _atomic_write(path: Path, text: str) -> None:
    """Write beside the file, then move it into place: a sync (iCloud) or a reader never sees a
    half-written note."""
    tmp = path.with_name(f".{path.name}.swe-tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    try:
        for delay in (*RETRY_DELAYS, None):
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                if delay is None:
                    raise
                time.sleep(delay)
    finally:
        tmp.unlink(missing_ok=True)


class Vault:
    def __init__(self, root: Path, git_dir: Path | None = None) -> None:
        self.root = root
        # The vault's history, kept outside it (git and iCloud don't mix); None: root/.git.
        self.git_dir = git_dir

    def _git(self, *args: str) -> list[str]:
        if self.git_dir is None:
            return ["git", *args]
        return ["git", f"--git-dir={self.git_dir}", f"--work-tree={self.root}", *args]

    def has_git(self) -> bool:
        return (self.git_dir or self.root / ".git").exists()

    @property
    def name(self) -> str:
        return self.root.name

    def path(self, rel: str) -> Path:
        return self.root / rel

    def ensure(self) -> None:
        self.root.mkdir(parents=True, exist_ok=True)  # each subject's folders appear with its first notes
        gi = self.root / ".gitignore"
        if not gi.exists():
            gi.write_text(GITIGNORE, encoding="utf-8", newline="\n")
        if self.git_dir is not None and not self.git_dir.exists():
            self.git_dir.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["git", "init", "-q", "--bare", str(self.git_dir)], check=False)
            subprocess.run(["git", f"--git-dir={self.git_dir}", "config", "core.bare", "false"], check=False)
        elif self.git_dir is None and not (self.root / ".git").exists():
            subprocess.run(["git", "init", "-q"], cwd=self.root, check=False)
        obsidian.setup(self.root)  # graph views, bookmarks and the graph CSS snippet (once per version)
        obsidian.setup_iconic(self.root)  # icons by note kind and status, if Iconic is installed
        obsidian.setup_minimal(self.root)  # the Minimal theme's settings, if it's installed
        obsidian.setup_breadcrumbs(self.root)  # trails through prerequisites, if Breadcrumbs is installed
        from swe_tutor.vault import bases

        bases.write_bases(self)  # the Bases views shared by every subject (once per version)

    def write_file(self, rel: str, text: str) -> bool:
        """Write a whole tutor-owned file (e.g. a canvas) if it changed; never fails the caller."""
        global _last_error
        path = self.path(rel)
        try:
            if path.exists() and path.read_text(encoding="utf-8") == text:
                return False
            path.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write(path, text)
        except OSError as e:
            record_error(e)
            return False
        _last_error = None
        return True

    def version_file(self) -> Path:
        return self.root / ".swe-tutor-version"

    def needs_upgrade(self) -> bool:
        try:
            return int(self.version_file().read_text(encoding="utf-8").strip()) < VAULT_VERSION
        except (OSError, ValueError):
            return True

    def mark_upgraded(self) -> None:
        self.version_file().write_text(str(VAULT_VERSION), encoding="utf-8", newline="\n")

    def adopt(self, rel: str, key: str, ids: tuple[str, ...]) -> bool:
        """Before writing a note that isn't there yet: if the same topic or track has a note under
        an old name (renamed in the curriculum), move that one here, so your text comes along,
        and point your links to the old name at the new one. Returns whether a note moved."""
        target = self.path(rel)
        if target.exists() or not target.parent.is_dir():
            return False
        try:
            for old in sorted(target.parent.glob("*.md")):
                if str(frontmatter.load(old).get(key, "")) in ids:
                    break
            else:
                return False
            os.replace(old, target)
            # A link by name, or by a path ending in the note's folder ("Psychology/Topics/Old").
            pattern = re.compile(r"\[\[((?:[^\]|#]*/)?" + re.escape(target.parent.name) + r"/)?" + re.escape(old.stem)
                                 + r"(?=[\]|#])")
            for note in self.root.rglob("*.md"):
                text = note.read_text(encoding="utf-8")
                if old.stem in text and (fixed := pattern.sub(lambda m: "[[" + (m.group(1) or "") + target.stem, text)) != text:
                    _atomic_write(note, fixed)
        except OSError as e:
            record_error(e)
            return False
        log.info("vault: %s renamed to %s", old.name, target.name)
        return True

    def retire(self, rel: str) -> bool:
        """Move a note the tutor no longer writes (its topic left the curriculum, say) into Obsidian's
        trash, `.trash/` (restorable from Obsidian). A note you wrote in or tagged stays where it is.
        Returns whether it moved."""
        path = self.path(rel)
        try:
            post = frontmatter.load(path)
            # A track note's own tag is a bare "track" (the prefix list has only "track/").
            tags = [t for t in post.get("tags") or [] if not _is_tutor_tag(str(t)) and t != "track"]
            yours = rebuild(post.content, "").strip() or tags
            if yours:
                log.info("vault: %s is no longer written by the tutor, but has your notes; kept", rel)
                return False
            target = self.root / ".trash" / rel
            if target.exists():  # retired before: keep that copy too
                target = target.with_stem(f"{target.stem} {datetime.now(UTC):%Y%m%d%H%M%S}")
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(path, target)
        except yaml.YAMLError:  # frontmatter you edited into something that isn't YAML: leave it
            return False
        except OSError as e:
            record_error(e)
            return False
        log.info("vault: %s moved to .trash (no longer in the curriculum)", rel)
        return True

    def write_note(self, rel: str, meta: dict, body_template: str, blocks: dict[str, str]) -> Path | None:
        """Create a note from a template, or update its tutor blocks and frontmatter keys.

        A note written by an older layout version is rebuilt from the template once, keeping
        everything the learner wrote in it. The vault is a projection of the database, so a
        failed write never fails the caller: it's logged and shown in the app (vault_error).
        """
        global _last_error
        try:
            path = self._write_note(rel, meta, body_template, blocks)
        except OSError as e:
            record_error(e)
            return None
        _last_error = None
        return path

    def _write_note(self, rel: str, meta: dict, body_template: str, blocks: dict[str, str]) -> Path:
        path = self.path(rel)
        path.parent.mkdir(parents=True, exist_ok=True)
        meta = {**meta, "tutor_version": VAULT_VERSION}
        fresh = body_template
        for name, body in blocks.items():
            fresh = fresh.replace(f"{{{{{name}}}}}", block(name, body))
        if path.exists():
            post = frontmatter.load(path)
            if int(post.get("tutor_version", 1) or 1) < VAULT_VERSION:
                post.content = rebuild(post.content, fresh)
                for key in RETIRED_KEYS:
                    post.metadata.pop(key, None)
            else:
                post.content = merge_blocks(post.content, blocks)
            for k, v in meta.items():
                if k == "tags":
                    mine = [t for t in (post.get("tags") or []) if not _is_tutor_tag(str(t)) and t not in v]
                    v = list(v) + mine
                elif k == "cssclasses":
                    mine = [c for c in (post.get("cssclasses") or [])
                            if not str(c).startswith(TUTOR_CLASS_PREFIX) and c not in v]
                    v = list(v) + mine
                post[k] = v
        else:
            post = frontmatter.Post(fresh, **meta)
        new = frontmatter.dumps(post, sort_keys=False) + "\n"
        if path.exists() and _unstamped(path.read_text(encoding="utf-8")) == _unstamped(new):
            return path  # nothing changed but the time stamps
        _atomic_write(path, new)
        return path

    def read_section(self, rel: str, heading: str) -> str:
        path = self.path(rel)
        if not path.exists():
            return ""
        text = extract_section(frontmatter.load(path).content, heading)
        return "" if text == MY_NOTES_PLACEHOLDER else text

    def commit(self, message: str) -> bool:
        """Commit all changes in the vault. Returns True if a commit was made."""
        if not self.has_git():
            return False
        subprocess.run(self._git("add", "-A"), cwd=self.root, check=False, capture_output=True)
        status = subprocess.run(self._git("status", "--porcelain"), cwd=self.root, capture_output=True, text=True)
        if not status.stdout.strip():
            return False
        proc = subprocess.run(
            self._git("-c", "user.name=Personal Tutor", "-c", "user.email=tutor@localhost", "commit", "-q", "-m", message),
            cwd=self.root, capture_output=True, text=True,
        )
        if proc.returncode != 0:
            log.warning("vault commit failed: %s", proc.stderr)
        return proc.returncode == 0


class NullVault(Vault):
    """The phone's deployment has no vault (the Mac writes it): every write is a no-op."""

    def ensure(self) -> None:
        pass

    def write_file(self, rel: str, text: str) -> bool:
        return False

    def needs_upgrade(self) -> bool:
        return False

    def mark_upgraded(self) -> None:
        pass

    def adopt(self, rel: str, key: str, ids: tuple[str, ...]) -> bool:
        return False

    def retire(self, rel: str) -> bool:
        return False

    def write_note(self, rel: str, meta: dict, body_template: str, blocks: dict[str, str]) -> Path | None:
        return None

    def read_section(self, rel: str, heading: str) -> str:
        return ""

    def commit(self, message: str) -> bool:
        return False


def now_iso() -> str:
    return datetime.now(UTC).astimezone().strftime("%Y-%m-%d %H:%M")
