"""Importing a codebase's files written outside the app, with no model calls.

A Claude Code run (the project skill `.claude/skills/codebase-profile`, docs/CODEBASES.md has the
format) reads a repo and writes `data/repos/<slug>/`:

- `profile.yaml`: the repo and its breakdown (overview, architecture, flows, decisions, risks,
  review checklist, the concepts it uses, proposals for ones the curriculum lacks);
- `track.yaml`: its own topics, each requiring the curriculum concepts it relies on;
- `bank/*.yaml`: lessons and questions.

The import is the gate between those files and the app. Every reference to the code is checked
against the repo at the pinned commit (`git show <commit>:<path>`): files and folders exist,
line ranges are inside their file, named symbols appear there, and a quoted snippet's text is
exactly those lines (or is filled in from them, so a quote can't drift from the code). Questions
pass the same mechanical checks as written ones (multiple-choice give-aways, options shuffled).
Anything that fails is reported and left out; the rest is imported:

- the repo (created, or updated unless nothing changed);
- its track, as `imported-track.yaml` (what the curriculum loader reads), then the curriculum sync;
- lessons, and questions once each by `import_key`. A question whose text changed replaces the
  old one; one whose quoted code changed at a new commit while the question didn't is retired and
  reported as stale (it needs rewriting); one no longer in the bank is retired.

`check(dir)` runs it all on a throwaway in-memory database and writes nothing:

    uv run python -m swe_tutor.engine.repo_import --check data/repos/<slug>
"""

import ast
import difflib
import hashlib
import json
import logging
import re
import subprocess
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import (
    IMPORTED_TRACK,
    REPO_TOPIC_PREFIX,
    CurriculumError,
    TrackSpec,
    check_repo_track,
    parse_track,
    repo_track_id,
    validate,
)
from swe_tutor.db.models import Item, Lesson, Repo
from swe_tutor.engine import codebase, reading_path
from swe_tutor.llm import generate
from swe_tutor.llm.schemas import GeneratedItem, LessonContent

log = logging.getLogger(__name__)

KINDS = {"mcq", "two_tier", "short", "scenario", "design", "review_diff", "locate", "trace", "impact", "planted_bug",
         "commit_why", "revert_impact", "evolution", "change"}
# A change task (add a feature, fix a bug, refactor): the files it starts from, at most this many
# and this long in all, and how long it's meant to take.
CHANGE_TASKS = ("feature", "bugfix", "refactor")
MAX_CHANGE_FILES = 6
MAX_CHANGE_LINES = 2000
CHANGE_MINUTES = 25
# The repo's tests as a change task runs them (runner/repo_runner.py): how long a run may take.
TEST_TIMEOUT = 120
MAX_TEST_TIMEOUT = 600
# Questions on the repo's history, and the written kind each is stored and marked as: why a commit
# was made, what reverting it now would break, how something evolved over several commits.
HISTORY_KINDS = {"commit_why": "short", "revert_impact": "scenario", "evolution": "scenario"}
# Kinds a lesson part's check questions may be (quick ones, as for any lesson).
CHECK_KINDS = {"mcq", "two_tier", "short", "locate", "trace"}
WRITTEN_KINDS = {"short", "scenario", "design", "review_diff", "impact"}
AUTHORSHIP_KINDS = ("short", "scenario", "design")
# A question's mode when it doesn't say: what kind of thing it practises.
KIND_MODE = {"impact": "navigate", "change": "navigate", "planted_bug": "review", "review_diff": "review",
             **dict.fromkeys(HISTORY_KINDS, "history")}
# Interviewer exchanges: the round they're marked as, and their default time.
EXCHANGE_MINUTES = {"knowledge": 6, "design": 15}
# A real PR's diff, as a review question, stays readable: narrow it with pr.files when it's longer.
MAX_DIFF_LINES = 400
# Where an impact question's symbol is used, as listed in its model answer.
MAX_CALLERS = 30
PROVENANCE = ("documented", "history", "inferred")
TOPIC_KINDS = ("architecture", "module", "flow", "decision", "concept", "history")
SEVERITIES = ("low", "medium", "high")
# Repo tracks sort after the curriculum's and never compete with it for daily new topics.
TRACK_ORDER = 1000
TRACK_WEIGHT = 0.1
MAX_SNIPPET_LINES = 80
INFERRED_NOTE = ("No one wrote down why this was done: give the most likely reason the code suggests, "
                 "and what in the code points to it.")
CHECKS = {
    "mcq": "2+ options, a valid answer_index, and no option that gives the answer away (the right one much longer "
           "than the rest, or named in the explanation by position)",
    "two_tier": "options and reasons with valid indexes, and none that gives the answer away",
    "short": "it needs a rubric",
    "scenario": "it needs a rubric",
    "design": "it needs a rubric",
    "review_diff": "it needs a rubric and a ```diff block in the prompt",
}
POINT_DIMENSIONS = {"accuracy", "depth", "tradeoffs", "requirements", "architecture", "scaling", "reliability",
                    "communication", "approach", "edge_cases", "data_model", "api"}


@dataclass
class Problem:
    file: str
    where: str
    message: str

    def __str__(self) -> str:
        return f"{self.file}: {self.where}: {self.message}"


@dataclass
class ImportReport:
    slug: str = ""
    created: bool = False
    updated: bool = False
    unchanged: bool = False
    questions_added: int = 0
    questions_retired: int = 0
    stale: list[str] = field(default_factory=list)
    lessons_added: int = 0
    topics: int = 0
    errors: list[Problem] = field(default_factory=list)
    warnings: list[Problem] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {"slug": self.slug, "created": self.created, "updated": self.updated, "unchanged": self.unchanged,
                "topics": self.topics, "questions_added": self.questions_added,
                "questions_retired": self.questions_retired, "stale": self.stale, "lessons_added": self.lessons_added,
                "errors": [str(e) for e in self.errors], "warnings": [str(w) for w in self.warnings]}


# ---------------------------------------------------------------- the code at the pinned commit


class CodeAtCommit:
    """Read-only access to the repo's files at one commit (git, cached)."""

    def __init__(self, path: Path, commit: str) -> None:
        self.path, self.commit = path, commit
        self._files: dict[str, list[str] | None] = {}
        self._trees: dict[str, bool] = {}

    def _git(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(self.path), *args], capture_output=True, text=True, timeout=30,
                              errors="replace")

    def valid(self) -> str | None:
        """Why the repo can't be read at that commit, or None."""
        if not self.path.is_dir():
            return f"folder not found: {self.path}"
        if not re.fullmatch(r"[0-9a-f]{7,40}", self.commit or ""):
            return "repo.commit must be the commit's sha"
        out = self._git("rev-parse", "--verify", "--quiet", f"{self.commit}^{{commit}}")
        if out.returncode != 0:
            return f"commit {self.commit} isn't in the repo at {self.path} (is it a git repo, with that commit?)"
        self.commit = out.stdout.strip()
        return None

    def lines(self, file: str) -> list[str] | None:
        file = file.strip().removeprefix("./")
        if file not in self._files:
            out = self._git("show", f"{self.commit}:{file}")
            self._files[file] = out.stdout.splitlines() if out.returncode == 0 else None
        return self._files[file]

    def is_dir(self, folder: str) -> bool:
        folder = folder.strip().rstrip("/")
        if folder not in self._trees:
            out = self._git("ls-tree", "-d", "--name-only", self.commit, folder)
            self._trees[folder] = out.returncode == 0 and out.stdout.strip() == folder
        return self._trees[folder]

    def has_commit(self, sha: str) -> bool:
        return bool(re.fullmatch(r"[0-9a-f]{7,40}", sha or "")) and \
            self._git("cat-file", "-e", f"{sha}^{{commit}}").returncode == 0

    def files(self) -> list[str]:
        out = self._git("ls-tree", "-r", "--name-only", self.commit)
        return out.stdout.splitlines() if out.returncode == 0 else []

    def users_of(self, symbol: str) -> list[str]:
        """Files that name a symbol (as a whole word) at the commit: who calls or uses it."""
        name = symbol.strip().removesuffix("()").split(".")[-1].split("::")[-1]
        if not re.fullmatch(r"[A-Za-z_$][\w$]*", name):
            return []
        out = self._git("grep", "-l", "-w", "-F", "-e", name, self.commit, "--")
        if out.returncode not in (0, 1):
            return []
        return sorted(line.split(":", 1)[1] for line in out.stdout.splitlines() if ":" in line)

    def diff(self, base: str, head: str, paths: list[str]) -> str | None:
        out = self._git("diff", "--no-color", f"{base}..{head}", "--", *paths)
        return out.stdout if out.returncode == 0 else None

    def commit_info(self, sha: str) -> dict[str, Any] | None:
        """A commit as git has it: its full sha, date, subject and the files it changed (a root
        commit's too). None if it isn't in the repo."""
        if not self.has_commit(sha):
            return None
        out = self._git("show", "-s", "--format=%H%x00%cI%x00%s", sha)
        full, date, subject = (out.stdout.strip().split("\x00") + ["", ""])[:3]
        changed = self._git("diff-tree", "--no-commit-id", "--name-only", "-r", "--root", full)
        return {"sha": full, "date": date, "subject": subject, "files": changed.stdout.splitlines()}

    def is_ancestor(self, sha: str, of: str | None = None) -> bool:
        """Whether a commit is `of` (the pinned one by default) or came before it."""
        return self._git("merge-base", "--is-ancestor", sha, of or self.commit).returncode == 0

    def commit_count(self) -> int:
        """Commits up to the pinned one, merges aside (in a shallow clone, the ones fetched)."""
        out = self._git("rev-list", "--count", "--no-merges", self.commit)
        return int(out.stdout.strip()) if out.returncode == 0 and out.stdout.strip().isdigit() else 0

    def commit_diff(self, sha: str, paths: list[str]) -> str | None:
        """What one commit changed (against its first parent; a root commit's whole content)."""
        out = self._git("show", "--no-color", "--format=", "--first-parent", sha, "--", *paths)
        return out.stdout if out.returncode == 0 else None


