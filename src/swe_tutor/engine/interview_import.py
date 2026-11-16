"""Importing interview profiles written outside the app, with no API calls.

You drop job descriptions into `data/interviews/inbox/`. A Claude Code session researches each
company's current interviews and writes `data/interviews/profiles/<slug>.yaml`: the profile and a
starter bank of questions (docs/INTERVIEWS.md has the format). The app imports those files on
start and from the Interviews page's Import button:

- an application per file (matched by its slug, the file name), ready to drill;
- a changed file updates its application, unless you've edited the profile in the app since (a
  conflict: your edits are kept);
- questions are added once each (by `import_key`), after the same mechanical checks as written
  ones, minus the model calls: code is run against its tests (hidden and visible), multiple-choice
  options shuffled, and anything that fails is reported, not imported.

`check(dir)` runs the same validation on a throwaway in-memory database, for writing files:

    uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles
"""

import hashlib
import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.db.models import Item, JobApplication
from swe_tutor.engine import interview
from swe_tutor.engine.graph import Graph
from swe_tutor.llm import generate
from swe_tutor.llm.schemas import GeneratedItem

log = logging.getLogger(__name__)

# The kinds each round's questions may be.
ROUND_KINDS = {
    "knowledge": {"mcq", "two_tier", "short", "scenario"},
    "coding": {"code", "modify", "fix", "delegate", "linkout"},
    "design": {"design", "scenario", "short"},
}
DIMENSIONS = {"correctness", "complexity", "approach", "code_quality", "edge_cases", "technique", "communication",
              "accuracy", "depth", "tradeoffs", "requirements", "estimates", "api", "data_model", "architecture",
              "scaling", "reliability", "ai_use"}
DESIGN_STAGES = ("requirements", "estimates", "api_data_model", "high_level", "deep_dive")
# The depth a design stage evidences: framing and numbers are applying, the design itself analysing.
STAGE_LEVEL = {0: 3, 1: 3, 2: 3, 3: 4, 4: 4}
MAX_FOLLOW_UPS = 4
# What each kind's mechanical checks need (generate.validate_item), for the import's error messages.
CHECKS = {
    "code": "the reference solution must pass its tests",
    "modify": "the reference must pass the tests and the starter code must fail them",
    "fix": "the reference must pass the tests and the starter code must fail them",
    "delegate": "it needs tests and a reference spec",
    "mcq": "2+ options, a valid answer_index, and no option that gives the answer away (the right one much longer "
           "than the rest, or named in the explanation by position)",
    "two_tier": "options and reasons with valid indexes, and none that gives the answer away",
    "short": "it needs points (or a rubric)",
}


@dataclass
class Problem:
    file: str
    where: str
    message: str

    def __str__(self) -> str:
        return f"{self.file}: {self.where}: {self.message}"


@dataclass
class ProfileFile:
    path: Path
    slug: str
    digest: str
    company: str
    role: str
    job_description: str
    profile: dict[str, Any]
    questions: list[dict[str, Any]]
    key_terms: dict[str, dict[str, str]] = field(default_factory=dict)


@dataclass
class ImportReport:
    created: list[str] = field(default_factory=list)
    updated: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    conflicts: list[str] = field(default_factory=list)
    questions_added: int = 0
    errors: list[Problem] = field(default_factory=list)
    warnings: list[Problem] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {"created": self.created, "updated": self.updated, "unchanged": self.unchanged,
                "conflicts": self.conflicts, "questions_added": self.questions_added,
                "errors": [str(e) for e in self.errors], "warnings": [str(w) for w in self.warnings]}


# ---------------------------------------------------------------- reading files


