# Architecture

SWE Tutor is a local web app: a Python backend (FastAPI + SQLite) serving a React frontend,
with Claude doing the language work and an Obsidian vault as a readable copy of your progress.

```
Browser (React)  ──HTTP/JSON──▶  FastAPI (src/swe_tutor/api)
                                   │
                                   ├── engine/      the learning science (pure Python, no LLM)
                                   │     graph ─ mastery ─ frontier ─ diagnostic ─ scheduler ─ session ─ prepare
                                   ├── llm/         everything that talks to Claude
                                   │     client (routing, cost, budget) ─ generate ─ batch ─ grade ─ tutor ─ resources ─ projects
                                   ├── runner/      runs your Python code against tests in a subprocess
                                   ├── vault/       writes markdown notes into the Obsidian vault
                                   └── db/          SQLAlchemy models, SQLite, Alembic migrations
```

## The core loop

1. **Curriculum** (`curriculum/tracks/*.yaml`) defines ~200 topics and their prerequisites. The
   loader validates it (unique ids, known prerequisites, no cycles) and syncs it into SQLite on
   every start.
2. **Mastery** (`engine/mastery.py`) keeps a Beta(α, β) belief per (topic, depth level). Every
   graded answer adds evidence, weighted by confidence, hints, speed and whether you saw the
   solution. A level is mastered when the belief reaches 80% (about two clean answers from a
   fresh start) or after three correct answers (≥ 0.8) in a row, whatever came before: the misses
   from before it clicked are dropped, so a slow start can't keep you practising for dozens of
   questions (Rawson & Dunlosky, 2011: three correct, then one per spaced review; Kelly et al.,
   2015: three in a row in a tutoring system). Your *edge* on a topic is the highest level where
   all levels up to it are mastered.
3. **Frontier** (`engine/frontier.py`): topics whose prerequisites have reached their required
   level but which aren't at target depth yet. Ranked by track priority, how many topics they
   unlock, and whether you've started them.
4. **Diagnostic** (`engine/diagnostic.py`): asks about the topic that best splits the uncertain
   part of the graph, so a right answer settles all its ancestors and a wrong one its descendants.
5. **Sessions** (`engine/session.py`): a queue of steps (review, lesson, try-first, practice,
   explain, remediation, recall: questions on a resource you marked done, written from its page,
   asked next session and again a week later). Answers update mastery, FSRS review schedules
   (`engine/scheduler.py`) and the queue itself (keep practising until mastered; remediate a
   weak prerequisite after repeated failure; ask for an explanation after mastering L2+, once
   per topic). A lesson is shown once: when a level comes round again, its block goes straight
   to questions, and practice questions can reopen the lesson (`GET /api/lessons/{topic}/{level}`).
   Questions avoid repeating themselves: the writer sees the situations already used on that
   topic and level, and a stocked question that is a near copy of one you've answered (word
   overlap ≥ 0.5) counts as seen.
6. **Preparation** (`engine/prepare.py`): a pool of worker threads (Settings: *generation
   concurrency*, default 3) takes jobs from a priority queue and writes questions and lessons
   before they're needed: the whole of an active session (nearest steps first), the next three
   answers' worth of a diagnostic (both outcomes of each), and, while the Today page is open,
   the session Start would create. Jobs are keyed by what they make, so nothing is written
   twice. If the next step still isn't ready, `session.current()` serves a ready review or
   another topic's block first, and a diagnostic asks a near-best topic (split ≥ 70% of the
   best) whose question is already written.
7. **Overnight stock-up** (`llm/batch.py`): when a session ends, the next session's questions
   and lessons go to the Message Batches API at half price; results are collected on start
   and every 10 minutes, through the same validation as live questions.

8. **Catch-ups** (`engine/catchup.py`): "New to me" on a question you can't even start. The
   question's ideas (written with it by the question writer, or worked out on demand) are shown
   as chips and highlighted in the question; you tick the new ones. Claude maps each to the
   topic that teaches it, or defines a **new curriculum topic**, which goes in
   `data/added-topics.yaml` with `required_by` making the question's topic depend on it (so the
   map, frontier, canvas and graph show the gap). Saying "new to me" overrides what the
   diagnostic inferred (`mastery.mark_unfamiliar`). A lesson and practice per topic, most
   fundamental first, then the original question (a `retry` step) go to the front of the
   session; the answer stays hidden until then. A diagnostic keeps them for the next session,
   and an unfinished catch-up carries over when a session ends.

