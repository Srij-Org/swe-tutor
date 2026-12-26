# Personal Tutor (formerly SWE Tutor) - notes for agents

A personal learning app for any subject (docs/SUBJECTS.md); each subject's goal is the learner's own.
Software engineering's goal is a better, well-rounded software engineer (with an interest in applied
AI and ML systems). Keep its wording about that goal, never about founding engineers or startups. Design: docs/ARCHITECTURE.md. Users' docs: README.md, START-HERE.md, docs/GUIDE.md; keep
them plain-English and in step with what you change.

**Who's learning is data, not code.** The `learner_profile` setting ("About you") fills
`prompts.LEARNER_PROFILE` in every system prompt (`llm/client.py`); `strong_tracks` marks tracks they
know well. Write prompts, code and tests for any learner, with no one person's background in them.

## Map

| Where | What |
|---|---|
| `src/swe_tutor/api/` | FastAPI routers: `learn` (sessions, answers), `content`, `meta`, `interviews`, `codebases`, `pocket`/`cloud`/`auth` (phone) |
| `src/swe_tutor/engine/` | Learning logic, no model calls: `mastery`, `frontier`, `diagnostic`, `scheduler` (FSRS), `session` (step queue), `prepare` (writes ahead), `jobs` (long calls you can leave running); `lesson_help` ("Help me get this" cards, which do call Claude, on request) |
| `src/swe_tutor/llm/` | All Claude calls via `client.py`; `prompts.py`, `schemas.py`, `generate.py` (kinds, checks, bank), `grade.py`, `batch.py` |
| `src/swe_tutor/runner/` | Runs Python/shell answers sandboxed, checks maths with sympy |
| `src/swe_tutor/vault/` | Obsidian notes (`notes.py` templates, `writer.py` marker blocks) |
| `src/swe_tutor/db/` | `models.py`, `settings_store.py` (defaults, incl. per-purpose models), `private.py`, `leases.py` |
| `src/swe_tutor/curriculum/` | Curriculum code: `subjects.py`, `check.py`, `misbeliefs.py`, `loader.py`, `depth.py` |
| `curriculum/` | Curriculum data: YAML tracks, concepts, projects; other subjects in `subjects/` (format: curriculum/README.md) |
| `frontend/src/` | Vite + React 19 + TS + Tailwind v4 + TanStack Query + react-router 8: `pages/`, `components/`, `brain/`, `api.ts` |

Stack: Python 3.13 with uv, SQLAlchemy 2 + Alembic, SQLite at `data/tutor.db` (gitignored; Postgres
for the phone). Frontend uses pnpm.

## Every task

- Dev scripts and tests use temp `TUTOR_DATA_DIR` / `TUTOR_VAULT_DIR` paths, away from the real data
  dir and the real vault (`~/Documents/Obsidian/SWE Brain`). `.env` may point `TUTOR_DATABASE_URL` at
  the shared phone database (Supabase), so a dev server or script also sets `TUTOR_DATABASE_URL`,
  `SUPABASE_SESSION_URL` and `ANTHROPIC_API_KEY` empty and `TUTOR_VAULT_GIT_DIR` to a temp path
  (`make dev` does none of this). `.claude/launch.json` `api-check` (+ `frontend-check`,
  `phone-check`) does it; replace its temp paths with your own. Tests need nothing: conftest's
  autouse `offline` fixture does it for them.
- `db.base.init_engine` migrates by default: pass `migrate=False` when reading or backing up a real
  database (the Mac app is what migrates the shared one).
- Claude calls go only through `llm/client.py` (per-purpose model routing, cost log, budget,
  server-side refusal fallbacks). Defaults: Sonnet 5.5 for routine work, Opus 5.5 for judgement.
  With `claude_backend: "subscription"` (Mac only) the same calls run Claude Code on the learner's
  Claude account (`llm/claude_code.py`); new call paths go through `structured`/`text`/`stream` so
  both backends serve them.
  A new purpose needs a model in `settings_store` `"models"`, an `EFFORT` entry (and
  `NON_ESSENTIAL` if the budget may skip it) in `client.py`, and a label in `labels.ts` (`PURPOSES`).