def read_profiles(profiles_dir: Path, graph: Graph, inbox_dir: Path | None = None,
                  report: ImportReport | None = None) -> list[ProfileFile]:
    """Every profile file that parses, its profile fitted to the curriculum. What's wrong goes in
    the report (errors: the file is skipped; warnings: something in it was left out)."""
    report = report if report is not None else ImportReport()
    inbox_dir = inbox_dir or profiles_dir.parent / "inbox"
    out = []
    for path in sorted(profiles_dir.glob("*.y*ml")) if profiles_dir.exists() else []:
        name = path.name
        raw_bytes = path.read_bytes()
        try:
            data = yaml.safe_load(raw_bytes) or {}
        except yaml.YAMLError as e:
            report.errors.append(Problem(name, "file", f"isn't valid YAML: {e}"))
            continue
        if not isinstance(data, dict):
            report.errors.append(Problem(name, "file", "should be a mapping with company, role, profile, questions"))
            continue
        company, role = _clean(data.get("company")), _clean(data.get("role"))
        if not company or not role:
            report.errors.append(Problem(name, "company/role", "both are needed"))
            continue
        jd = str(data.get("job_description") or "")
        if data.get("inbox_file"):
            src = inbox_dir / str(data["inbox_file"])
            if src.exists():
                jd = src.read_text(errors="replace")
            else:
                report.warnings.append(Problem(name, "inbox_file", f"{src.name} isn't in the inbox"))
        fitted = interview.fit_profile(graph, data.get("profile") or {})
        for w in fitted.warnings:
            report.warnings.append(Problem(name, "profile", w))
        if data.get("proposals"):
            fitted.profile["proposals"] = [p for p in data["proposals"] if isinstance(p, dict) and p.get("id")]
        questions = data.get("questions") or []
        if not isinstance(questions, list):
            report.errors.append(Problem(name, "questions", "should be a list"))
            questions = []
        out.append(ProfileFile(path, path.stem, hashlib.sha256(raw_bytes).hexdigest(), company[:120], role[:160],
                               jd[:60_000], fitted.profile, [q for q in questions if isinstance(q, dict)],
                               read_key_terms(data.get("key_terms"), name, report)))
    return out


def read_key_terms(raw: Any, file: str, report: ImportReport) -> dict[str, dict[str, str]]:
    """A file's key terms (engine/key_terms.py) by id: {id, name, card}."""
    out: dict[str, dict[str, str]] = {}
    if raw is None:
        return out
    if not isinstance(raw, list):
        report.errors.append(Problem(file, "key_terms", "should be a list of {id, name, card}"))
        return out
    for i, t in enumerate(raw):
        tid = _clean((t or {}).get("id")) if isinstance(t, dict) else ""
        name, card = (_clean(t.get("name")), str(t.get("card") or "").strip()) if isinstance(t, dict) else ("", "")
        if not tid or not name or not card:
            report.errors.append(Problem(file, f"key_terms[{i}]", "needs an id, a name and a card"))
        elif tid in out:
            report.errors.append(Problem(file, f"key_terms[{tid}]", "is listed twice"))
        else:
            out[tid] = {"id": tid, "name": name[:120], "card": card[:3000]}
    return out


def check_key_terms(terms: dict[str, dict[str, str]], questions: list[dict[str, Any]], file: str,
                    report: ImportReport) -> None:
    """Every key term a question needs has a check question, and every term is used."""
    checked = {(q.get("interview") or {}).get("term") for q in questions}
    needed = {t for q in questions for t in (q.get("interview") or {}).get("needs") or []}
    for tid in sorted(needed & set(terms) - checked):
        report.errors.append(Problem(file, f"key_terms[{tid}]", "is needed by a question but has no check question "
                                     "(a knowledge question with interview.term)"))
    for tid in sorted(set(terms) - checked - needed):
        report.warnings.append(Problem(file, f"key_terms[{tid}]", "isn't checked or needed by any question"))


def sync_key_terms(db: Session, app_id: int, questions: list[dict[str, Any]], terms: dict[str, dict[str, str]],
                   seen: set[str]) -> None:
    """Questions imported before keep up with the file's key terms: what they need, and the card
    on a check question (the only parts of an imported question that change after it's in)."""
    wanted = {}
    for q in questions:
        key, meta = _clean(q.get("import_key")), q.get("interview") or {}
        if key in seen:
            wanted[key] = ([str(t) for t in meta.get("needs") or [] if t in terms],
                           terms.get(meta.get("term")) if q.get("round") == "knowledge" else None)
    if not wanted:
        return
    for item in db.scalars(select(Item).where(Item.application_id == app_id)):
        key = item.data.get("import_key")
        if key not in wanted:
            continue
        need, term = wanted[key]
        meta = dict(item.data.get("interview") or {})
        if (meta.get("needs") or []) == need and meta.get("term") == term:
            continue
        meta = {k: v for k, v in meta.items() if k not in ("needs", "term")}
        meta.update({**({"needs": need} if need else {}), **({"term": term} if term else {})})
        item.data = {**item.data, "interview": meta}


def _clean(v: Any) -> str:
    return " ".join(str(v or "").split())


# ---------------------------------------------------------------- questions