def _has_symbol(lines: list[str], symbol: str) -> bool:
    """A symbol (function, class, variable; the last part of a dotted name) appears in the text as a word."""
    name = symbol.strip().removesuffix("()").split(".")[-1].split("::")[-1]
    return bool(name) and re.search(rf"(?<![\w$]){re.escape(name)}(?![\w$])", "\n".join(lines)) is not None


class Grounding:
    """Checks every reference to the code in one file, recording problems on the report."""

    def __init__(self, code: CodeAtCommit, report: ImportReport, file: str) -> None:
        self.code, self.report, self.file = code, report, file

    def error(self, where: str, message: str) -> None:
        self.report.errors.append(Problem(self.file, where, message))

    def ref(self, raw: Any, where: str, need_lines: bool = False) -> dict[str, Any] | None:
        """{file, start?, end?, symbol?} checked; a folder (ending in /) may be named alone."""
        if isinstance(raw, str):
            raw = {"file": raw}
        if not isinstance(raw, dict) or not str(raw.get("file") or "").strip():
            self.error(where, "a code reference needs a 'file'")
            return None
        file = str(raw["file"]).strip().removeprefix("./")
        if file.endswith("/"):
            if not self.code.is_dir(file):
                self.error(where, f"folder '{file}' isn't in the repo at {self.code.commit[:10]}")
                return None
            return {"file": file}
        lines = self.code.lines(file)
        if lines is None:
            self.error(where, f"file '{file}' isn't in the repo at {self.code.commit[:10]}")
            return None
        out: dict[str, Any] = {"file": file}
        start, end = raw.get("start"), raw.get("end")
        if start is not None or end is not None or need_lines:
            try:
                start, end = int(start), int(end if end is not None else start)
            except (TypeError, ValueError):
                self.error(where, f"'{file}' needs start and end line numbers")
                return None
            if not 1 <= start <= end <= len(lines):
                self.error(where, f"lines {start}-{end} aren't inside '{file}' ({len(lines)} lines)")
                return None
            out.update(start=start, end=end)
        if raw.get("symbol"):
            scope = lines[out["start"] - 1:out["end"]] if "start" in out else lines
            if not _has_symbol(scope, str(raw["symbol"])):
                self.error(where, f"'{raw['symbol']}' isn't in '{file}'" + (f" lines {start}-{end}" if "start" in out
                                                                           else ""))
                return None
            out["symbol"] = str(raw["symbol"]).strip()
        return out

    def refs(self, raw: Any, where: str) -> list[dict[str, Any]]:
        out = []
        for i, r in enumerate(raw or []):
            if isinstance(r, dict) and (r.get("commit") or r.get("pr") or r.get("url")):
                ev = self.evidence(r, f"{where}[{i}]")
                if ev:
                    out.append(ev)
                continue
            checked = self.ref(r, f"{where}[{i}]")
            if checked:
                out.append(checked)
        return out

    def evidence(self, raw: dict[str, Any], where: str) -> dict[str, Any] | None:
        """A commit or a PR (or a doc URL) a reason rests on."""
        if raw.get("commit"):
            if not self.code.has_commit(str(raw["commit"])):
                self.error(where, f"commit {raw['commit']} isn't in the repo")
                return None
            return {"commit": str(raw["commit"]), "note": _clean(raw.get("note"))}
        url = str(raw.get("pr") or raw.get("url") or "")
        if not url.startswith("https://"):
            self.error(where, "a PR or link must be an https:// URL")
            return None
        return {"pr" if raw.get("pr") else "url": url, "note": _clean(raw.get("note"))}

    def snippet(self, raw: Any, where: str) -> dict[str, Any] | None:
        """A quote of the code: its lines, with the text exactly as in the file (filled in if not given)."""
        ref = self.ref(raw, where, need_lines=True)
        if ref is None:
            return None
        if ref["end"] - ref["start"] + 1 > MAX_SNIPPET_LINES:
            self.error(where, f"a snippet is at most {MAX_SNIPPET_LINES} lines")
            return None
        actual = self.code.lines(ref["file"])[ref["start"] - 1:ref["end"]]
        given = raw.get("text") if isinstance(raw, dict) else None
        if given is not None and _norm(given) != _norm("\n".join(actual)):
            self.error(where, f"the quoted text isn't what '{ref['file']}' lines {ref['start']}-{ref['end']} say at "
                       f"{self.code.commit[:10]}: quote it exactly (or leave text out and it's filled in)")
            return None
        text = "\n".join(actual)
        return {**ref, "text": text, "sha": hashlib.sha1(text.encode()).hexdigest()[:12],
                "lang": _lang(ref["file"])}


def _norm(text: str) -> str:
    return "\n".join(line.rstrip() for line in str(text).strip("\n").splitlines())


LANGS = {".py": "python", ".ts": "ts", ".tsx": "tsx", ".js": "js", ".jsx": "jsx", ".go": "go", ".rs": "rust",
         ".java": "java", ".kt": "kotlin", ".rb": "ruby", ".sql": "sql", ".yaml": "yaml", ".yml": "yaml",
         ".json": "json", ".sh": "bash", ".md": "markdown", ".c": "c", ".h": "c", ".cpp": "cpp", ".cs": "csharp",
         ".swift": "swift", ".php": "php", ".toml": "toml", ".css": "css", ".html": "html", ".scala": "scala"}


def _lang(file: str) -> str:
    return LANGS.get(Path(file).suffix.lower(), "")


def render_snippet(s: dict[str, Any]) -> str:
    """A snippet as markdown, headed by where it's from; in a lesson, its `explain` text follows in an
    ```explain fence (what each line does and why, then "What it shows:")."""
    md = f"`{s['file']}` lines {s['start']}-{s['end']}:\n\n```{s.get('lang', '')}\n{s['text']}\n```"
    if s.get("explain"):
        md += f"\n\n```explain\n{s['explain']}\n```"
    return md


def lesson_snippet(ground: Grounding, raw: Any, where: str) -> dict[str, Any] | None:
    """A lesson's snippet with its `explain` text. Missing, it's a warning (older banks still import);
    one that would close its fence (a triple backtick) is an error. Questions' snippets carry none:
    an explanation under a prompt could give the answer away."""
    s = ground.snippet(raw, where)
    if s is None:
        return None
    explain = _text(raw.get("explain")) if isinstance(raw, dict) else ""
    if not explain:
        ground.report.warnings.append(Problem(ground.file, where, "no 'explain': say what each line does and why, "
                                              "then 'What it shows:'"))
        return s
    if "```" in explain:
        ground.error(where, "'explain' can't hold a code fence: use single backticks only")
        return None
    return {**s, "explain": explain}


def _clean(v: Any) -> str:
    return " ".join(str(v or "").split())


def _text(v: Any) -> str:
    return str(v or "").strip()


# ---------------------------------------------------------------- reading the files


@dataclass
class RepoFiles:
    folder: Path
    slug: str
    digest: str
    profile: dict[str, Any]
    track: dict[str, Any]
    lessons: list[tuple[str, dict[str, Any]]]
    questions: list[tuple[str, dict[str, Any]]]
    # Bank files that couldn't be read: while any can't, nothing is retired for being missing (its
    # questions may only be unreadable, not gone).
    unreadable: list[str] = field(default_factory=list)


