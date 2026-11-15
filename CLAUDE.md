# SWE Tutor - notes for Claude

Personal learning app (goal: a better, well-rounded software engineer, with an interest in applied AI
and ML systems). Keep the app's wording about that goal, never about founding engineers or startups.
See docs/ARCHITECTURE.md for the design.
Who's learning is data, not code: the `learner_profile` setting ("About you" in Settings) fills
`prompts.LEARNER_PROFILE` in every system prompt (`llm/client.py`), and `strong_tracks` marks the tracks
they know well. Never write one learner's background into prompts, code or tests.

- Backend: Python 3.13, uv, FastAPI, SQLAlchemy 2 + Alembic, SQLite (`data/tutor.db`, gitignored).
- Frontend: `frontend/` - Vite, React 19, TypeScript, Tailwind v4, TanStack Query, react-router 8.
- Claude calls only go through `src/swe_tutor/llm/client.py` (per-purpose model routing, cost log,
  budget, server-side refusal fallbacks). Default models: Sonnet 5.5 for routine work, Opus 5.5 for
  judgement-heavy work; see `db/settings_store.py`.
- Never point dev scripts or tests at the real data dir or the real vault
  (`~/Documents/Obsidian/SWE Brain`); use `TUTOR_DATA_DIR` / `TUTOR_VAULT_DIR` temp paths.

- Questions and lessons are written ahead by worker threads (`engine/prepare.py`). Tests run without
  threads: queued jobs wait until a test calls `preparer.drain()`, and conftest resets the queue.
- A new session step type needs handling in `prepare.needs`/`readiness`/`step_key` (or a preset
  `item_id`), `session.current`/`apply_learning`, and the frontend's `CONTEXT_LABEL`.
- "Right" is `mastery.CORRECT_SCORE` (0.8) everywhere; never hard-code a threshold.
- Open-book questions (`llm/open_book.py`) carry `Item.data["open_book"]` (a reference card, never the answer):
  judged in `store_items`, never interview/codebase/drill/phone questions, and kept off the phone by `phone_fit`.
- Interview prep (docs/INTERVIEWS.md, `engine/interview.py`): its questions are items with `application_id` set;
  any new query that picks bank questions must filter `Item.application_id.is_(None)` (as `generate.load_bank` does).
  Profiles in `data/interviews/profiles/` are imported with no model calls; check them with
  `uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles`.

Interview ladder (docs/INTERVIEWS.md "The ladder", `engine/ladder.py` pure rules, `engine/interview.py` picks): design
and coding questions are asked at your rung, built up from one section to whole timed questions. Technique topics
(`iv-...`, track `interviewing`) are drill-only: `loader.is_drill_track`/`is_drill_topic` keep them out of the
frontier, review units (`scheduler.ensure_unit` returns None), goals and focus sessions, and the phone; the Map puts
them in the distributed lobe (`brain/regions.ts sharedRegion`). Their lessons, guides and practice questions ship in
`curriculum/interview/` (owned by the built-in `interview-practice` application, status `builtin`, never listed);
check with `uv run python -m swe_tutor.engine.method_import --check curriculum/interview`.
"My questions" (`engine/own_questions.py`, slug `my-questions`, profile `own: true`) holds questions you paste in:
never listed with applications and never steering daily learning; prepared with the API (`interview_own`) or by the
`my-questions` skill, its items keep `interview.original`. Waiting ones live in its `state["own_pending"]`.

Codebases (docs/CODEBASES.md, `engine/codebase.py`, `engine/repo_import.py`): a repo's files are written by the
`codebase-profile` skill and imported with no model calls. Its items have `repo_id` and their `topic_id` is always one of
its own track's (`rp-<slug>-...`, track `repo-<slug>`; or, for a repo folded into a curriculum track with `repo.track`,
that track's, e.g. this app's `codebase` track). For a `repo-` track nothing is written in the app
(`prepare.needs` skips its topics; `generate.select_item`/`select_retest`/`get_lesson` defer to its bank). `additions=`
also loads each repo's `imported-track.yaml` from `data/repos/`. Daily sessions never start a repo topic (reviews only)
and the phone never sees one (`generate.phone_eligible`). A private repo's content is stripped from every flush by
`db/private.py` (items, lessons, attempts, chats, notes, explanations, repos): change those tables through the ORM
only, never bulk `update()`/`insert()`, or private code reaches the shared database.

