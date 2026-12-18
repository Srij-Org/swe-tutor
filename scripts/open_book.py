"""Judge the question bank once for open-book questions (llm/open_book.py).

    uv run python scripts/open_book.py --limit 40          # dry run on a sample: writes a report, changes nothing
    uv run python scripts/open_book.py                     # dry run on every question
    uv run python scripts/open_book.py --apply data/backups/open-book-<time>.json
    uv run python scripts/open_book.py --undo data/backups/open-book-ids-<time>.txt

Or judge them in a Claude Code session instead of with API credits (the `open-book` skill):

    uv run python scripts/open_book.py --export --spread 40  # questions to judge, no model calls
    uv run python scripts/open_book.py --summarise data/backups/open-book-<time>.json

A dry run asks Claude (the `open_book` model, budget-gated) about every live bank question that
could be open-book: not interview, codebase, drill or phone questions, and not ones already
marked. It shows the cost first and asks before spending it. It writes the verdicts to
data/backups/open-book-<time>.json and a summary to read beside it (.md). The database isn't
written. --apply marks the report's open-book questions from those saved verdicts (nothing is asked
again), after copying the whole database to data/backups/pre-open-book-<time>.db. It skips any
question changed since the report or whose card gives the answer away (checked again, whoever
wrote it), and writes the ids for --undo. --export writes the questions a dry run would judge to
data/backups/open-book-questions-<time>.json, as report rows for a Claude Code session to fill in;
--summarise checks a filled-in report's cards and writes its summary (.md).

--apply and --undo work on the app's own database (TUTOR_DATABASE_URL from .env, else data/tutor.db).
The rest only read, so while the data is on the shared database they read its latest backup in
data/backups, to spare Supabase's monthly egress (--live: the shared one). --database PATH_OR_URL
uses another. It never migrates. The database address is never printed.
"""

import argparse
import json
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

from swe_tutor.config import get_settings
from swe_tutor.db.base import get_engine, init_engine, session_scope
from swe_tutor.db.snapshot import backups_dir, export_sqlite, reading_source
from swe_tutor.llm import open_book