- Keep system prompts in `llm/prompts.py` stable: they are the prompt-cache prefix (one per subject).
- **Each subject is its own space** (docs/SUBJECTS.md): a device is in one subject, sent as the
  `X-Tutor-Subject` header (`frontend/src/subjectStore.ts`) and held by `scope.py`. Scope through the
  graph (`load_graph` reads it; `scope.use(sid)` or `subject=` outside a request), never by reading
  the header yourself; queries that bypass the graph filter by `graph.studying()`/`in_scope`,
  `stats.in_subject` (rows with a topic), or `subject_id` on sessions and LLM calls. A setting each
  subject has its own of goes in `settings_store.PER_SUBJECT` (read and written through
  `get_setting`/`set_setting` as usual).
- Anything that adds mastery evidence goes through `engine/award.py` (`answer`, `record`, `credit`, `place`;
  `revise`/`settle` for a mark changed later), never `mastery.record_direct` directly: it applies what a level
  needs besides right answers (`engine/gates.py`), the later-day rule and the reviews, and the replay of past
  answers (`rescore.replay_all`) uses it too, each held to the rules of its day (a new rule gets a start date).
  `Mastery.covered` is deferred (read it through `mastery.with_concepts`).
- **Nothing is on until the learner chooses it** (`active_subjects` starts `[]`), and a subject shows only
  its own things. Anything only some subjects use asks `subjects.features(db)` / `useFeatures()`, never
  `subject == 'swe'`; conftest switches SWE on for tests, and `tests/test_fresh_install.py` starts blank.
- Topic targets are read from `Topic.target_level` (the graph), never from the YAML: the learner's
  depth plan (`curriculum/depth.py`, applied in `loader.sync_to_db`) rewrites them.