def read_files(folder: Path, report: ImportReport) -> RepoFiles | None:
    slug = folder.name
    report.slug = slug
    if slug != codebase.slugify(slug):
        report.errors.append(Problem(slug, "folder", "the folder name is the slug: lowercase letters, digits and "
                                     "dashes"))
        return None
    parts: dict[str, Any] = {}
    digest = hashlib.sha256()
    for name in ("profile.yaml", "track.yaml"):
        path = folder / name
        if not path.exists():
            if name == "track.yaml" and ((parts.get("profile.yaml") or {}).get("repo") or {}).get("track"):
                parts[name] = {}  # folded into an existing track: it may only add the page's extras
                continue
            report.errors.append(Problem(slug, name, "missing"))
            return None
        raw = path.read_bytes()
        digest.update(raw)
        try:
            parts[name] = yaml.safe_load(raw) or {}
        except yaml.YAMLError as e:
            report.errors.append(Problem(slug, name, f"not valid YAML: {e}"))
            return None
    lessons, questions, unreadable = [], [], []
    for path in sorted((folder / "bank").glob("*.y*ml")):
        raw = path.read_bytes()
        digest.update(path.name.encode() + raw)
        try:
            data = yaml.safe_load(raw) or {}
        except yaml.YAMLError as e:
            report.errors.append(Problem(f"bank/{path.name}", "file", f"not valid YAML: {e}"))
            unreadable.append(path.name)
            continue
        lessons += [(f"bank/{path.name}", lesson) for lesson in data.get("lessons") or []]
        questions += [(f"bank/{path.name}", q) for q in data.get("questions") or []]
    return RepoFiles(folder, slug, digest.hexdigest()[:16], parts["profile.yaml"], parts["track.yaml"], lessons,
                     questions, unreadable)


def resolve_path(files: RepoFiles) -> tuple[str, str, Path]:
    """(source, location, the folder the code is read from): a URL's clone in the repo's folder."""
    repo = files.profile.get("repo") or {}
    location = _text(repo.get("location"))
    if location.startswith(("https://", "git@")):
        return "url", location, files.folder / "clone"
    return "path", location, Path(location).expanduser()


# ---------------------------------------------------------------- the breakdown


def build_breakdown(files: RepoFiles, ground: Grounding, graph_topics: set[str]) -> dict[str, Any]:
    """The profile's breakdown, every code reference checked; what fails is reported and left out."""
    p = files.profile
    report = ground.report
    out: dict[str, Any] = {}
    ov = p.get("overview") or {}
    out["overview"] = {
        "one_line": _clean(ov.get("one_line"))[:300], "what_it_does": _text(ov.get("what_it_does")),
        "stack": [{"name": _clean(s.get("name")), "why": _text(s.get("why")),
                   "evidence": ground.refs(s.get("evidence"), f"overview.stack[{i}].evidence")}
                  for i, s in enumerate(ov.get("stack") or []) if isinstance(s, dict) and s.get("name")],
        "glossary": [{"term": _clean(g.get("term")), "meaning": _text(g.get("meaning"))}
                     for g in ov.get("glossary") or [] if isinstance(g, dict) and g.get("term")],
    }
    arch = p.get("architecture") or {}
    modules = []
    for i, m in enumerate(arch.get("modules") or []):
        where = f"architecture.modules[{i}]"
        if not isinstance(m, dict) or not m.get("id") or not m.get("name"):
            ground.error(where, "a module needs an id and a name")
            continue
        modules.append({
            "id": _clean(m["id"]), "name": _clean(m["name"]), "role": _text(m.get("role")),
            "paths": [r["file"] for r in ground.refs(m.get("paths"), f"{where}.paths")],
            "depends_on": [_clean(d) for d in m.get("depends_on") or []],
            "key_files": [{**r, "why": _text(k.get("why") if isinstance(k, dict) else "")}
                          for k in m.get("key_files") or []
                          if (r := ground.ref(k, f"{where}.key_files"))],
            "deep_dive": _text(m.get("deep_dive")),
            "snippets": [sn for j, raw in enumerate(m.get("snippets") or [])
                         if (sn := ground.snippet(raw, f"{where}.snippets[{j}]"))],
        })
    ids = {m["id"] for m in modules}
    for m in modules:
        unknown = [d for d in m["depends_on"] if d not in ids]
        if unknown:
            report.warnings.append(Problem("profile.yaml", f"module {m['id']}", f"depends on unknown {unknown}"))
            m["depends_on"] = [d for d in m["depends_on"] if d in ids]
    out["architecture"] = {
        "summary": _text(arch.get("summary")), "diagram": _text(arch.get("diagram")), "modules": modules,
        "reading_order": [{**({"module": r["module"]} if isinstance(r, dict) and r.get("module") in ids else
                              (ref if (ref := ground.ref(r, f"architecture.reading_order[{i}]")) else {})),
                           "why": _text(r.get("why") if isinstance(r, dict) else "")}
                          for i, r in enumerate(arch.get("reading_order") or [])],
    }
    out["architecture"]["reading_order"] = [r for r in out["architecture"]["reading_order"] if len(r) > 1]
    flows = []
    for i, f in enumerate(p.get("flows") or []):
        where = f"flows[{i}]"
        if not isinstance(f, dict) or not f.get("id") or not f.get("name"):
            ground.error(where, "a flow needs an id and a name")
            continue
        steps = []
        for j, st in enumerate(f.get("steps") or []):
            ref = ground.ref(st, f"{where}.steps[{j}]")
            if ref:
                steps.append({**ref, "what": _text(st.get("what") if isinstance(st, dict) else "")})
        if len(steps) < 2:
            ground.error(where, "a flow needs at least two steps that check out")
            continue
        flows.append({"id": _clean(f["id"]), "name": _clean(f["name"]), "trigger": _text(f.get("trigger")),
                      "steps": steps, "diagram": _text(f.get("diagram"))})
    out["flows"] = flows
    decisions = []
    for i, d in enumerate(p.get("decisions") or []):
        where = f"decisions[{i}]"
        if not isinstance(d, dict) or not d.get("id") or not d.get("title"):
            ground.error(where, "a decision needs an id and a title")
            continue
        prov = _clean(d.get("provenance")).lower()
        evidence = ground.refs(d.get("evidence"), f"{where}.evidence")
        if prov not in PROVENANCE:
            report.warnings.append(Problem("profile.yaml", where, f"provenance '{prov}' unknown: shown as inferred"))
            prov = "inferred"
        if prov == "history" and not any("commit" in e or "pr" in e for e in evidence):
            report.warnings.append(Problem("profile.yaml", where, "'history' needs a commit or PR as evidence: shown "
                                           "as inferred"))
            prov = "inferred"
        if prov == "documented" and not evidence:
            report.warnings.append(Problem("profile.yaml", where, "'documented' needs the doc or comment it's in: "
                                           "shown as inferred"))
            prov = "inferred"
        decisions.append({"id": _clean(d["id"]), "title": _clean(d["title"]), "decision": _text(d.get("decision")),
                          "why": _text(d.get("why")), "provenance": prov, "evidence": evidence,
                          "alternatives": [_text(a) for a in d.get("alternatives") or []],
                          "tradeoffs": [_text(t) for t in d.get("tradeoffs") or []]})
    out["decisions"] = decisions
    risks = []
    for i, r in enumerate(p.get("risks") or []):
        if not isinstance(r, dict) or not r.get("title"):
            continue
        sev = _clean(r.get("severity")).lower()
        risks.append({"title": _clean(r["title"]), "severity": sev if sev in SEVERITIES else "medium",
                      "why": _text(r.get("why")), "what_to_check": _text(r.get("what_to_check")),
                      "where": ground.refs(r.get("where"), f"risks[{i}].where")})
    out["risks"] = risks
    out["review_checklist"] = [_text(c) for c in p.get("review_checklist") or [] if _text(c)]
    concepts = []
    for i, c in enumerate(p.get("concepts") or []):
        tid = c.get("topic_id") if isinstance(c, dict) else c
        if tid not in graph_topics or str(tid).startswith(REPO_TOPIC_PREFIX):
            report.warnings.append(Problem("profile.yaml", f"concepts[{i}]", f"unknown topic '{tid}': left out (a "
                                           "concept the curriculum lacks goes under proposals)"))
            continue
        concepts.append({"topic_id": tid, "why": _text(c.get("why") if isinstance(c, dict) else ""),
                         "where": ground.refs(c.get("where") if isinstance(c, dict) else [], f"concepts[{i}].where")})
    out["concepts"] = concepts
    out["history"] = build_history(p.get("history"), ground, {d["id"] for d in decisions})
    out["tests"] = build_tests(p.get("tests"), ground)
    # A proposal the curriculum already has (added for this repo, or by anything else) counts as added.
    out["proposals"] = [{**pr, "status": "added" if pr["id"] in graph_topics else pr.get("status") or "proposed"}
                        for pr in p.get("proposals") or [] if isinstance(pr, dict) and pr.get("id")]
    return out