def summary(report: list[dict]) -> str:
    """The report as Markdown: counts by track and kind, then each open-book question with its card."""
    marked = [r for r in report if r["open_book"]]
    unjudged = sum(not r["judged"] for r in report)
    lines = [f"# Open-book questions: {len(marked)} of {len(report)}", ""]
    if unjudged:
        lines += [f"{unjudged} couldn't be judged (stay closed-book).", ""]
    lines += ["| Track | Kind | Open-book | Judged |", "|---|---|---|---|"]
    judged = Counter((r["track"], r["kind"]) for r in report)
    opened = Counter((r["track"], r["kind"]) for r in marked)
    lines += [f"| {t} | {k} | {opened[(t, k)]} | {n} |" for (t, k), n in sorted(judged.items())]
    for r in marked:
        prompt = " ".join(r["prompt"].split())
        lines += [
            "",
            f"## #{r['id']} {r['topic_id']} L{r['level']} {r['kind']}",
            "",
            f"> {prompt[:400]}{'…' if len(prompt) > 400 else ''}",
            "",
            f"**Why:** {r['why']}",
            "",
            r["reference"],
        ]
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--database", help="a SQLite file or database URL (default: the app's own)")
    parser.add_argument("--live", action="store_true", help="read the shared database, not its latest backup")
    parser.add_argument("--limit", type=int, help="judge only the first N questions (a sample)")
    parser.add_argument("--topic", help="judge only this topic's questions")
    parser.add_argument("--spread", type=int, metavar="N", help="a sample of N spread across tracks and levels")
    parser.add_argument("--yes", action="store_true", help="don't ask before spending")
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--apply", type=Path, metavar="REPORT", help="mark the open-book questions in a report")
    action.add_argument("--export", action="store_true", help="write the questions to judge, for a Claude Code session")
    action.add_argument("--summarise", type=Path, metavar="REPORT", help="check a filled-in report and summarise it")
    action.add_argument(
        "--undo", type=Path, metavar="IDS_FILE", help="make the questions a run marked closed-book again"
    )
    args = parser.parse_args()

    if args.database or args.apply or args.undo:
        target = args.database or get_settings().db_url
    else:
        target, said = reading_source(args.live)
        print(f"Reading {said}.")
    init_engine(target, migrate=False)
    shared = "://" in str(target) and not str(target).startswith("sqlite")
    where = "your shared database" if shared and not args.database else str(target) if not shared else "that database"

    if args.undo:
        ids = [int(x) for x in args.undo.read_text(encoding="utf-8").split() if x.strip().isdigit()]
        with session_scope() as db:
            n = open_book.undo(db, ids)
        print(f"Made {n} of {len(ids)} questions closed-book again in {where}.")
        return 0

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    folder = backups_dir()
    if args.apply:
        report = json.loads(args.apply.read_text(encoding="utf-8"))
        if not any(r["open_book"] for r in report):
            print("The report has no open-book questions: nothing to do.")
            return 0
        copy = export_sqlite(get_engine(), folder / f"pre-open-book-{stamp}.db")
        print(f"Copied the database to {copy}")
        with session_scope() as db:
            ids, refused = open_book.apply_report(db, report)
        for item_id, why in refused:
            print(f"  #{item_id} left closed-book: {why}")
        ids_file = folder / f"open-book-ids-{stamp}.txt"
        ids_file.write_text("\n".join(map(str, ids)) + "\n", encoding="utf-8", newline="\n")
        print(
            f"Marked {len(ids)} questions open-book in {where}. To undo:\n"
            f"    uv run python scripts/open_book.py --undo {ids_file}"
            + (f" --database {args.database}" if args.database else "")
        )
        return 0

    if args.summarise:
        report = json.loads(args.summarise.read_text(encoding="utf-8"))
        with session_scope() as db:
            from swe_tutor.db.models import Item

            for r in report:
                item = db.get(Item, r["id"]) if r.get("open_book") else None
                why = open_book.card_problem(item, r.get("reference", "")) if item else ""
                if why:
                    print(f"  #{r['id']}: {why}")
        md = args.summarise.with_suffix(".md")
        md.write_text(summary(report), encoding="utf-8", newline="\n")
        print(f"{sum(r['open_book'] for r in report)} of {len(report)} open-book. Read {md}")
        return 0

    with session_scope() as db:
        rows = open_book.candidates(db, topic=args.topic)
        rows = open_book.spread(rows, args.spread) if args.spread else rows[: args.limit] if args.limit else rows
        if args.export:
            questions = open_book.export_rows(rows)
        db.expunge_all()
    if not rows:
        print(f"No questions to judge in {where}.")
        return 0
    if args.export:
        folder.mkdir(parents=True, exist_ok=True)
        out = folder / f"open-book-questions-{stamp}.json"
        out.write_text(json.dumps(questions, indent=1), encoding="utf-8", newline="\n")
        print(f"Wrote {len(questions)} questions to judge to {out}")
        return 0
    cost = open_book.estimate_usd(len(rows))
    print(f"{len(rows)} questions to judge in {where}, about ${cost:.2f}.")
    if not args.yes and input("Go ahead? [y/N] ").strip().lower() not in ("y", "yes"):
        return 1

    def progress(done: int, total: int) -> None:
        print(f"\r  judged {done}/{total}", end="", file=sys.stderr, flush=True)

    report = open_book.judge_bank(rows, progress=progress)
    print(file=sys.stderr)
    folder.mkdir(parents=True, exist_ok=True)
    out = folder / f"open-book-{stamp}.json"
    out.write_text(json.dumps(report, indent=1), encoding="utf-8", newline="\n")
    out.with_suffix(".md").write_text(summary(report), encoding="utf-8", newline="\n")
    marked = sum(r["open_book"] for r in report)
    unjudged = sum(not r["judged"] for r in report)
    print(
        f"{marked} of {len(report)} would be open-book"
        + (f" ({unjudged} couldn't be judged)" if unjudged else "")
        + f".\nRead {out.with_suffix('.md')}, then to mark them:\n"
        f"    uv run python scripts/open_book.py --apply {out}"
        + (f" --database {args.database}" if args.database else "")
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