## Talking to Claude

`llm/client.py` is the only place that calls the Anthropic SDK. Each call names a *purpose*
(e.g. `grade_deep`), which picks the model (Settings page) and effort level. Every call's
tokens and cost go into `llm_calls`, which powers the Stats page and the monthly budget.

Generated questions are checked mechanically before you see them (`llm/generate.py`):
"predict the output" answers are replaced by the program's real output, and coding exercises
are dropped unless the reference solution passes its own tests.

## Data ownership

- **SQLite** (`data/tutor.db`) is the source of truth for everything measured.
- **The vault** is a projection. The tutor only rewrites text between
  `<!-- tutor:start … -->` / `<!-- tutor:end … -->` markers; everything else, including each
  note's *My notes* section and tags you add, is yours. The tutor reads *My notes* when writing
  your lessons.
- When a note layout changes, bump `VAULT_VERSION` in `vault/writer.py`: the app re-syncs the
  vault on start, and each older note is rebuilt once from the new template, keeping everything
  you wrote in it (`writer.rebuild`).

## The vault

Notes are written to be *used*, not just stored, following the learning research:

| Research finding | What the vault does |
|---|---|
| Practice testing is among the most effective study techniques; rereading, highlighting and summarising are among the least (Dunlosky et al., 2013). Retrieval beats concept mapping (Karpicke & Blunt, 2011). | Each topic note's **Practice questions** are self-tests: the question (with its options) is visible and the answer is folded in a callout. |
| Errors followed by corrective feedback are learned well, and confident errors best (hypercorrection; Metcalfe, 2017). | **Mistakes** lists every wrong answer with your answer, the right one and why, confident mistakes first, plus patterns of misconceptions. A mistake moves to *Fixed* once that topic's level is answered right. |
| Explaining in your own words improves understanding (self-explanation, g = 0.55; Bisra et al., 2018). | **My explanation** keeps your Feynman-check answer on the topic note; lessons fold the *why* of each worked step. |
| Monitoring progress, and recording it, helps people reach goals (Harkin et al., 2016). | The **dashboard**: streak, active study time, accuracy, what to continue, reviews due, mistakes, tracks by depth reached. |

Seeing it as a whole: Obsidian's graph of 200 topics, 84 concepts and their ~1,000 links is a
hairball when everything is shown at once. So `vault/obsidian.py` sets the graph up once (per
`SETUP_VERSION`, merged with your own settings): it opens on a filtered *knowledge map*
(topics around their track's hub, coloured by status, orphans and empty links hidden), a
*SWE Tutor* bookmark group switches between saved graph views (What I know, Concept web,
Everything), and a CSS snippet makes link lines faint. With the Extended Graph community plugin
installed, those views become its states instead, and links are typed by the property they're in
(`prerequisites`, `track`, `concepts`, `topic`), so the map shows only prerequisite and track
links; node shapes mark tracks, concepts, lessons and logs (`obsidian.setup_extended_graph`). For a tidy overview, `Curriculum
map.canvas` is a generated Obsidian canvas: one box per track, topics in columns by prerequisite
depth, coloured by status.

Note types (`vault/notes.py`): the dashboard, topics, lessons, core concepts
(`curriculum/concepts.yaml`, the cross-cutting ideas that connect topics in the graph), tracks,
daily study logs, mistakes, resources and projects. Generic text (template level descriptions,
empty sections) is left out. `status/*` tags and the status icons (🟢 🟡 🔴 ⚪) share the graph's
colours. Study time counts activity, with gaps over 15 minutes counted as breaks
(`stats.session_minutes`).

## Changing things

- New topics: edit the YAML (see `curriculum/README.md`) or use curriculum research in Settings.
- Schema changes: edit `db/models.py`, then `uv run alembic revision --autogenerate -m "..."`.
  Migrations run automatically on start.
- Prompts: `llm/prompts.py`. Keep them stable - they are the prompt-cache prefix.