def build_tests(raw: Any, ground: Grounding) -> dict[str, Any] | None:
    """How the repo's own tests run, for change tasks: setup (run once, with network, when you
    press Prepare: installing dependencies) and the command (run on each change, with none)."""
    if not isinstance(raw, dict):
        return None
    command = _text(raw.get("command"))
    if not command:
        ground.error("tests", "tests needs a command (and usually a setup that installs what it needs)")
        return None
    try:
        timeout = int(raw.get("timeout") or TEST_TIMEOUT)
    except (TypeError, ValueError):
        timeout = TEST_TIMEOUT
    keep = [_clean(k) for k in raw.get("keep") or [".venv", "node_modules"] if _clean(k)]
    return {"setup": _text(raw.get("setup")), "command": command, "timeout": max(5, min(timeout, MAX_TEST_TIMEOUT)),
            "keep": keep}


def _repo_path(path: str) -> str | None:
    """A path inside the repo, as written relative to its root, or None if it would leave it (or
    touch .git)."""
    p = str(path or "").strip().replace("\\", "/")
    parts = [x for x in p.split("/") if x not in ("", ".")]
    if not p or p.startswith("/") or ".." in parts or not parts or parts[0] == ".git":
        return None
    return "/".join(parts)


def _change(ground: Grounding, q: dict[str, Any], where: str) -> dict[str, Any] | None:
    """A change task's own parts, checked: the task, the real files it starts from, and the
    hidden checks run beside the repo's tests."""
    task = _clean(q.get("task")).lower()
    if task not in CHANGE_TASKS:
        ground.error(where, f"task must be one of {', '.join(CHANGE_TASKS)}")
        return None
    raw_files = q.get("files") or []
    if not raw_files or len(raw_files) > MAX_CHANGE_FILES:
        ground.error(where, f"a change task needs the files it starts from: 1-{MAX_CHANGE_FILES} of them")
        return None
    files: dict[str, str] = {}
    for i, f in enumerate(raw_files):
        ref = ground.ref(f if isinstance(f, dict) else {"file": f}, f"{where}.files[{i}]")
        if ref is None:
            return None
        if ref["file"].endswith("/"):
            ground.error(where, f"files are files, not a folder: {ref['file']}")
            return None
        files[ref["file"]] = "\n".join(ground.code.lines(ref["file"]) or [])
    if sum(t.count("\n") + 1 for t in files.values()) > MAX_CHANGE_LINES:
        ground.error(where, f"its files are over {MAX_CHANGE_LINES} lines in all: start from fewer")
        return None
    checks = None
    if q.get("checks"):
        raw = q["checks"]
        path = _repo_path(raw.get("file") if isinstance(raw, dict) else "")
        text = str(raw.get("text") or "") if isinstance(raw, dict) else ""
        if path is None or not text.strip():
            ground.error(where, "checks needs {file, text}: a test file inside the repo, with its code")
            return None
        if path.endswith(".py"):
            try:
                ast.parse(text)
            except SyntaxError as e:
                ground.error(where, f"checks.text isn't valid Python: {e.msg} (line {e.lineno})")
                return None
        checks = {"file": path, "text": text}
    follow_ups = [{"question": _text(f.get("question")), "answer": _text(f.get("answer")),
                   "points": [_clean(p) for p in f.get("points") or [] if _clean(p)]}
                  for f in (q.get("follow_ups") or [])[:3] if isinstance(f, dict) and _text(f.get("question"))]
    return {"task": task, "files": files, "checks": checks, "plan": {"follow_ups": follow_ups},
            "commit": ground.code.commit, "minutes": int(q.get("minutes") or CHANGE_MINUTES)}


def build_history(raw: Any, ground: Grounding, decision_ids: set[str]) -> dict[str, Any] | None:
    """The repo's history: every commit up to the pinned one, grouped into eras, each saying what
    it did and why. Every sha is checked to be in that history, and its date, subject and the
    files it changed come from git, never from the writer."""
    if not isinstance(raw, dict):
        return None
    report = ground.report
    eras, seen = [], set()
    for i, e in enumerate(raw.get("eras") or []):
        where = f"history.eras[{i}]"
        if not isinstance(e, dict) or not e.get("id") or not e.get("name"):
            ground.error(where, "an era needs an id and a name")
            continue
        commits = []
        for j, c in enumerate(e.get("commits") or []):
            cw = f"{where}.commits[{j}]"
            sha = _clean(c.get("sha") if isinstance(c, dict) else c)
            info = ground.code.commit_info(sha)
            if info is None:
                ground.error(cw, f"commit {sha or '(none)'} isn't in the repo")
                continue
            if not ground.code.is_ancestor(info["sha"]):
                ground.error(cw, f"commit {sha} comes after the pinned commit (or off its branch): not its history")
                continue
            if info["sha"] in seen:
                ground.error(cw, f"commit {sha} is listed twice")
                continue
            seen.add(info["sha"])
            c = c if isinstance(c, dict) else {}
            prov = _clean(c.get("provenance")).lower() or "history"
            if prov not in PROVENANCE:
                report.warnings.append(Problem("profile.yaml", cw, f"provenance '{prov}' unknown: shown as inferred"))
                prov = "inferred"
            pr = _clean(c.get("pr"))
            commits.append({**info, "what": _text(c.get("what")), "why": _text(c.get("why")), "provenance": prov,
                            **({"pr": pr} if pr.startswith("https://") else {})})
        unknown = [d for d in e.get("decisions") or [] if _clean(d) not in decision_ids]
        for d in unknown:
            report.warnings.append(Problem("profile.yaml", where, f"decision '{d}' isn't in the breakdown"))
        eras.append({"id": _clean(e["id"]), "name": _clean(e["name"]), "summary": _text(e.get("summary")),
                     "decisions": [_clean(d) for d in e.get("decisions") or [] if _clean(d) in decision_ids],
                     "commits": commits})
    total = ground.code.commit_count()
    if len(seen) < total:
        report.warnings.append(Problem("profile.yaml", "history", f"{total - len(seen)} of {total} commits aren't in "
                                       "any era: give each at least a one-line 'what'"))
    return {"summary": _text(raw.get("summary")), "eras": eras, "covered": len(seen), "total": total}


def _history_ask(ground: Grounding, q: dict[str, Any], ask: str, where: str) -> tuple[list[dict], str, str] | None:
    """The commits a history question asks about, checked, and what goes under its prompt: one
    commit's diff (why it was made; what reverting it breaks), or several as a timeline, oldest
    first (how something evolved). Returns (commits, prompt text, a note for the model answer)."""
    shas = [_clean(s) for s in q.get("commits") or []] if ask == "evolution" else \
        ([_clean(q["commit"])] if q.get("commit") else [])
    if ask == "evolution" and len(shas) < 2:
        ground.error(where, "an evolution question needs at least two commits")
        return None
    if not shas:
        ground.error(where, f"a {ask} question needs commit: the sha it asks about")
        return None
    commits = []
    for sha in shas:
        info = ground.code.commit_info(sha)
        if info is None:
            ground.error(where, f"commit {sha} isn't in the repo")
            return None
        if not ground.code.is_ancestor(info["sha"]):
            ground.error(where, f"commit {sha} comes after the pinned commit")
            return None
        commits.append(info)
    if ask == "evolution":
        # Oldest first: a commit comes after every listed one that's its ancestor.
        before = {c["sha"]: sum(ground.code.is_ancestor(o["sha"], c["sha"]) for o in commits) for c in commits}
        commits.sort(key=lambda c: before[c["sha"]])
        timeline = "\n".join(f"- {c['date'][:10]} `{c['sha'][:7]}` {c['subject']}" for c in commits)
        return commits, f"\n\nThe commits, oldest first:\n\n{timeline}", ""
    c = commits[0]
    paths = [str(f).strip() for f in q.get("files") or [] if str(f).strip()]
    diff = ground.code.commit_diff(c["sha"], paths)
    if not diff or not diff.strip():
        ground.error(where, "the commit's diff is empty" + (" for those files" if paths else ""))
        return None
    if diff.count("\n") > MAX_DIFF_LINES:
        ground.error(where, f"the commit's diff is {diff.count(chr(10))} lines: narrow it with files (at most "
                     f"{MAX_DIFF_LINES})")
        return None
    text = f"\n\nCommit `{c['sha'][:7]}` ({c['date'][:10]}): {c['subject']}\n\n```diff\n{diff.rstrip(chr(10))}\n```"
    note = ""
    if ask == "revert_impact":
        still = [f for f in c["files"] if ground.code.lines(f) is not None]
        note = "\n\nThis commit changed " + (", ".join(f"`{f}`" for f in still) + ", still in the code today."
                                               if still else "files that are no longer in the code.")
    return commits, text, note


# ---------------------------------------------------------------- the track


