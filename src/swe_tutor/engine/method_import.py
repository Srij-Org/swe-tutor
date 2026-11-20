"""Importing the interview ladder's own content, written ahead, with no API calls.

The ladder (engine/ladder.py) teaches interview technique before asking full-length questions.
Its content ships with the app in `curriculum/interview/`, written outside the app by a Claude
Code session:

- `lessons/*.yaml`: a lesson per technique topic (curriculum/tracks/18-interviewing.yaml), in
  parts with worked examples and check questions, in the same format as a codebase's lessons
  (docs/CODEBASES.md) without code snippets;
- `practice/*.yaml`: practice questions in the interview profile format (docs/INTERVIEWS.md):
  one-section design questions (`interview.section`, with `interview.givens`), whole design
  questions (sets), and coding problems at each difficulty. They belong to a built-in entry
  (interview.PRACTICE_SLUG) and come up in every drill at your rung;
- `guides.yaml`: the help shown beside a question on the lower rungs (engine/guides.py).

Imported at start-up: lessons by content (a changed lesson replaces the old one), questions once
each by `import_key`. When a rung runs out of these, the API writes more (llm/interview.py).

Check the files while writing them (an in-memory database; your data isn't touched):

    uv run python -m swe_tutor.engine.method_import --check curriculum/interview
"""

import hashlib
import json
import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from swe_tutor.curriculum.loader import is_drill_topic
from swe_tutor.db.models import Item, JobApplication, Lesson
from swe_tutor.engine import guides, interview
from swe_tutor.engine.graph import Graph
from swe_tutor.engine.interview_import import (
    ImportReport,
    Problem,
    _imported_keys,
    add_key_terms,
    build_item,
    check_key_terms,
    refresh_checks,
    sync_key_terms,
)
from swe_tutor.llm import generate
from swe_tutor.llm.schemas import GeneratedItem, LessonContent

log = logging.getLogger(__name__)

CHECK_KINDS = {"mcq", "two_tier", "short"}
PRACTICE_PROFILE = {
    "summary": "The app's own practice questions for the interview ladder.",
    "level": "",
    "experience": False,
    "rounds": [
        {
            "type": "design",
            "count": 1,
            "minutes": 45,
            "format": {"can_run_code": False, "ai_allowed": False, "editor": ""},
            "ml": False,
            "notes": "",
        },
        {
            "type": "coding",
            "count": 1,
            "minutes": 30,
            "format": {"can_run_code": True, "ai_allowed": False, "editor": ""},
            "ml": False,
            "notes": "",
        },
    ],
    "focus": [],
    "bar": {},
    "reported": [],
    "proposals": [],
    "exclusion_overrides": [],
    "sources": [],
}


@dataclass
class MethodReport(ImportReport):
    lessons_added: int = 0
    lessons_unchanged: int = 0
    problems: list[str] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {**super().as_dict(), "lessons_added": self.lessons_added, "lessons_unchanged": self.lessons_unchanged}


def _hash(raw: Any) -> str:
    return hashlib.sha256(json.dumps(raw, sort_keys=True, default=str).encode()).hexdigest()[:16]


def _read(folder: Path, sub: str, key: str, report: MethodReport) -> list[tuple[str, dict[str, Any]]]:
    out = []
    for path in sorted((folder / sub).glob("*.y*ml")) if (folder / sub).is_dir() else []:
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError as e:
            report.errors.append(Problem(f"{sub}/{path.name}", "file", f"isn't valid YAML: {e}"))
            continue
        entries = data.get(key)
        if not isinstance(entries, list):
            report.errors.append(Problem(f"{sub}/{path.name}", "file", f"needs a top-level '{key}' list"))
            continue
        out += [(f"{sub}/{path.name}", e) for e in entries if isinstance(e, dict)]
    return out


def practice_app(db: Session) -> JobApplication:
    """The built-in entry that owns the practice questions (created the first time)."""
    app = interview.practice_app(db)
    if app is None:
        app = JobApplication(
            slug=interview.PRACTICE_SLUG,
            source="builtin",
            company="Practice",
            role="Interview technique",
            job_description="",
            profile=PRACTICE_PROFILE,
            debriefs=[],
            state={},
            status=interview.BUILTIN,
            reviewed_at=None,
        )
        db.add(app)
        db.flush()
    return app


# ---------------------------------------------------------------- lessons


