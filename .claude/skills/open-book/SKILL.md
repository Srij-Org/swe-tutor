---
name: open-book
description: Judge which Personal Tutor bank questions should be open-book (asked with a short reference card beside them) in this Claude Code session instead of with API credits - exports the questions, writes the verdicts and cards, then checks and summarises them for the learner to apply. Use for "/open-book", "judge open-book questions", "which questions should be open-book" or "/open-book sample <N>".
---

# Judge open-book questions

The app asks every question from memory unless it's marked open-book (`llm/open_book.py`,
docs/ARCHITECTURE.md "Open-book questions"). You do the judging that the `open_book` API call
would do, and write the same report rows. The app checks every card again before marking anything.

## Never

- Write the database, `data/tutor.db`, `.env` or the vault. Only `scripts/open_book.py` touches the
  database, and only `--apply`, which the learner runs (or tells you to run) after reading the summary.
- Put the answer on a card: not the correct option's wording, the expected output, the result of
  the calculation, or a worked solution. A card must not make one option stand out.
- Change a row's `id`, `prompt`, `topic_id`, `track`, `level` or `kind`. Apply skips a question
  whose `prompt` doesn't match.

## The rules

Read `OPEN_BOOK_JUDGE` in `src/swe_tutor/llm/prompts.py` every time and judge by it exactly: it is
the same judge the app runs on new questions. In short, a question is open-book only when what
memory would supply is a fact engineers always look up (an exact flag, a full signature, a
constant, a rarely used command's syntax), and with that fact in hand the question still needs
thinking. Ideas, trade-offs, mental models and everyday commands stay closed-book. L1 is almost
never open-book. When in doubt: closed-book.

## Steps

1. **Export** the questions (no model calls). Use `--spread N` for a sample across tracks and
   levels, or nothing for the whole bank:

   ```bash
   uv run python scripts/open_book.py --export --spread 40
   ```

   It prints the file: `data/backups/open-book-questions-<time>.json`, a list of rows. Judge each
   row by its `question` field (the question with its answer, so you can keep the answer off the card).
2. **Judge** every row and fill in `judged: true`, `open_book`, `why` (one sentence: what memory would
   hold, and why that is or isn't worth it) and, for open-book ones only, `reference`: Markdown under
   150 words, like documentation (a short table or list is fine), the facts the question relies on.
   - Up to about 80 rows: judge them yourself.
   - More: split the file into chunks of about 80 and give each to a subagent (Agent tool,
     general-purpose), at most 4 at a time. Each one gets this file's "Never" and "The rules"
     sections, the path of `prompts.py` to read, its chunk's path, and where to write its filled-in
     chunk. Then join the chunks back in the original order. Check that every row is judged and its
     id is unchanged.
3. **Write** the filled-in rows to `data/backups/open-book-<time>.json` (same time as the export),
   dropping each row's `question` field.
4. **Check and summarise:**

   ```bash
   uv run python scripts/open_book.py --summarise data/backups/open-book-<time>.json
   ```

   It lists any card that gives the answer away or is too long. Rewrite those cards, or make the
   row closed-book, and run it again until nothing is listed. It writes the `.md` summary beside the report.
5. **Report** to the learner: how many of how many were open-book, by track and level, two or three
   examples with their cards, and the path of the summary. Then give the apply command, and run it only
   when they say so:

   ```bash
   uv run python scripts/open_book.py --apply data/backups/open-book-<time>.json
   ```