def build_track(files: RepoFiles, report: ImportReport, base: list[TrackSpec], modes: list[str],
                profile: dict[str, Any]) -> tuple[dict[str, Any], TrackSpec] | None:
    """The repo's track as the loader reads it, checked against the curriculum: targets set by the
    modes, and the extras the page shows (kind, module) kept beside."""
    data = dict(files.track)
    tid = repo_track_id(files.slug)
    data.setdefault("id", tid)
    name = _clean((files.profile.get("repo") or {}).get("name")) or files.slug
    data.setdefault("name", name)
    topics = []
    for i, t in enumerate(data.get("topics") or []):
        if not isinstance(t, dict):
            continue
        t = {k: v for k, v in t.items() if k != "files"}  # a codebase's files are its own, not this app's
        kind = _clean(t.get("kind")).lower()
        if kind and kind not in TOPIC_KINDS:
            report.warnings.append(Problem("track.yaml", f"topics[{i}]", f"kind '{kind}' unknown"))
        t["target_level"] = codebase.topic_target(modes, t.get("max_level"))
        topics.append(t)
    data.update(topics=topics, order=TRACK_ORDER, weight=TRACK_WEIGHT,
                default_required_level=int(data.get("default_required_level") or 1),
                default_target_level=codebase.target_for(modes) or 1)
    try:
        track = parse_track(data)
        check_repo_track(track, files.slug)
        validate([*base, track])
    except (CurriculumError, KeyError, TypeError, ValueError) as e:
        report.errors.append(Problem("track.yaml", "track", str(e)))
        return None
    modules = {m["id"] for m in profile.get("architecture", {}).get("modules", [])}
    for t in topics:
        if t.get("module") and t["module"] not in modules:
            report.warnings.append(Problem("track.yaml", t["id"], f"module '{t['module']}' isn't in the breakdown"))
        _check_covers(t, profile, report)
    return data, track


def _check_covers(topic: dict[str, Any], profile: dict[str, Any], report: ImportReport) -> None:
    """A topic's `covers`: the breakdown's modules, flows, decisions and eras it teaches (the
    Interview prep coverage map). Ids the breakdown lacks are left out, with a warning."""
    if "covers" not in topic:
        return
    known = ({m["id"] for m in profile.get("architecture", {}).get("modules", [])}
             | {f["id"] for f in profile.get("flows", [])} | {d["id"] for d in profile.get("decisions", [])}
             | {e["id"] for e in (profile.get("history") or {}).get("eras", [])})
    raw = topic["covers"] if isinstance(topic["covers"], list) else [topic["covers"]]
    covers = [c for c in (_clean(x) for x in raw) if c]
    unknown = [c for c in covers if c not in known]
    if unknown:
        report.warnings.append(Problem("track.yaml", topic.get("id", "topic"),
                                       f"covers {', '.join(unknown)}: not a module, flow, decision or era"))
    topic["covers"] = [c for c in covers if c in known]


# ---------------------------------------------------------------- questions and lessons


def _rubric(raw: Any, graph_topics: set[str], file: str, where: str,
            report: ImportReport) -> tuple[list[str], list[str | None]]:
    """Rubric points, and the curriculum topic each is evidence for (None: just the question's own)."""
    points, topics = [], []
    for i, r in enumerate(raw or []):
        point, ref = (r.get("point"), r.get("topic_id")) if isinstance(r, dict) else (r, None)
        if not _clean(point):
            continue
        if ref:
            topic, _, level = str(ref).partition("@")
            if topic not in graph_topics or topic.startswith(REPO_TOPIC_PREFIX):
                report.warnings.append(Problem(file, f"{where}.rubric[{i}]", f"unknown curriculum topic '{topic}': "
                                               "the point counts only for the question's own topic"))
                ref = None
            elif not level and isinstance(r, dict) and r.get("level"):
                ref = f"{topic}@{int(r['level'])}"
        points.append(_clean(point)[:500])
        topics.append(str(ref) if ref else None)
    return points, topics


def _bug(ground: Grounding, raw: Any, where: str) -> dict[str, Any] | None:
    """A planted bug: a real stretch of code with one line changed. Checked: the lines are in the
    file, the changed line is inside them, and the change really changes it."""
    if not isinstance(raw, dict):
        ground.error(where, "a planted_bug needs bug: {file, start, end, line, replace}")
        return None
    ref = ground.ref({k: raw.get(k) for k in ("file", "start", "end")}, where, need_lines=True)
    if ref is None:
        return None
    try:
        line = int(raw.get("line"))
    except (TypeError, ValueError):
        line = 0
    if not ref["start"] <= line <= ref["end"]:
        ground.error(where, f"bug.line must be inside lines {ref['start']}-{ref['end']}")
        return None
    if ref["end"] - ref["start"] + 1 > MAX_SNIPPET_LINES:
        ground.error(where, f"a planted bug's code is at most {MAX_SNIPPET_LINES} lines")
        return None
    real = ground.code.lines(ref["file"])[ref["start"] - 1:ref["end"]]
    original = real[line - ref["start"]]
    replace = str(raw.get("replace") if raw.get("replace") is not None else "")
    if replace.strip() == original.strip():
        ground.error(where, "bug.replace must change the line")
        return None
    buggy = list(real)
    buggy[line - ref["start"]] = replace
    text = "\n".join(real)
    return {**ref, "line": line, "original": original, "lines": buggy, "lang": _lang(ref["file"]),
            "sha": hashlib.sha1(text.encode()).hexdigest()[:12]}


def _excerpt_diff(ground: Grounding, raw: Any, where: str) -> dict[str, Any] | None:
    """A change to real code for review: its lines as they are, and `after`, as a unified diff with
    the file's own line numbers."""
    if not isinstance(raw, dict) or raw.get("after") is None:
        ground.error(where, "diff needs {file, start, end, after}")
        return None
    ref = ground.ref({k: raw.get(k) for k in ("file", "start", "end")}, where, need_lines=True)
    if ref is None:
        return None
    before = ground.code.lines(ref["file"])[ref["start"] - 1:ref["end"]]
    after = str(raw["after"]).rstrip("\n").split("\n")
    if [b.rstrip() for b in before] == [a.rstrip() for a in after]:
        ground.error(where, "diff.after is the same as the code")
        return None
    out = []
    for line in difflib.unified_diff(before, after, f"a/{ref['file']}", f"b/{ref['file']}", lineterm=""):
        m = re.match(r"^@@ -(\d+)(,\d+)? \+(\d+)(,\d+)? @@(.*)$", line)
        if m:  # difflib counts from the excerpt: shift to the file's own lines
            off = ref["start"] - 1
            line = f"@@ -{int(m[1]) + off}{m[2] or ''} +{int(m[3]) + off}{m[4] or ''} @@{m[5]}"
        out.append(line)
    text = "\n".join(before)
    return {**ref, "diff": "\n".join(out), "sha": hashlib.sha1(text.encode()).hexdigest()[:12]}


def _pr(ground: Grounding, raw: Any, where: str) -> dict[str, Any] | None:
    """A real merged PR as a review: its diff between two commits in the repo, and what its
    reviewers raised (the run reads them with gh)."""
    if not isinstance(raw, dict):
        return None
    url = str(raw.get("url") or "")
    if not re.fullmatch(r"https://github\.com/[^/]+/[^/]+/pull/\d+/?", url):
        ground.error(where, "pr.url must be a GitHub pull request URL")
        return None
    base, head = _clean(raw.get("base")), _clean(raw.get("head"))
    for name, sha in (("base", base), ("head", head)):
        if not ground.code.has_commit(sha):
            ground.error(where, f"pr.{name} {sha or '(none)'} isn't in the repo: fetch it (git fetch origin {sha})")
            return None
    paths = [str(f).strip() for f in raw.get("files") or [] if str(f).strip()]
    diff = ground.code.diff(base, head, paths)
    if not diff or not diff.strip():
        ground.error(where, "the PR's diff is empty" + (" for those files" if paths else ""))
        return None
    if diff.count("\n") > MAX_DIFF_LINES:
        ground.error(where, f"the PR's diff is {diff.count(chr(10))} lines: narrow it with pr.files (at most "
                     f"{MAX_DIFF_LINES})")
        return None
    raised = [_clean(r) for r in raw.get("raised") or [] if _clean(r)]
    return {"url": url, "title": _clean(raw.get("title")), "base": base, "head": head, "files": paths,
            "raised": raised, "diff": diff.rstrip("\n"), "sha": hashlib.sha1(diff.encode()).hexdigest()[:12]}