def build_lesson(
    graph: Graph, raw: dict[str, Any], file: str, report: MethodReport
) -> tuple[str, int, dict[str, Any], list[Item]] | None:
    """A lesson in parts with its check questions: (topic, level, content, checks), or None (and
    an error in the report)."""
    topic_id, where = str(raw.get("topic_id") or ""), f"lessons[{raw.get('topic_id', '?')}]"
    if topic_id not in graph.topics or not is_drill_topic(topic_id):
        report.errors.append(Problem(file, where, f"'{topic_id}' isn't an interview technique topic"))
        return None
    level = int(raw.get("level") or interview.LESSON_LEVEL)
    parts, checks = [], []
    for i, part in enumerate(raw.get("parts") or []):
        for j, q in enumerate(part.get("questions") or []):
            pw = f"{where}.parts[{i}].questions[{j}]"
            if q.get("kind") not in CHECK_KINDS:
                report.errors.append(Problem(file, pw, f"a lesson's check is one of {', '.join(sorted(CHECK_KINDS))}"))
                return None
            fields = {
                "kind": q["kind"],
                "difficulty": q.get("difficulty", 1),
                "prompt": str(q.get("prompt") or ""),
                "choices": q.get("choices") or [],
                "answer_index": q.get("answer_index", -1),
                "reasons": q.get("reasons") or [],
                "reason_index": q.get("reason_index", -1),
                "expected_output": "",
                "parsons_lines": [],
                "starter_code": "",
                "tests": "",
                "reference_answer": str(q.get("reference_answer") or ""),
                "rubric": q.get("rubric") or [],
                "explanation": str(q.get("explanation") or ""),
                "concepts": [],
                "key_concept": str(q.get("key_concept") or ""),
            }
            try:
                g = generate.validate_item(GeneratedItem.model_validate(fields), offline=True)
            except ValidationError as e:
                report.errors.append(Problem(file, pw, f"doesn't fit the question format: {e.errors()[0]['msg']}"))
                return None
            if g is None:
                report.errors.append(
                    Problem(
                        file,
                        pw,
                        "failed its checks: options must not give the answer away "
                        "(the right one at most 1.5x the longest other), a short answer needs a "
                        "rubric",
                    )
                )
                return None
            row = generate._to_row(topic_id, level, g, "claude-code")
            row.data = {
                **row.data,
                "import_key": f"method:lesson:{topic_id}:{level}:{i}:{j}",
                "part": i,
                "skill": str(part.get("skill") or ""),
            }
            checks.append(row)
        parts.append(
            {
                "skill": str(part.get("skill") or ""),
                "explanation_md": str(part.get("explanation_md") or ""),
                "worked_example": part.get("worked_example") or {"problem": "", "steps": [], "final_answer": ""},
                "questions": [],
            }
        )
    content = {
        "title": str(raw.get("title") or topic_id),
        "hook": str(raw.get("hook") or "").strip(),
        "parts": parts,
        "key_takeaways": [str(t) for t in raw.get("key_takeaways") or []],
        "common_mistakes": [str(m) for m in raw.get("common_mistakes") or []],
    }
    try:
        LessonContent.model_validate(content)
    except ValidationError as e:
        report.errors.append(
            Problem(file, where, f"doesn't fit the lesson format: {e.errors()[0]['loc']} {e.errors()[0]['msg']}")
        )
        return None
    if not 1 <= len(parts) <= 4:
        report.errors.append(Problem(file, where, "a lesson has 1-4 parts"))
        return None
    return topic_id, level, {**content, "source_hash": _hash(raw)}, checks


def _import_lessons(db: Session, graph: Graph, folder: Path, report: MethodReport) -> None:
    have = {
        (lesson.topic_id, lesson.level): lesson.content.get("source_hash")
        for lesson in db.scalars(select(Lesson).where(Lesson.topic_id.like("iv-%")).order_by(Lesson.created_at))
    }
    for file, raw in _read(folder, "lessons", "lessons", report):
        built = build_lesson(graph, raw, file, report)
        if built is None:
            continue
        topic_id, level, content, checks = built
        if have.get((topic_id, level)) == content["source_hash"]:
            report.lessons_unchanged += 1
            continue
        lesson = Lesson(topic_id=topic_id, level=level, style="worked", content=content)
        db.add(lesson)
        db.flush()
        # The old version's checks go with it (answers to them stay in your history).
        for old in db.scalars(
            select(Item).where(
                Item.topic_id == topic_id, Item.level == level, Item.retired.is_(False), Item.application_id.is_(None)
            )
        ):
            if str(old.data.get("import_key") or "").startswith("method:lesson:"):
                old.retired = True
        ids_by_part: dict[int, list[int]] = {}
        for item in checks:
            item.data = {**item.data, "lesson_id": lesson.id}
            db.add(item)
            db.flush()
            ids_by_part.setdefault(item.data["part"], []).append(item.id)
        lesson.content = {
            **content,
            "parts": [
                {**{k: v for k, v in p.items() if k != "questions"}, "item_ids": ids_by_part.get(i, [])}
                for i, p in enumerate(content["parts"])
            ],
        }
        report.lessons_added += 1


# ---------------------------------------------------------------- practice questions