def _points(graph: Graph, raw: Any, file: str, where: str, report: ImportReport) -> list[dict[str, Any]]:
    points = []
    for i, p in enumerate(raw or []):
        if isinstance(p, str):
            p = {"point": p}
        if not isinstance(p, dict) or not _clean(p.get("point")):
            report.warnings.append(Problem(file, f"{where}.points[{i}]", "needs a 'point'"))
            continue
        dim = _clean(p.get("dimension")).lower().replace(" ", "_") or "accuracy"
        if dim not in DIMENSIONS:
            report.warnings.append(Problem(file, f"{where}.points[{i}]", f"unknown dimension '{dim}', kept as accuracy"))
            dim = "accuracy"
        topic = p.get("topic_id") or None
        if topic is not None and topic not in graph.topics:
            report.warnings.append(Problem(file, f"{where}.points[{i}]", f"unknown topic '{topic}': the point counts for "
                                           "the question's own topic"))
            topic = None
        points.append({"point": _clean(p["point"])[:500], "dimension": dim,
                       "topic_id": None if dim == "technique" else topic,
                       "tier": max(1, min(3, int(p.get("tier") or 1)))})
    return points


def build_item(graph: Graph, app_id: int | None, q: dict[str, Any], file: str, report: ImportReport,
               offline: bool = True, model: str = "claude-code", run_code: bool = True,
               terms: dict[str, dict[str, str]] | None = None) -> Item | None:
    """One question as a bank item for the application, checked mechanically; None (and an error
    in the report) if it doesn't pass. From a profile file: offline (no model calls), and it needs
    an import_key. Written in the app (llm/interview.py): offline=False, no key. run_code=False:
    code isn't run against its tests (content that ships with the app, checked by its own test)."""
    key = _clean(q.get("import_key"))
    where = f"questions[{key or '?'}]"
    if not key and offline:
        report.errors.append(Problem(file, where, "needs an import_key (unique within the file)"))
        return None
    rnd, kind, topic_id = q.get("round"), q.get("kind"), q.get("topic_id")
    if rnd not in ROUND_KINDS:
        report.errors.append(Problem(file, where, f"round must be one of {', '.join(ROUND_KINDS)}"))
        return None
    if kind not in ROUND_KINDS[rnd]:
        report.errors.append(Problem(file, where, f"a {rnd} question can be {', '.join(sorted(ROUND_KINDS[rnd]))}"))
        return None
    if topic_id not in graph.topics:
        report.errors.append(Problem(file, where, f"unknown topic_id '{topic_id}'"))
        return None
    meta = q.get("interview") or {}
    stage = q.get("stage")
    # Key terms (engine/key_terms.py): a check question names its term; a question lists those it needs.
    terms = terms or {}
    term = None
    if meta.get("term"):
        term = terms.get(str(meta["term"]))
        if term is None or rnd != "knowledge":
            report.errors.append(Problem(file, where, "interview.term must be one of the file's key_terms, on a "
                                         "knowledge question"))
            return None
    needs = []
    for t in meta.get("needs") or []:
        if str(t) in terms:
            needs.append(str(t))
        else:
            report.warnings.append(Problem(file, where, f"needs '{t}', which isn't in the file's key_terms"))
    if rnd == "design" and q.get("set"):
        if stage not in STAGE_LEVEL:
            report.errors.append(Problem(file, where, "a design stage needs stage 0-4 "
                                         f"({', '.join(DESIGN_STAGES)})"))
            return None
    # A one-section design question (engine/ladder.py rung 1): just that section, the rest given.
    section = meta.get("section")
    if section is not None and (rnd != "design" or q.get("set") or section not in STAGE_LEVEL):
        report.errors.append(Problem(file, where, "interview.section (0-4) is for a design question outside a set"))
        return None
    if section is not None:
        stage = None
    base = (STAGE_LEVEL[stage] if rnd == "design" and stage in STAGE_LEVEL
            else STAGE_LEVEL[section] if section is not None else interview.ROUND_LEVEL[rnd])
    level = interview.evidence_level(graph, topic_id, int(q.get("level") or base))
    provenance = meta.get("provenance") or "style"
    source = meta.get("source") or {}
    if provenance not in interview.PROVENANCE:
        report.warnings.append(Problem(file, where, f"provenance '{provenance}' unknown, shown as 'in the style of'"))
        provenance = "style"
    if provenance == "reported" and not (isinstance(source, dict) and str(source.get("url", "")).startswith("http")):
        report.warnings.append(Problem(file, where, "reported without a source url: shown as 'in the style of'"))
        provenance = "style"
    points = _points(graph, meta.get("points"), file, where, report)
    follow_ups = []
    for i, f in enumerate((meta.get("follow_ups") or [])[:MAX_FOLLOW_UPS]):
        if isinstance(f, dict) and _clean(f.get("question")):
            follow_ups.append({"question": str(f["question"]).strip(), "answer": str(f.get("answer") or "").strip(),
                               "points": _points(graph, f.get("points"), file, f"{where}.follow_ups[{i}]", report)})
    linkout = None
    if kind == "linkout":
        lo = meta.get("linkout") or {}
        url, title = str(lo.get("url", "")), _clean(lo.get("title"))
        if not url.startswith("https://leetcode.com/problems/") or not title:
            report.errors.append(Problem(file, where, "a linkout needs linkout.title and a "
                                         "https://leetcode.com/problems/ url"))
            return None
        linkout = {"slug": _clean(lo.get("slug")) or url.rstrip("/").rsplit("/", 1)[-1], "title": title, "url": url}
        if len(str(q.get("prompt") or "")) > 400:
            report.errors.append(Problem(file, where, "a linkout's prompt is a pointer to the problem, never its "
                                         "statement (400 characters at most)"))
            return None
    fields = {
        "kind": "code" if kind == "linkout" else kind, "difficulty": q.get("difficulty", 2),
        "prompt": (f"[{linkout['title']}]({linkout['url']}) on LeetCode. "
                   + str(q.get("prompt") or "Solve it there, then paste your code here.")) if linkout
        else str(q.get("prompt") or ""),
        "choices": q.get("choices") or [], "answer_index": q.get("answer_index", -1),
        "reasons": q.get("reasons") or [], "reason_index": q.get("reason_index", -1),
        "expected_output": "", "parsons_lines": [], "starter_code": q.get("starter_code") or "",
        "tests": q.get("tests") or "", "reference_answer": q.get("reference_answer") or "",
        "rubric": q.get("rubric") or [p["point"] for p in points if p["tier"] <= 3],
        "explanation": q.get("explanation") or "", "concepts": q.get("concepts") or [],
        "key_concept": q.get("key_concept") or "",
    }
    try:
        g = GeneratedItem.model_validate(fields)
    except ValidationError as e:
        report.errors.append(Problem(file, where, f"doesn't fit the question format: {e.errors()[0]['msg']}"))
        return None
    if linkout is None and (run_code or kind not in ("code", "modify", "fix")):
        checked = generate.validate_item(g, offline=offline)
        if checked is None:
            report.errors.append(Problem(file, where, f"failed the {kind} checks: {CHECKS.get(kind, CHECKS['short'])}"))
            return None
        g = checked
    example_tests = str(meta.get("example_tests") or "")
    if example_tests.strip() and kind in ("code", "modify", "fix") and run_code:
        from swe_tutor.runner.code_runner import run_tests

        result = run_tests(g.reference_answer, example_tests)
        if result.total == 0 or result.passed != result.total:
            report.errors.append(Problem(file, where, "the reference solution fails its example_tests"))
            return None
    row = generate._to_row(topic_id, level, g, model)
    if linkout:
        row.kind = "linkout"
    row.application_id = app_id
    row.data = {**row.data, **({"import_key": key} if key else {}), "interview": {
        "round": rnd, "style": meta.get("style") or ("staged" if q.get("set") else
                                                      "quick" if kind in ("mcq", "two_tier") else "explain"),
        "stage": stage if q.get("set") else None, "set": _clean(q.get("set")) or None,
        **{k: meta[k] for k in ("slot_topic", "debrief_text", "givens", "ml", "original", "context", "own_id")
           if meta.get(k)},
        **({"section": int(section)} if section is not None else {}),
        **({"term": term} if term else {}), **({"needs": needs} if needs else {}),
        "provenance": provenance, "source": source if isinstance(source, dict) else {},
        "points": points, "follow_ups": follow_ups, "example_tests": example_tests,
        "minutes": int(meta.get("minutes") or interview.DEFAULT_MINUTES[rnd]), "linkout": linkout,
    }}
    return row


