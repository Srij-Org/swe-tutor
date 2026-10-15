# SWE Tutor

A local, evidence-based AI tutor for becoming a founding engineer at an ML startup. It finds
the edge of your understanding with adaptive diagnostics, teaches at your frontier, schedules
reviews with FSRS, finds resources on the web, proposes projects, and writes everything into
an Obsidian vault.

## Setup (once)

```bash
cd ~/code/swe-tutor
make setup          # Python deps (uv), frontend deps (pnpm), frontend build
```

Create an API key at <https://console.anthropic.com/settings/keys> (set a monthly spend limit
there too), then put it in `~/code/swe-tutor/.env`:

```
ANTHROPIC_API_KEY=sk-ant-...
```

In Obsidian, choose **Open folder as vault** and pick `~/Documents/Obsidian/SWE Brain` (the
tutor creates it on first start).

## Daily use

```bash
make run            # or: uv run tutor
```

This opens <http://127.0.0.1:8765>. Press **Start today's session**. Optional: `make launcher`
adds a *SWE Tutor* app to `~/Applications`, with a shortcut on the Desktop, so you can start it
from there, Spotlight or the Dock: it stays in the Dock while the tutor runs, and quitting it (or
Settings → Quit) stops the tutor. Use the shortcut rather than copying the app: a copy doesn't get
the launcher's fixes.
The first time, allow it to use your Documents folder when macOS asks, so it can update your
Obsidian vault.

Keyboard, while answering: `A`–`E` pick an option · `1`–`4` submit with your confidence (hold
⌘ while typing in a text box) · `0` I don't know · `N` new to me (learn the missing ideas first,
then come back to the question) · `H` hint · `Enter` continue. In answer boxes, the symbols above
the box insert maths (LaTeX between `$` signs, previewed as you type); `⌥M` searches every symbol by
name ("sum of", "sigma") and `Tab` jumps to the next box in a formula.

## How it teaches

| Principle | In the app |
|---|---|
| Retrieval practice, spacing | Almost everything is a question; FSRS schedules reviews per topic and depth level, fitted to you once there's enough history |
| Knowledge frontier (Math Academy) | Prerequisite graph, adaptive diagnostic, implicit review credit |
| Interleaving | Reviews alternate across tracks |
| Small learner-paced segments, worked examples | Lessons in 2-4 parts, one skill each, with a check question after each part |
| Pretesting, productive failure (with prior knowledge) | A question before each new topic; "try first" in maths, worked examples first in programming |
| Mastery criteria, desirable difficulty | 3 right in a row to move on; difficulty rises with each right answer |
| Re-testing errors | Missed ideas come back with a new question at the end of the session and next session |
| Reading before writing code | Python questions go trace → reorder lines → write functions; build tasks combine topics |
| Explaining errors in your own words | After a miss, note what you missed; checked for accuracy, shown with lessons and after you answer |
| Progress monitoring | The Progress tab: levels learned, weekly accuracy, consistency, best and weakest topics |
| Confidence calibration | Rate confidence on every answer; confident mistakes are flagged |
| Guardrailed AI tutoring | Hints escalate step by step; full solutions only after an attempt |

## Development

```bash
make dev            # API on :8765 with reload + Vite on :5173
make test           # pytest (fast, no API calls)
make test-live      # a few real Claude calls (costs cents)
make check          # lint + type-check + tests
```

See `docs/ARCHITECTURE.md` for how the code fits together.