def _import_practice(db: Session, graph: Graph, folder: Path, report: MethodReport, run_code: bool = True) -> None:
    app = practice_app(db)
    seen = _imported_keys(db, [app.id]).get(app.id, set())
    questions = _read(folder, "practice", "questions", report)
    # Key terms (engine/key_terms.py): the catalogue's general terms (loaded first, in import_method),
    # each checked by practice questions here, which ship with the app.
    terms = add_key_terms(db, [], "practice", report, "builtin", None, graph)
    # (every general term needs its checks here: they're what other drills fall back on)
    from swe_tutor.engine import key_terms

    cards = {t: v["card"] for t, v in key_terms.catalogue(db).terms.items()}
    check_key_terms(terms, [q for _, q in questions], "practice", report, [], set(), cards)
    sync_key_terms(db, app.id, [q for _, q in questions], terms, seen)
    general = [{**q, "interview": {"provenance": "general", **(q.get("interview") or {})}} for _, q in questions]
    refresh_checks(db, graph, app.id, general, "practice", terms, seen, run_code=run_code)
    for file, q in questions:
        key = str(q.get("import_key") or "").strip()
        if key in seen:
            continue
        meta = {"provenance": "general", **(q.get("interview") or {})}
        row = build_item(graph, app.id, {**q, "interview": meta}, file, report, run_code=run_code, terms=terms)
        if row is not None:
            db.add(row)
            seen.add(key)
            report.questions_added += 1
    _check_sets(db, app, report)


def _import_catalogue(db: Session, graph: Graph, folder: Path, report: MethodReport) -> None:
    """The key-term catalogue's general terms (key-terms.yaml), which every drill shares."""
    from swe_tutor.engine import key_terms

    added = key_terms.load_builtin(db, folder / key_terms.CATALOGUE_FILE, set(graph.topics))
    report.errors += [Problem(key_terms.CATALOGUE_FILE, where, msg) for where, msg in added.errors]
    report.warnings += [Problem(key_terms.CATALOGUE_FILE, where, msg) for where, msg in added.warnings]


def _check_sets(db: Session, app: JobApplication, report: MethodReport) -> None:
    """A whole design question needs all five sections."""
    stages: dict[str, set[int]] = {}
    for item in db.scalars(select(Item).where(Item.application_id == app.id, Item.retired.is_(False))):
        meta = item.data.get("interview") or {}
        if meta.get("set"):
            stages.setdefault(meta["set"], set()).add(int(meta.get("stage") or 0))
    for set_id, have in sorted(stages.items()):
        if have != set(range(5)):
            report.errors.append(Problem("practice", f"set {set_id}", f"has stages {sorted(have)}; it needs 0-4"))


# ---------------------------------------------------------------- entry points


def import_method(db: Session, graph: Graph, folder: Path, run_code: bool = True) -> MethodReport:
    """Import lessons and practice questions (run_code=False: coding problems aren't run against
    their tests - the start-up import of content that ships with the app and is checked by
    tests/test_method_import.py and --check)."""
    report = MethodReport()
    if "iv-design-requirements" not in graph.topics:
        return report  # a curriculum without the interview technique track (tests' small ones)
    _import_catalogue(db, graph, folder, report)
    _import_lessons(db, graph, folder, report)
    _import_practice(db, graph, folder, report, run_code)
    db.flush()
    return report


def import_on_start(db: Session, graph: Graph, folder: Path) -> MethodReport | None:
    if not folder.is_dir():
        return None
    report = import_method(db, graph, folder, run_code=False)
    if report.lessons_added or report.questions_added or report.errors:
        log.info("interview ladder content imported: %s", report.as_dict())
    return report


def check(folder: Path) -> MethodReport:
    """Validate the files without touching your database: a throwaway in-memory one."""
    from swe_tutor.config import get_settings
    from swe_tutor.curriculum.loader import load_curriculum
    from swe_tutor.db.base import init_engine, session_scope
    from swe_tutor.engine.graph import load_graph

    settings = get_settings()
    init_engine(":memory:")
    with session_scope() as db:
        load_curriculum(db, settings.curriculum_dir, settings.added_topics_path)
        report = import_method(db, load_graph(db), folder)
        db.rollback()
    report.problems = guides.problems()
    return report


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(description="Check the interview ladder's content files (writes nothing).")
    parser.add_argument("--check", metavar="DIR", required=True, help="the folder (curriculum/interview)")
    args = parser.parse_args(argv)
    started = datetime.now(UTC)
    report = check(Path(args.check))
    for e in report.errors:
        print(f"ERROR   {e}")
    for p in report.problems:
        print(f"ERROR   {p}")
    for w in report.warnings:
        print(f"warning {w}")
    seconds = (datetime.now(UTC) - started).total_seconds()
    print(
        f"{report.lessons_added} lessons, {report.questions_added} practice questions pass; "
        f"{len(report.errors) + len(report.problems)} errors, {len(report.warnings)} warnings ({seconds:.0f}s)"
    )
    return 1 if report.errors or report.problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