def code_shas(ground: Grounding, q: dict[str, Any], where: str) -> list[str] | None:
    """The fingerprints of all the real code a question shows (snippets, a planted bug's lines, a
    diff's lines): when any changes at a new commit, the question is stale. None if one no longer checks out."""
    shas = []
    for i, raw in enumerate(q.get("snippets") or []):
        s = ground.snippet(raw, f"{where}.snippets[{i}]")
        if s is None:
            return None
        shas.append(s["sha"])
    for key, fn in (("bug", _bug), ("diff", _excerpt_diff), ("pr", _pr)):
        if q.get(key):
            got = fn(ground, q[key], f"{where}.{key}")
            if got is None:
                return None
            shas.append(got["sha"])
    if q.get("kind") == "change":  # the files a change task starts from
        for f in q.get("files") or []:
            lines = ground.code.lines(str(f.get("file") if isinstance(f, dict) else f))
            if lines is None:
                return None
            shas.append(hashlib.sha1("\n".join(lines).encode()).hexdigest()[:12])
    return shas


def _points(raw: Any, graph_topics: set[str], file: str, where: str, report: ImportReport) -> list[dict[str, Any]]:
    """Interviewer-exchange points ({point, dimension, topic_id, tier}), as interview drills mark them."""
    points = []
    for i, p in enumerate(raw or []):
        p = {"point": p} if isinstance(p, str) else p
        if not isinstance(p, dict) or not _clean(p.get("point")):
            continue
        topic = str(p.get("topic_id") or "").partition("@")[0] or None
        if topic is not None and topic not in graph_topics:
            report.warnings.append(Problem(file, f"{where}[{i}]", f"unknown topic '{topic}': counts for the question's own"))
            topic = None
        dim = _clean(p.get("dimension")).lower() or "accuracy"
        points.append({"point": _clean(p["point"])[:500], "dimension": dim if dim in POINT_DIMENSIONS else "accuracy",
                       "topic_id": topic, "tier": max(1, min(3, int(p.get("tier") or 1)))})
    return points


def build_item(files: RepoFiles, repo_id: int | None, q: dict[str, Any], file: str, ground: Grounding,
               topics: dict[str, int], graph_topics: set[str], decisions: dict[str, dict[str, Any]],
               check_only_kinds: set[str] | None = None, need_key: bool = True) -> Item | None:
    """One question, checked: its references to the code, its kind's checks, its topic and level,
    its mode, and (from L4) the interviewer's follow-ups."""
    report = ground.report
    key = _clean(q.get("import_key"))
    where = f"questions[{key or '?'}]"
    if need_key and not key:
        ground.error(where, "needs an import_key (unique in the repo's bank)")
        return None
    kind, topic_id = _clean(q.get("kind")), _clean(q.get("topic_id"))
    allowed = check_only_kinds or KINDS
    if kind not in allowed:
        ground.error(where, f"kind must be one of {', '.join(sorted(allowed))}")
        return None
    if topic_id not in topics:
        ground.error(where, f"topic_id '{topic_id}' isn't one of the repo's topics")
        return None
    try:
        level = int(q.get("level") or 1)
    except (TypeError, ValueError):
        level = 0
    if not 1 <= level <= 5:
        ground.error(where, "level must be 1-5")
        return None
    if level > topics[topic_id]:
        report.warnings.append(Problem(file, where, f"L{level} is deeper than its topic goes (max L{topics[topic_id]})"))
    mode = _clean(q.get("mode")).lower() or KIND_MODE.get(kind, "mastery")
    if mode not in codebase.QUESTION_MODES:
        ground.error(where, f"mode must be one of {', '.join(codebase.QUESTION_MODES)}")
        return None
    if reading_path.chapter_id((files.profile.get("repo") or {}).get("reading")) and (
            kind in reading_path.BANNED_KINDS or mode in reading_path.BANNED_MODES):
        ground.error(where, "a reading chapter is read, traced and defended: this question is a change or from git history")
        return None
    snippets = [s for i, raw in enumerate(q.get("snippets") or [])
                if (s := ground.snippet(raw, f"{where}.snippets[{i}]"))]
    if len(snippets) != len(q.get("snippets") or []):
        return None
    if mode == "authorship":
        # Own every line: explaining code you built with AI help, so it's said in words, about
        # code that's quoted (walk me through it) or a decision in the breakdown (why this library).
        if kind not in AUTHORSHIP_KINDS:
            ground.error(where, f"an Own every line question is answered in words: {', '.join(AUTHORSHIP_KINDS)}")
            return None
        if not snippets and not q.get("decision"):
            ground.error(where, "an Own every line question needs the code it asks about (snippets) or the "
                         "decision it asks about (decision)")
            return None
    decision = decisions.get(_clean(q.get("decision"))) if q.get("decision") else None
    if q.get("decision") and decision is None:
        report.warnings.append(Problem(file, where, f"decision '{q['decision']}' isn't in the breakdown"))
    inferred = bool(decision and decision["provenance"] == "inferred")
    if inferred and kind in ("mcq", "two_tier"):
        ground.error(where, f"decision '{decision['id']}' is inferred (no one wrote down why), so it can't have one "
                     "right option: ask it as short or scenario, marked on a plausible reason")
        return None
    prompt = _text(q.get("prompt"))
    if inferred:
        prompt = f"{prompt}\n\n*{INFERRED_NOTE}*"
    if snippets:
        prompt = prompt + "\n\n" + "\n\n".join(render_snippet(s) for s in snippets)
    rubric, rubric_topics = _rubric(q.get("rubric"), graph_topics, file, where, report)
    reference = _text(q.get("reference_answer"))
    data_extra: dict[str, Any] = {}
    shas = [s["sha"] for s in snippets]
    lines: list[str] = []
    if kind in HISTORY_KINDS:
        asked = _history_ask(ground, q, kind, where)
        if asked is None:
            return None
        commits, shown, note = asked
        prompt += shown
        reference += note
        data_extra["history"] = {"ask": kind, "commits": [c["sha"] for c in commits]}
        kind = HISTORY_KINDS[kind]  # marked as the written kind it is
    if kind == "locate":
        answers = []
        for i, a in enumerate(q.get("answers") or []):
            raw = a if isinstance(a, dict) else dict(zip(("file", "symbol"), str(a).replace("::", ":").split(":", 1),
                                                         strict=False))
            ref = ground.ref(raw, f"{where}.answers[{i}]")
            if ref is None:
                return None
            answers.append(f"{ref['file']}:{ref['symbol']}" if ref.get("symbol") else ref["file"])
        if not answers:
            ground.error(where, "a locate question needs answers: the file (or file:symbol) it's in")
            return None
        data_extra["answers"] = answers
    if kind == "trace":
        for i, st in enumerate(q.get("steps") or []):
            ref = ground.ref(st, f"{where}.steps[{i}]")
            if ref is None:
                return None
            what = _clean(st.get("what")) if isinstance(st, dict) else ""
            loc = f"{ref['file']}" + (f" `{ref['symbol']}`" if ref.get("symbol") else "")
            lines.append(f"{what} ({loc})" if what else loc)
        if len(lines) < 3 or len(set(lines)) != len(lines):
            ground.error(where, "a trace needs at least 3 distinct steps")
            return None
    if kind == "impact":
        target = ground.ref(q.get("target"), f"{where}.target")
        if target is None:
            return None
        if not target.get("symbol"):
            ground.error(where, "an impact question needs target: {file, symbol}: the thing that changes")
            return None
        users = ground.code.users_of(target["symbol"])
        data_extra["target"] = target
        data_extra["callers"] = users[:MAX_CALLERS]
        found = ", ".join(f"`{u}`" for u in users[:MAX_CALLERS]) + (" and more" if len(users) > MAX_CALLERS else "")
        reference += f"\n\nAt this commit, `{target['symbol']}` is named in: {found or 'only its own file'}."
    if kind == "planted_bug":
        bug = _bug(ground, q.get("bug"), f"{where}.bug")
        if bug is None:
            return None
        shas.append(bug["sha"])
        # The code is shown by the app as lines to pick from (item_payload), so not in the prompt too.
        prompt += f"\n\n`{bug['file']}` lines {bug['start']}-{bug['end']}, with one line changed."
        data_extra.update(lines=bug["lines"], start=bug["start"], bug_line=bug["line"] - bug["start"] + 1,
                          original=bug["original"], file=bug["file"])
        reference = (f"Line {bug['line']} was `{bug['lines'][bug['line'] - bug['start']].strip()}`; the code has "
                     f"`{bug['original'].strip()}`.\n\n{reference}").strip()
    if kind == "review_diff":
        if q.get("pr"):
            pr = _pr(ground, q["pr"], f"{where}.pr")
            if pr is None:
                return None
            shas.append(pr["sha"])
            title = pr["title"] or "this pull request"
            prompt += f"\n\n[{title}]({pr['url']}):\n\n```diff\n{pr['diff']}\n```"
            rubric += [f"{r} (raised in the PR's review)" for r in pr["raised"]]
            rubric_topics += [None] * len(pr["raised"])
            data_extra["pr"] = {k: pr[k] for k in ("url", "title", "base", "head", "files", "raised")}
            data_extra["capstone"] = True
        elif q.get("diff"):
            d = _excerpt_diff(ground, q["diff"], f"{where}.diff")
            if d is None:
                return None
            shas.append(d["sha"])
            prompt += f"\n\n```diff\n{d['diff']}\n```"
        else:
            ground.error(where, "a review_diff here is built from the code: give diff: {file, start, end, after} or "
                         "pr: {url, base, head, raised}")
            return None
    if kind == "change":
        change = _change(ground, q, where)
        if change is None:
            return None
        data_extra.update(change)
        shas += [hashlib.sha1(t.encode()).hexdigest()[:12] for t in change["files"].values()]
        prompt += "\n\nStart from " + ", ".join(f"`{f}`" for f in change["files"]) + "."
    if kind in ("impact", "planted_bug", "change") and not rubric:
        ground.error(where, f"a {kind} question needs a rubric: what a right explanation says")
        return None
    if q.get("follow_ups") and kind != "change":  # a change task's are asked of its plan
        if kind not in WRITTEN_KINDS:
            ground.error(where, "follow-ups need a written kind (short, scenario, design, impact, review_diff)")
            return None
        if level < codebase.exchange_from(mode):
            report.warnings.append(Problem(file, where, f"follow-ups are asked from L{codebase.exchange_from(mode)}: "
                                           "below that it's a normal question"))
        rnd = "design" if kind == "design" else "knowledge"
        points = _points([{"point": r, "topic_id": t} for r, t in zip(rubric, rubric_topics, strict=True)],
                         graph_topics, file, f"{where}.rubric", report)
        follow_ups = [{"question": _text(f.get("question")), "answer": _text(f.get("answer")),
                       "points": _points(f.get("points"), graph_topics, file, f"{where}.follow_ups[{i}]", report)}
                      for i, f in enumerate(q["follow_ups"][:4]) if isinstance(f, dict) and _text(f.get("question"))]
        data_extra["interview"] = {"round": rnd, "points": points, "follow_ups": follow_ups,
                                   "provenance": "codebase", "minutes": int(q.get("minutes") or EXCHANGE_MINUTES[rnd])}
    fields = {
        "kind": kind, "difficulty": q.get("difficulty", 2), "prompt": prompt,
        "choices": q.get("choices") or [], "answer_index": q.get("answer_index", -1),
        "reasons": q.get("reasons") or [], "reason_index": q.get("reason_index", -1),
        "expected_output": "", "parsons_lines": lines, "starter_code": "", "tests": "",
        "reference_answer": reference, "rubric": rubric,
        "explanation": _text(q.get("explanation")), "concepts": q.get("concepts") or [],
        "key_concept": _clean(q.get("key_concept")),
    }
    try:
        g = GeneratedItem.model_validate(fields)
    except ValidationError as e:
        ground.error(where, f"doesn't fit the question format: {e.errors()[0]['msg']}")
        return None
    if kind in ("short", "scenario", "design", "review_diff", "mcq", "two_tier"):
        checked = generate.validate_item(g, offline=True)
        if checked is None:
            ground.error(where, f"failed the {kind} checks: {CHECKS[kind]}")
            return None
        g = checked
    row = generate._to_row(topic_id, level, g, "claude-code")
    if kind == "planted_bug":
        row.data["lines"] = data_extra["lines"]  # in order: it's the code to read, not lines to arrange
    concept_topics = []
    for ref in q.get("concept_topics") or []:
        topic = str(ref).partition("@")[0]
        if topic in graph_topics and not topic.startswith(REPO_TOPIC_PREFIX):
            concept_topics.append(str(ref))
        else:
            report.warnings.append(Problem(file, where, f"concept topic '{ref}' unknown: left out"))
    row.repo_id = repo_id
    row.data = {**row.data, **data_extra, **({"import_key": key} if key else {}), "repo": files.slug,
                "mode": mode, "snippets": snippets, "rubric_topics": rubric_topics, "concept_topics": concept_topics,
                "source_hash": _hash(q), "sha": _hash(shas),
                **({"decision": decision["id"], "provenance": decision["provenance"]} if decision else {})}
    return row