# ---------------------------------------------------------------- importing


def import_profiles(db: Session, graph: Graph, profiles_dir: Path, inbox_dir: Path | None = None) -> ImportReport:
    """Create or update an application per profile file and add its new questions. Idempotent."""
    report = ImportReport()
    files = read_profiles(profiles_dir, graph, inbox_dir, report)
    if not files:
        return report
    apps = {a.slug: a for a in db.scalars(select(JobApplication).where(
        JobApplication.slug.in_([f.slug for f in files])))}
    keys = _imported_keys(db, [a.id for a in apps.values()])
    now = datetime.now(UTC)
    for f in files:
        if f.slug == interview.OWN_SLUG:
            _import_own(db, graph, f, keys, report)
            continue
        app = apps.get(f.slug)
        state = dict(app.state or {}) if app else {}
        if app is None:
            app = JobApplication(slug=f.slug, source="imported", company=f.company, role=f.role,
                                 job_description=f.job_description, profile=f.profile, debriefs=[],
                                 state={"import_hash": f.digest}, reviewed_at=now)
            db.add(app)
            db.flush()
            report.created.append(f.slug)
        elif state.get("import_hash") == f.digest:
            report.unchanged.append(f.slug)
        elif state.get("edited_in_app"):
            report.conflicts.append(f.slug)
        else:
            old = {p.get("id"): p.get("status") for p in (app.profile or {}).get("proposals", [])}
            f.profile["proposals"] = [{**p, "status": old.get(p["id"]) or p.get("status") or "proposed"}
                                      for p in f.profile.get("proposals", [])]
            app.company, app.role, app.job_description, app.profile = f.company, f.role, f.job_description, f.profile
            app.state = {**state, "import_hash": f.digest}
            report.updated.append(f.slug)
        seen = keys.get(app.id, set())
        check_key_terms(f.key_terms, f.questions, f.path.name, report)
        if f.slug not in report.unchanged:
            sync_key_terms(db, app.id, f.questions, f.key_terms, seen)
        for q in f.questions:
            key = _clean(q.get("import_key"))
            if key and key in seen:
                continue
            row = build_item(graph, app.id, q, f.path.name, report, terms=f.key_terms)
            if row is not None:
                db.add(row)
                seen.add(key)
                report.questions_added += 1
        keys[app.id] = seen
    db.flush()
    return report