The ember brain (`engine/brain.py` heat, `frontend/src/brain/`): three.js loads only where `webglAvailable()` (never in
jsdom), so tests see the still fallback; geometry is pure (`brain/layout.ts`, `cortex.ts`, `fibres.ts`) and tested on
its own. Pages drive the brain through `brain/stage.ts` (never import `brain/scene` statically: it pulls in three.js); a
page test mocks `useBrainDrawable` to see its 3D view. Ember draws it Molten (`crust.ts`), Ash draws Instrument dust. The
owner chose "dimmer": its light stays red and orange (never yellow) and nothing blooms, and charts follow it
(`charts.rampAt`, `--lvl-*` stop at orange; topic marks keep the full ramp); overlapping light takes the
brightest (`MaxEquation`) rather than adding up. Check looks in `frontend/lab.html` (dev server, no API calls).

Frontend conventions (docs/ARCHITECTURE.md §18): a `useMutation` whose error is drawn beside its button sets
`meta: { inline: true }` (otherwise a failure raises an island message); page-level query errors use `PageError` with
`onRetry`; overlays use `Dialog` (`ui.tsx`) and shortcut handlers use `typing()`/`acting()` (`focus.ts`); pages use
`PageHeader` and the `PAGE*` widths; a row that opens something uses `ROW`/`ROW_LINK`; a link styled as a button is a
`LinkButton`; counts go through `plural()` (`text.ts`) and question kinds through `kindLabel()` (`labels.ts`). Tones are
`accent | muted | good | warn | bad` only: green, amber and red mean status.

Setup for non-technical people: START-HERE.md and `scripts/install.sh` (via `Install SWE Tutor.command`), which
downloads pinned, checksummed uv and Node into `.tools/`. Keep its versions in step with `.python-version`, pnpm's
`packageManager` and the Node engine range; the API key is pasted in the app (`POST /settings/api-key` writes `.env`).

Commands: `make test` (pytest, then the frontend's vitest; must stay fast and offline), `make check`, `make build`.
Frontend tests live beside the code (`frontend/src/**/*.test.ts(x)`, jsdom, fixtures in `src/test/`): pure logic,
and components driven like a user would (keys, clicks) against a faked `fetch`. A new page, step type or question
kind gets one.
Schema change: edit `db/models.py`, then `uv run alembic revision --autogenerate -m "..."`, and give
new NOT NULL columns a `server_default`.
Curriculum: `curriculum/tracks/*.yaml` and `curriculum/concepts.yaml` (every topic needs a core concept);
`tests/test_curriculum.py` validates both.
Topics created for the learner by catch-ups live in `data/added-topics.yaml` (their data, not the repo's):
pass `additions=settings.added_topics_path` to every `read_tracks`/`load_curriculum` call that syncs the DB
(never in tests).
Vault: changing a note layout needs a `VAULT_VERSION` bump; older notes are rebuilt once, keeping the
learner's text (`writer.rebuild`). Aliased links inside tables must escape the pipe (`notes.aliased(..., in_table=True)`).

Phone (docs/PHONE.md): the same app runs on Vercel with TUTOR_MODE=cloud against a shared Supabase Postgres
(TUTOR_DATABASE_URL; SQLite stays the default and tests stay on it). Its API is an allowlist
(`capabilities.CLOUD_ROUTES`); it never runs code, writes the vault or migrates. So:
- Migrations only add things (the phone may run a commit behind or ahead), and a new one goes in
  `db/schema_head.py` (a test checks).
- No SQLite-only SQL: JSON fields through `Item.data["key"].as_...()`, booleans bound, ordering explicit.
- Pages keep a fixed query count (`tests/test_query_budget.py`): on Postgres each query is a round trip.
- Phone reviews are `review` steps with `phone: True` in `pocket` sessions; their questions pass `generate.phone_fit`.