def _hash(value: Any) -> str:
    return hashlib.sha1(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()[:12]


def build_lesson(files: RepoFiles, raw: dict[str, Any], file: str, ground: Grounding, topics: dict[str, int],
                 graph_topics: set[str], decisions: dict[str, dict[str, Any]]) -> tuple[str, int, dict, list[Item]] | None:
    """A lesson in parts (as the app's own: a short explanation, a worked example, then check
    questions), with its snippets rendered into the parts. Returns (topic, level, content, checks)."""
    topic_id = _clean(raw.get("topic_id"))
    where = f"lessons[{topic_id or '?'} L{raw.get('level', '?')}]"
    if topic_id not in topics:
        ground.error(where, f"topic_id '{topic_id}' isn't one of the repo's topics")
        return None
    try:
        level = int(raw.get("level") or 1)
    except (TypeError, ValueError):
        level = 0
    if not 1 <= level <= 5:
        ground.error(where, "level must be 1-5")
        return None
    parts, checks = [], []
    for i, part in enumerate(raw.get("parts") or []):
        pw = f"{where}.parts[{i}]"
        snippets = [sn for j, raw_s in enumerate(part.get("snippets") or [])
                    if (sn := lesson_snippet(ground, raw_s, f"{pw}.snippets[{j}]"))]
        if len(snippets) != len(part.get("snippets") or []):
            return None
        explanation = _text(part.get("explanation_md"))
        if snippets:
            explanation += "\n\n" + "\n\n".join(render_snippet(s) for s in snippets)
        part_checks = []
        for j, q in enumerate(part.get("questions") or []):
            q = {**q, "topic_id": topic_id, "level": level, "import_key": q.get("import_key") or
                 f"lesson:{topic_id}:{level}:{i}:{j}"}
            item = build_item(files, None, q, file, ground, topics, graph_topics, decisions, CHECK_KINDS)
            if item is None:
                return None
            item.data = {**item.data, "part": i, "skill": _clean(part.get("skill"))}
            part_checks.append(item)
        checks.append(part_checks)
        parts.append({"skill": _clean(part.get("skill")), "explanation_md": explanation,
                      "worked_example": part.get("worked_example") or {"problem": "", "steps": [], "final_answer": ""},
                      "questions": []})
    content = {"title": _clean(raw.get("title")) or topic_id, "hook": _text(raw.get("hook")), "parts": parts,
               "key_takeaways": [_text(t) for t in raw.get("key_takeaways") or []],
               "common_mistakes": [_text(m) for m in raw.get("common_mistakes") or []]}
    try:
        LessonContent.model_validate(content)
    except ValidationError as e:
        ground.error(where, f"doesn't fit the lesson format: {e.errors()[0]['loc']} {e.errors()[0]['msg']}")
        return None
    if not 1 <= len(parts) <= 4:
        ground.error(where, "a lesson has 1-4 parts")
        return None
    return topic_id, level, {**content, "source_hash": _hash(raw)}, [c for cs in checks for c in cs]


# ---------------------------------------------------------------- importing


def import_repo(db: Session, folder: Path, curriculum_dir: Path, additions: Path | None,
                write_files: bool = True) -> ImportReport:
    """Create or update the repo from its folder. Idempotent: nothing changes if the files didn't.
    write_files=False (the check): the track goes straight into this database, nothing is
    written to disk and nothing is kept private (the database is throwaway)."""
    from swe_tutor.curriculum.loader import load_curriculum, read_tracks, sync_to_db
    from swe_tutor.engine.graph import load_graph

    report = ImportReport()
    files = read_files(folder, report)
    if files is None:
        return report
    repo = codebase.by_slug(db, files.slug)
    if repo is not None and write_files and (repo.state or {}).get("import_hash") == files.digest:
        report.unchanged = True
        return report
    meta = files.profile.get("repo") or {}
    modes_now = [m for m in ((repo.modes if repo is not None else None) or meta.get("modes") or codebase.DEFAULT_MODES)
                 if m in codebase.MODES]
    reading = reading_path.chapter_id(meta.get("reading"))
    for msg in reading_path.problems(meta.get("reading"), modes_now, files.profile, [q for _, q in files.questions]):
        report.errors.append(Problem("profile.yaml", "repo.reading", msg))
    if reading and report.errors:
        return report
    source, location, path = resolve_path(files)
    code = CodeAtCommit(path, _clean(meta.get("commit")))
    if (why := code.valid()) is not None:
        report.errors.append(Problem("profile.yaml", "repo", why))
        return report
    base = [t for t in read_tracks(curriculum_dir, additions=additions) if t.id != repo_track_id(files.slug)]
    graph_topics = {t.id for tr in base for t in tr.topics}
    ground = Grounding(code, report, "profile.yaml")
    breakdown = build_breakdown(files, ground, graph_topics)
    modes = [m for m in (repo.modes if repo is not None else meta.get("modes") or codebase.DEFAULT_MODES)
             if m in codebase.MODES]
    private = bool(meta.get("private")) or bool(repo and repo.private)
    fold = _clean(meta.get("track"))
    if fold:
        # Folded into a track the curriculum already has (this app's own `codebase` track): its
        # topics, targets and your mastery stay as they are; the repo adds the breakdown and a bank.
        track = next((t for t in base if t.id == fold and not t.id.startswith("repo-")), None)
        if track is None:
            report.errors.append(Problem("profile.yaml", "repo.track", f"'{fold}' isn't a curriculum track"))
            return report
        if private:
            report.errors.append(Problem("profile.yaml", "repo.track", "a private repo can't fold into a curriculum "
                                         "track (its topics would reach the phone)"))
            return report
        own = {t.id for t in track.topics}
        extras = {t.get("id"): t for t in (files.track.get("topics") or []) if isinstance(t, dict)}
        track_data = {"topics": [{"id": t.id, **{k: extras.get(t.id, {}).get(k) for k in ("kind", "module", "covers")},
                                  "max_level": t.target_level} for t in track.topics]}
        for t in track_data["topics"]:
            if t.get("covers") is None:
                t.pop("covers")
            else:
                _check_covers(t, breakdown, report)
        unknown = sorted(set(extras) - own)
        if unknown:
            report.warnings.append(Problem("track.yaml", "topics", f"not in track '{fold}': {', '.join(unknown)}"))
    else:
        built = build_track(files, report, base, modes, breakdown)
        if built is None:
            return report
        track_data, track = built
    breakdown["topics"] = [{k: t.get(k) for k in ("id", "kind", "module", "covers", "max_level") if t.get(k) is not None}
                           for t in track_data["topics"]]
    if repo is None:
        repo = Repo(slug=files.slug, name=track.name, modes=modes, state={}, profile={})
        db.add(repo)
        report.created = True
    else:
        report.updated = True
    old_profile = dict(repo.profile or {})
    status = {p["id"]: p.get("status") for p in old_profile.get("proposals", [])}
    for p in breakdown["proposals"]:
        if status.get(p["id"]) == "dismissed" and p["status"] != "added":
            p["status"] = "dismissed"
    repo.name = _clean(meta.get("name")) or track.name
    repo.source, repo.location, repo.path = source, location, str(path)
    repo.commit_sha, repo.scope = code.commit, _clean(meta.get("scope"))
    repo.owner = "me" if _clean(meta.get("owner")).lower() == "me" else "others"
    repo.private = private and write_files
    repo.profile = breakdown
    db.flush()

    # The track, then the curriculum sync (so its topics exist before questions name them).
    if fold:
        pass  # its track is already the curriculum's
    elif write_files:
        (folder / IMPORTED_TRACK).write_text(yaml.safe_dump(track_data, sort_keys=False, allow_unicode=True), encoding="utf-8", newline="\n")
        load_curriculum(db, curriculum_dir, additions)
    else:
        sync_to_db(db, [*base, track])
    graph = load_graph(db)
    topics = {t.id: t.target_level for t in track.topics}
    caps = {t["id"]: int(t["max_level"]) if str(t.get("max_level") or "").isdigit() else 5
            for t in track_data["topics"]}
    report.topics = len(topics)
    decisions = {d["id"]: d for d in breakdown["decisions"]}
    _import_bank(db, repo, files, code, report, caps, graph_topics, decisions, graph)
    kept = {k: v for k, v in (repo.state or {}).items() if k not in ("track", "reading")}
    repo.state = {**kept, "import_hash": files.digest, **({"track": fold} if fold else {}),
                  **({"reading": reading} if reading else {})}
    repo.imported_at = datetime.now(UTC)
    db.flush()
    return report


def _import_bank(db: Session, repo: Repo, files: RepoFiles, code: CodeAtCommit, report: ImportReport,
                 topics: dict[str, int], graph_topics: set[str], decisions: dict[str, dict[str, Any]], graph) -> None:
    existing = {(i.data or {}).get("import_key"): i for i in db.scalars(
        select(Item).where(Item.repo_id == repo.id, Item.retired.is_(False)))}
    seen: set[str] = set()
    private = {"private": repo.slug} if repo.private else {}
    for file, q in files.questions:
        ground = Grounding(code, report, file)
        key = _clean(q.get("import_key"))
        if key in seen:
            ground.error(f"questions[{key}]", "import_key used twice")
            continue
        seen.add(key)
        old = existing.get(key)
        if old is not None and old.data.get("source_hash") == _hash(q):
            # The question is as it was: still right only if the code it quotes is too.
            fresh = code_shas(ground, q, f"questions[{key}]")
            if fresh is not None and _hash(fresh) == old.data.get("sha"):
                continue
            report.errors = [e for e in report.errors if f"questions[{key}]" not in e.where]
            old.retired = True
            report.questions_retired += 1
            report.stale.append(key)
            continue
        row = build_item(files, repo.id, q, file, ground, topics, graph_topics, decisions)
        if row is None:
            continue
        if old is not None:
            old.retired = True
            report.questions_retired += 1
        row.data = {**row.data, **private}
        db.add(row)
        report.questions_added += 1
    for key, old in existing.items():
        if key and key not in seen and not key.startswith("lesson:") and not files.unreadable:
            old.retired = True
            report.questions_retired += 1
    have = {(lesson.topic_id, lesson.level): lesson.content.get("source_hash") for lesson in db.scalars(
        select(Lesson).where(Lesson.topic_id.in_(list(topics))).order_by(Lesson.created_at))}
    for file, raw in files.lessons:
        ground = Grounding(code, report, file)
        built = build_lesson(files, raw, file, ground, topics, graph_topics, decisions)
        if built is None:
            continue
        topic_id, level, content, checks = built
        if have.get((topic_id, level)) == content["source_hash"]:
            continue
        lesson = Lesson(topic_id=topic_id, level=level, style="worked", content=content)
        db.add(lesson)
        db.flush()
        for old in db.scalars(select(Item).where(Item.repo_id == repo.id, Item.retired.is_(False),
                                                 Item.data["lesson_id"].as_integer().is_not(None),
                                                 Item.topic_id == topic_id, Item.level == level)):
            old.retired = True
        ids_by_part: dict[int, list[int]] = {}
        for item in checks:
            item.repo_id = repo.id
            item.data = {**item.data, "lesson_id": lesson.id, **private}
            db.add(item)
            db.flush()
            ids_by_part.setdefault(item.data["part"], []).append(item.id)
        parts = [{**p, "item_ids": ids_by_part.get(i, [])} for i, p in enumerate(content["parts"])]
        for p in parts:
            p.pop("questions", None)
        lesson.content = {**lesson.content, "parts": parts}  # (keeping where a private lesson is stored)
        report.lessons_added += 1
    db.flush()


def import_all(db: Session, repos_dir: Path, curriculum_dir: Path, additions: Path) -> list[ImportReport]:
    reports = []
    for folder in sorted(p for p in repos_dir.iterdir() if p.is_dir()) if repos_dir.is_dir() else []:
        if (folder / "profile.yaml").exists():
            reports.append(import_repo(db, folder, curriculum_dir, additions))
    return reports


def import_on_start(db: Session, repos_dir: Path, curriculum_dir: Path, additions: Path) -> list[ImportReport]:
    """The start-up import: quiet when there's nothing to do, logged when there is."""
    reports = import_all(db, repos_dir, curriculum_dir, additions)
    for r in reports:
        if not r.unchanged:
            log.info("codebase imported: %s", r.as_dict())
    return reports


def check(folder: Path) -> ImportReport:
    """Validate a repo's files without touching your database or data folder: a throwaway
    in-memory database with the curriculum (and your added topics) loaded."""
    from swe_tutor.config import get_settings
    from swe_tutor.curriculum.loader import load_curriculum
    from swe_tutor.db.base import init_engine, session_scope

    settings = get_settings()
    init_engine(":memory:")
    with session_scope() as db:
        load_curriculum(db, settings.curriculum_dir, settings.added_topics_path)
        report = import_repo(db, folder, settings.curriculum_dir, settings.added_topics_path, write_files=False)
        db.rollback()
    return report


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Check a codebase's files (writes nothing).")
    parser.add_argument("--check", metavar="DIR", required=True, help="the repo's folder, data/repos/<slug>")
    args = parser.parse_args(argv)
    report = check(Path(args.check))
    for e in report.errors:
        print(f"ERROR   {e}")
    for w in report.warnings:
        print(f"warning {w}")
    print(f"{report.topics} topics, {report.questions_added} questions, {report.lessons_added} lessons pass; "
          f"{len(report.errors)} errors, {len(report.warnings)} warnings")
    return 1 if report.errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