def _import_own(db: Session, graph: Graph, f: ProfileFile, keys: dict[int, set[str]], report: ImportReport) -> None:
    """data/interviews/profiles/my-questions.yaml (the my-questions skill): its questions join "My
    questions" (engine/own_questions.py), which keeps its own profile; the ones you saved for Claude
    Code stop waiting."""
    from swe_tutor.engine import own_questions

    app = own_questions.ensure_own(db)
    seen = keys.get(app.id, set())
    added: set[str] = set()
    for q in f.questions:
        key = _clean(q.get("import_key"))
        if key and key in seen:
            continue
        q = {**q, "interview": {"provenance": "own", **(q.get("interview") or {})}}
        row = build_item(graph, app.id, q, f.path.name, report)
        if row is not None:
            db.add(row)
            seen.add(key)
            report.questions_added += 1
            added.add(str(row.data["interview"].get("own_id") or ""))
    keys[app.id] = seen
    own_questions.imported(app, added - {""})
    (report.updated if added else report.unchanged).append(f.slug)


def _imported_keys(db: Session, app_ids: list[int]) -> dict[int, set[str]]:
    out: dict[int, set[str]] = {}
    if not app_ids:
        return out
    for app_id, key in db.execute(select(Item.application_id, Item.data["import_key"].as_string())
                                  .where(Item.application_id.in_(app_ids))):
        if key:
            out.setdefault(app_id, set()).add(key)
    return out


def import_on_start(db: Session, graph: Graph, interviews_dir: Path) -> ImportReport | None:
    """The start-up import: quiet when there's nothing to do, logged when there is."""
    if not (interviews_dir / "profiles").exists():
        return None
    report = import_profiles(db, graph, interviews_dir / "profiles", interviews_dir / "inbox")
    if report.created or report.updated or report.questions_added or report.errors or report.conflicts:
        log.info("interview profiles imported: %s", report.as_dict())
    return report


def check(profiles_dir: Path, inbox_dir: Path | None = None) -> ImportReport:
    """Validate profile files without touching your database: a throwaway in-memory one, with
    the curriculum (and your added topics) loaded."""
    from swe_tutor.config import get_settings
    from swe_tutor.curriculum.loader import load_curriculum
    from swe_tutor.db.base import init_engine, session_scope
    from swe_tutor.engine.graph import load_graph

    settings = get_settings()
    init_engine(":memory:")
    with session_scope() as db:
        load_curriculum(db, settings.curriculum_dir, settings.added_topics_path)
        report = import_profiles(db, load_graph(db), profiles_dir, inbox_dir)
        db.rollback()
    return report


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Check interview profile files (writes nothing).")
    parser.add_argument("--check", metavar="DIR", required=True, help="the profiles folder")
    parser.add_argument("--inbox", metavar="DIR", help="the inbox folder (default: next to the profiles folder)")
    args = parser.parse_args(argv)
    report = check(Path(args.check), Path(args.inbox) if args.inbox else None)
    for e in report.errors:
        print(f"ERROR   {e}")
    for w in report.warnings:
        print(f"warning {w}")
    print(f"{len(report.created) + len(report.updated)} profiles, {report.questions_added} questions pass; {len(report.errors)} errors, "
          f"{len(report.warnings)} warnings")
    return 1 if report.errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