- No daily session is empty: `session.start_daily` falls back to `keep_going_steps`. Code that
  limits what comes next (caps, rests, the depth plan's open-topic limit) changes *what* is
  offered, never stops the learner studying more.
- A beginner in a subject (`frontier.beginner`) gets its starting tracks first and no question before a lesson. conftest has
  the stage off (`frontier.BEGINNER_TOPICS`); `tests/test_beginners.py` and the replay `tests/test_new_learner.py` turn it on.
- "Right" is `mastery.CORRECT_SCORE` (0.8) and "partly right" is `mastery.PARTLY_SCORE` (0.6) everywhere;
  reference them rather than literals (`api.ts` mirrors both; `tests/test_frontend_mirrors.py` checks).
- Questions and lessons are written ahead by worker threads (`engine/prepare.py`). Tests run without
  threads: queued jobs wait until a test calls `preparer.drain()`; conftest resets the queue. Pages' data is
  fetched when you only point at a link (`prefetch.ts`), so reading it starts nothing paid: an open page asks (`POST /prepare`).
- Any query that picks bank questions filters `Item.application_id.is_(None)` (as
  `generate.load_bank` does), so interview questions stay in drills.
- Topic-picking code respects drill-only tracks (`loader.is_drill_track`/`is_drill_topic`) and repo
  tracks (`loader.is_repo_track`); see Interviews and Codebases below.
- The running app (Personal Tutor.app; SWE Tutor.app on installs from before the rename; :8765) serves `frontend/dist`: run `make build` after frontend
  changes before checking there. An open window takes the new build at its next change of page (`frontend/src/build.ts`).

## Commands

`make test` (pytest in parallel via pytest-xdist, then vitest; keep it fast and offline, and keep each
test independent: no shared files, ports or state outside `tmp_path` and the conftest fixtures; `-n0`
runs pytest in one process, for a debugger), `make check` (ruff + tsc + oxlint's errors + tests),
`make build`, `make dev` (API :8765 with reload + Vite :5173). One test: `uv run pytest
tests/test_x.py::test_name` or `pnpm -C frontend exec vitest run <file>`. `make test-live` (`-m live`)
calls the real API and costs money; run it only when asked. Pytest fixtures (`tests/conftest.py`):
`db`, `graph`, `fake_llm` (fakes `llm.structured` and question writing); use them, don't rebuild them.
Ruff checks but `make check` doesn't enforce `ruff format`; keep diffs to the lines you change.

`make test-ui` (Playwright in the Chrome on this Mac, under a minute; run it before merging UI work) is for what
jsdom can't show: the brain, the Graph, real keys and scrolling. Its tests are in `frontend/e2e/`; `tests/ui/serve.py`
gives them a fresh build over a made-up learner in a temp folder, makes the sessions they open (`seed`), and runs the
phone's app beside it in its real mode (`seed.phone`, its port).

The default branch is `initial-build` (no `main`); branch from it and open PRs against it.
CI is local: run `make check`, then open the pull request and merge it as soon as it passes.
GitHub Actions run only by hand
(`.github/workflows/test.yml`, `installer.yml`), so pull requests spend no Actions minutes. Frontend tests sit beside the code
(`frontend/src/**/*.test.ts(x)`, jsdom, fixtures in `src/test/`): pure logic, and components driven
like a user (keys, clicks) against a faked `fetch`. A new page, step type or question kind gets one.

## Changing things

- **Schema**: edit `db/models.py`, then `uv run alembic revision --autogenerate -m "..."`. New NOT
  NULL columns get a `server_default`. Migrations only add things (the phone may run a commit behind
  or ahead), and the new head goes in `db/schema_head.py` (a test checks).
- **Subjects** (`curriculum/subjects.py`, curriculum/README.md "Subjects"): software engineering is
  the subject `swe` (the `curriculum/` folder itself); others are folders in `curriculum/subjects/`
  or the learner's `data/subjects/`. Generic prompts say `{FIELD}`/`{EXPLAIN}`/`{DEPTH_LADDER}`
  (and `{{contexts}}`, `{{sources}}`... from `SubjectSpec.words`) where the subject's wording goes; pass `topic=` to `llm.structured/text/stream` (and `generate.validate_item`) on any call about a
  topic so its subject fills them and its cost counts there (`tests/test_call_subjects.py` lists the calls with none; SWE's filled text must stay byte-identical, `tests/test_subjects.py`).
  Interview, LeetCode, project, codebase and code-review prompts stay software engineering's. Only
  `active_subjects` reach sessions (`Graph.idle`), and only the request's subject among them (`scope.py`); SWE-only steps check that its tracks aren't idle.
  Pages, the dashboard and the vault list `graph.shown()` (idle subjects left out); keep idle tracks in
  the full graph. Problems subjects (maths, physics: `subjects.problem_tracks()`) get `PROBLEM_KINDS`/`PROOF_KINDS` and
  no code; maths notation goes by `subjects.is_maths(track)`, never a track id. A learner's own subject
  wins over a ready-made one with its id or a topic's name.
  Theory subjects (`subjects.theory_tracks()`, no queries) get their own kinds
  (`generate.THEORY_KINDS`, incl. `critique`/`argue`) and rules in the request, never the system prompt;
  `misconceptions.yaml` feeds them (`curriculum/misbeliefs.py`). Topic names are unique across subjects.
  New subjects: Claude drafts them (`llm/subject_builder.py`, `api/subjects.py`, drafts in
  `data/subject-drafts/`) or the `subject-profile` skill writes them; both pass
  `curriculum/check.check_subject` (`python -m swe_tutor.curriculum.check <dir>`).
- **Curriculum**: `curriculum/tracks/*.yaml` and `curriculum/concepts.yaml` (every topic needs a core
  concept); `tests/test_curriculum.py` validates both, and `curriculum/contrasts.yaml` (confusable pairs,
  one per anchor topic, for the `contrast` kind). Track ids that get special question kinds are
  in `generate.kinds_for`.
- **Programming language**: a track's code language is `language:` in its YAML (a topic may say
  `language: none`); one track per language has `teaches_language: true`, and every other topic in
  that language builds on it (`loader.language_gaps`, tested). Lessons and questions get the language,
  and a bridge from one the learner knows, from `engine/languages.py`. Steps: curriculum/README.md.
- **Added topics**: catch-ups and interview proposals live in `data/added-topics.yaml`, the learner's
  data; approved curriculum research goes in `curriculum/custom/added-topics.yaml`
  (`llm/curriculum_research.py`). Pass `additions=settings.added_topics_path` to every `read_tracks`/`load_curriculum`
  call that syncs the DB (tests pass none). `additions=` also loads each repo's
  `data/repos/*/imported-track.yaml`.
- **Session step type**: handle it in `prepare.needs`/`readiness`/`step_key` (or a preset
  `item_id`), `session.current`/`apply_learning`, and `CONTEXT_LABEL` (`components/session/labels.ts`).
- **Vault note layout**: bump `VAULT_VERSION` (`vault/writer.py`); older notes are rebuilt once,
  keeping the learner's text (`writer.rebuild`). Aliased links inside tables escape the pipe
  (`notes.aliased(..., in_table=True)`).
- **Question quality** (`llm/quality.py`): new written questions are checked for points they never
  ask for (one idea a point; bump `quality.RULES` when the rules change, so the bank is checked again), and `key_concept` is always one of the topic's own (`quality.match`) or blank; older unused
  questions are gone through in the background (`check_bank`). Tests have it off (`quality.CHECK`).
- **Near misses** (`grade.second_mark`): a written answer first marked 0.6 up to 0.8 is marked again, blind, and
  averaged (`feedback.marks`). `session._submit` asks for it, never `grade.grade`: interviews, lesson help and
  questions before a lesson are marked once.
- **Open-book questions** (`llm/open_book.py`): `Item.data["open_book"]` holds a reference card that
  never contains the answer. Judged in `generate.store_items`; interview, codebase, drill and phone
  questions are never judged, and `phone_fit` keeps open-book ones off the phone. The `open-book` and
  `grading-audit` skills (`.claude/skills/`) do this judging, and audit answer marking, in a Claude
  Code session instead of with API credits.

## Phone (docs/PHONE.md)

The same app runs on Vercel with `TUTOR_MODE=cloud` against a shared Supabase Postgres
(`TUTOR_DATABASE_URL`); SQLite stays the default and tests stay on it. Its API is an allowlist
(`capabilities.CLOUD_ROUTES`); it never runs code, writes the vault or migrates. So:
- Portable SQL only: JSON fields through `Item.data["key"].as_...()`, booleans bound, ordering explicit.
- Pages keep a fixed query count (`tests/test_query_budget.py`): on Postgres each query is a round trip.
- **Every byte read is metered** (Supabase free plan: 5 GB a month, docs/PHONE.md "Egress"; it was
  exceeded in Nov and Dec 2026). Anything on a timer, at start-up, on every page or after every answer
  reads only the columns it needs (never whole `Attempt`/`Item`/`Lesson`/`StudySession` rows to count,
  list or check existence: `stats.light_answers`, `generate.latest_lesson_id`), or skips when nothing
  changed. `tests/test_egress_budget.py` replays a day and fails if it reads too much: fix the read
  rather than raise its budget, and check big changes with `scripts/egress_profile.py`.
  `db/meter.py` counts the month; a background read that can wait checks `meter.saving()` first.
- Scripts and agents read a backup in `data/backups/`, not the shared database
  (`snapshot.reading_source`; `--live` only when asked).
- Rows kept in process (`graph._curriculum`, `generate._bank_text`) are forgotten by ORM flushes: change
  topics, tracks, prerequisites and questions through the ORM, or call their `forget_...` after a bulk
  statement.
- Phone reviews are `review` steps with `phone: True` in `pocket` sessions; their questions pass
  `generate.phone_fit`.
- Deploys are by hand (`vercel deploy --prod`). When a migration has landed, restart the Mac app
  first so it migrates the shared database, then deploy.

## Interviews (docs/INTERVIEWS.md, `engine/interview.py`)

- Interview questions are items with `application_id` set. Profiles in `data/interviews/profiles/`
  import with no model calls; check with
  `uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles`.
- **Ladder** (`engine/ladder.py` pure rules, `interview.py` picks): design and coding questions are
  asked at your rung, built up from one section to whole timed questions.
- **Key terms** (`engine/key_terms.py`): design questions list the terms they lean on
  (`interview.needs`); terms live in one shared catalogue (`key_terms` table, general ones in
  `curriculum/interview/key-terms.yaml` with checks in its practice folder), so got in one drill is
  got in all. Resolve ids through `key_terms.catalogue().resolve` (aliases). Below the top rung a
  unit's unmet terms are checked first; a profile points at catalogue terms with a `note` and
  defines only its own domain's. The `interview-key-terms` skill writes a profile's terms from its
  posting (`interview_import --check ... --terms <slug>` lists the catalogue); a check never repeats
  its card's worked example (`key_terms.giveaway`).
- **Technique topics** (`iv-...`, track `interviewing`) are drill-only: kept out of the frontier,
  review units (`scheduler.ensure_unit` returns None), goals, focus sessions and the phone; the Map
  puts them in the distributed lobe (`brain/regions.ts sharedRegion`). Their content ships in
  `curriculum/interview/`, owned by the built-in `interview-practice` application (status `builtin`,
  never listed); check with `uv run python -m swe_tutor.engine.method_import --check curriculum/interview`.
- **Break it down** (`interview.break_down`, writer `llm/interview.write_breakdown`): small
  knowledge questions on a stuck design question's section, kept in its application with
  `interview.breakdown_of`; their steps carry `breakdown` (no lesson on a miss), then the design step
  returns with `held_answer`.
- **My questions** (`engine/own_questions.py`, slug `my-questions`, profile `own: true`): questions
  the learner pastes in. Never listed with applications, never steering daily learning; prepared via
  the API (`interview_own`) or the `my-questions` skill; items keep `interview.original`; waiting ones
  live in its `state["own_pending"]`.

## Codebases (docs/CODEBASES.md, `engine/codebase.py`, `engine/repo_import.py`)

- A repo's files are written by the `codebase-profile` skill and imported with no model calls.
- Its items have `repo_id`, and their `topic_id` is always one of its own track's (`rp-<slug>-...`,
  track `repo-<slug>`), or, for a repo folded into a curriculum track with `repo.track`, that track's
  (this app's repo folds into `codebase`).
- For a `repo-` track sessions write nothing (the only in-app writer is the "Write more" button,
  `llm/codebase_topup.py`, which keeps only questions passing `repo_import.build_item` and saves
  them to `bank/app-topups.yaml`): `prepare.needs` skips its topics;
  `generate.select_item`/`select_retest`/`get_lesson` defer to its bank. Daily sessions never start a
  repo topic (reviews only) and the phone never sees one (`generate.phone_eligible`).
- **Private repos**: `db/private.py` strips their content from every flush (items, lessons, attempts,
  chats, notes, clarifications, explanations, repos). Change those tables through the ORM only; a bulk
  `update()`/`insert()` bypasses the guard and sends private code to the shared database.

## The ember brain (`engine/brain.py` heat, `frontend/src/brain/`)

- three.js loads only where `webglAvailable()` (never in jsdom), so tests see the still fallback.
  Geometry is pure (`brain/layout.ts`, `folds.ts`, `cortex.ts`, `fibres.ts`, `fit.ts`) and tested on its own.
- Pages drive it through `brain/stage.ts`; import `brain/scene` only dynamically (it pulls in
  three.js). A page test mocks `useBrainDrawable` to see its 3D view.
- A page gives the brain its place by leaving it an empty `BrainRoom` (in its skeleton too), which `fit.ts` fills;
  one that takes it over calls `claimBrain` in a layout effect, before its data loads (else the brain sets off for the
  corner). What moves is a tween (`tweens.ts`), whose clock passes only as frames are drawn.
- Every page shows the same half of it, the one most of Today's labels are about (`stage.faceLabels`); a viewpoint is
  written for the left half and mirrored by `framing.onHalf`.
- What shows and what a click finds are one rule (`brain/marks.ts`): topics on the far side wait until the
  brain is turned, ones not started until their region is pointed at (`scene.reveal`) or a line reaches them.
- Ember draws it Molten (`crust.ts`), in the obsidian the owner picked; Ash draws Instrument dust. The owner
  chose "dimmer": light stays red and orange (never yellow), nothing blooms, overlapping light takes the brightest
  (`MaxEquation`). Charts follow it (`charts.rampAt`, `--lvl-*` stop at orange; topic marks keep the
  full ramp). Check looks in `frontend/lab.html` (dev server, no API calls).

## Frontend conventions (docs/ARCHITECTURE.md §18)

- A `useMutation` whose error is drawn beside its button sets `meta: { inline: true }` (otherwise a
  failure raises an island message); page-level query errors use `PageError` with `onRetry`.
- Overlays use `Dialog` (`components/ui.tsx`), menus close with `useDismiss`; a page's shortcuts are `usePageKeys` (never
  a `keydown` listener added on each render: it misses presses) with `typing()`/`acting()`; radio groups use
  `onRadioArrows`/`radioStop`, and a search field with results under it `useResults` (all `focus.ts`).
- Where a page is in the app is one list, `components/nav.ts` `PLACES` (a new page needs a line): the header's trail,
  the tab's title, the rail and ⌘K's recent places go by it. A page about one thing adds its name with `useTitle`.
- Where you are on a page is in its address (a tab; the Map's view, track and topic); what you'd typed, ticked or
  opened there is `useKept` (`kept.ts`; a fold is a `Fold`), so Back finds it.
- A page scrolls in `main` (a panel beside it is `sticky`): one with a scroller of its own loses your place on Back
  and ignores Page Down. A part whose code is loaded when it's shown (`lazy`) goes inside `OnDemand`.
- Each page is its own download, loaded by its route in `main.tsx` (`lazy={page(…)}`): nothing in `components/` imports a
  page, or it comes with all of them. A big library (charts, Mermaid, the editor) goes in the file that draws with it.
- What was fetched in the last 10 s is shown without asking again unless something has changed since (`queryClient.ts`), so
  a request that changes something goes through `api` or `send` (`api.ts`), which note it, never a bare `fetch`.
- Something that waits on Claude says so with `Waiting` and is `timed` under the same kind (`waits.ts`). One that takes a
  minute or more is a job instead (`jobs.start`, then `useJob` and `JobNote`; a line in `jobs.ts` `JOB_KINDS`), which carries
  on when you leave: it commits before it asks Claude, and pressing again joins it.
- An address that ends in `#part` opens the page there: the part calls `useAnchor` (`anchor.ts`).
- A change that saves as you make it uses `useSave` (`save.ts`), so two quick ones both count; a setting uses `useSetting`
  (`settings.ts`) with `SavedNote` and `SaveError` beside it. Only long text gets a Save button, and is a draft
  (`useDraft`, `drafts.ts`) until it's saved. What nothing brings back takes two presses (`SureButton`).
- Settings and Plan are sections (`components/Sections.tsx`), each with its own address in `nav.ts`: link to the section.
- In a session, a question's keys are `useAnswerKeys` and its buttons `AnswerBar` (the same `Ways` for both), trying an
  answer is `useRun`/`Ran`, and a model answer is drawn by `ModelAnswer` (`components/session/`; given `response`, beside
  yours), never as plain Markdown.
- The guide (`/guide`, `guide/sections.ts`) and docs/GUIDE.md "How to use it well" say the same things
  (`tests/test_guide.py`); a learning feature worth explaining gets a section, and a `WhyLink` beside it.
- Pages use `PageHeader` and the `PAGE*` widths; a row that opens something uses `ROW`/`ROW_LINK`; a
  link styled as a button is a `LinkButton`.
- Counts go through `plural()` (`text.ts`), today's date through `localDay()` (never `toISOString`), question kinds through `kindLabel()` (`labels.ts`; every
  `ItemKind` needs a label, `tests/test_frontend_mirrors.py`).
- Tones are `accent | muted | good | warn | bad` only: green, amber and red mean status.
- Hints are `Tip`s, not `title=`; text you read is 12 px or more (`text-label`, `text-xs`, `text-compact`; `text-micro`
  is for tick marks and key labels); colours are CSS variables (`tests/test_frontend_ratchets.py`). A new page's test
  calls `expectAccessible()` (`src/test/axe.ts`).

## Installer (START-HERE.md, `scripts/install.sh`)

Installs from before the rename keep `SWE Tutor.app`, their shortcuts and the `SWE Brain` vault
(`config.launcher_name`/`default_vault`, the scripts' `NAME`); internal names (`swe_tutor`, `tutor`,
`TUTOR_*`, the `swe` subject) never changed.


For non-technical people, via `Install Personal Tutor.command` (Mac, `scripts/install.sh`) or `Install
Personal Tutor.cmd` (Windows, `scripts/install.ps1`, plain ASCII, with `scripts/launch.ps1` behind its shortcuts):
both download pinned, checksummed uv and Node into `.tools/`. The versions and checksums live only in
`scripts/tools.lock` (`tests/test_installers.py`); keep them in step with `.python-version`, pnpm's
`packageManager` and the Node engine range. The `Windows installer` workflow (run by hand, after changing what it depends on) runs `install.ps1`. The API key is pasted in the app (`POST /settings/api-key` writes `.env`).
