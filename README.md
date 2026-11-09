# SWE Tutor

A local, evidence-based AI tutor for becoming a better software engineer. It finds
the edge of your understanding with adaptive diagnostics, teaches at your frontier, schedules
reviews with FSRS, finds resources on the web, guides you through projects, and writes everything into
an Obsidian vault.

**New here, or not technical? Follow [START-HERE.md](START-HERE.md).** It sets everything up on a Mac
with one installer and no terminal knowledge.

## Setup (once)

The easy way, on a Mac with nothing installed: run `bash "Install SWE Tutor.command"`
([scripts/install.sh](scripts/install.sh)). It downloads pinned, checksummed copies of uv (and so
Python) and Node.js with pnpm into `.tools/` (or uses yours, if you have them), installs everything,
builds the frontend, adds the launcher (below) and opens the app. Run it again to update.

With uv and pnpm of your own:

```bash
make setup          # Python deps (uv), frontend deps (pnpm), frontend build
```

Create an API key at <https://platform.claude.com/settings/keys> (set a monthly spend limit
there too), then paste it on the Welcome page (or in Settings → Claude API): it's checked with
Anthropic and saved to `.env` in this folder. Or put it there yourself:

```
ANTHROPIC_API_KEY=sk-ant-...
```

In Obsidian, choose **Open folder as vault** and pick `~/Documents/Obsidian/SWE Brain` (the
tutor creates it on first start). Optional, and set up for you once installed: the community
plugins **Extended Graph** (typed graph links and views) and **Iconic** (icons by note kind and
status), and the **Minimal** theme (Appearance → Themes) with its **Minimal Theme Settings** plugin.

Then describe your background and goals in a few sentences in **About you** (on the Welcome page,
later in Settings), and pick any tracks you already know well: every lesson, question and grade is
written with it in mind. Left empty, the tutor assumes no particular background.

## Daily use

```bash
make run            # or: uv run tutor
```

This opens <http://127.0.0.1:8765>. Pick a length (15 minutes is a *minimum day*: due reviews and
one coding question) and press **Start today's session**. Optional: `make launcher`
adds a *SWE Tutor* app to `~/Applications`, with a shortcut on the Desktop, so you can start it
from there, Spotlight or the Dock: it stays in the Dock while the tutor runs, and quitting it (or
Settings → Quit) stops the tutor. Use the shortcut rather than copying the app: a copy doesn't get
the launcher's fixes.
The first time, allow it to use your Documents folder when macOS asks, so it can update your
Obsidian vault.

Keyboard, while answering: `A`–`E` pick an option (on a "Why?" question, the answer and then the
reason; `Esc` goes back to the answer) · `1`–`4` submit with your confidence · `0` I don't know ·
`N` new to me (learn the missing ideas first, then come back to the question) · `H` hint (it opens the
tutor) · `Enter` continue, after a question or a lesson part. While typing in an answer box or the
code editor, `⌘↵` leaves it so those keys work. Submitting, skipping and ending a session take two
presses: the first highlights the button, the second (same key or click) confirms, so a stray click
does nothing. In answer boxes, the symbols above the box insert maths (LaTeX between `$` signs,
previewed as you type); `⌥M` searches every symbol by name ("sum of", "sigma") and `Tab` jumps to
the next box in a formula. `?` in a session shows every key; `⌘K` jumps to any page or topic.
Too much movement? Settings → *Fewer animations* (or macOS's Reduce motion) turns it off.

## How it teaches

| Principle | In the app |
|---|---|
| Retrieval practice, spacing | Almost everything is a question; FSRS schedules reviews per topic and depth level, fitted to you once there's enough history |
| Knowledge frontier (Math Academy) | Prerequisite graph, adaptive diagnostic, implicit review credit |
| Interleaving | Reviews alternate across tracks |
| Small learner-paced segments, worked examples | Lessons in 2-4 parts, one skill each, with a check question after each part |
| Pretesting, productive failure (with prior knowledge) | A question before each new topic; "try first" in maths, worked examples first in programming |
| Mastery criteria, desirable difficulty | 3 right in a row to move on (partly right keeps the run going); difficulty rises with each right answer; recent answers count most, and one slip doesn't unlearn a level |
| Learning to work with AI, hand-first | An AI-native track: prompts judged by running them on test cases, specs judged by whether an agent's code passes the tests, then a change you make yourself; Claude Code labs on your own repo |
| Keep moving forward | A new topic early in every session; *Test out* skips what you already know |
| Re-testing errors | Missed ideas come back with a new question at the end of the session and next session |
| Reading before writing code (PRIMM) | A coding block every session: predict the output → modify or fix working code → write your own; build tasks combine topics |
| Quick retrieval | Reviews are quick questions (about 2 minutes); long written answers stay in practice |
| Learning by doing | Shell tasks run for real in a sandboxed folder; maths answers are numbers checked exactly, and numpy at L3 |
| Subgoal labels | Each worked-example step names its purpose, so the steps become a reusable plan |
| Systematic debugging | "Fix the bug" questions, and the tutor walks you through reproduce → hypothesise → check → fix |
| Engineering judgement | Code review of diffs, back-of-the-envelope estimates, design docs and post-mortems |
| Building whole things | A project path (notes CLI → API → search by meaning → LLM tool), the first open from day one |
| Explaining errors in your own words | After a miss, note what you missed; checked for accuracy, shown with lessons and after you answer |
| Progress monitoring | The Progress tab: levels learned, weekly accuracy, consistency, best and weakest topics |
| Confidence calibration | Rate confidence on every answer; confident mistakes are flagged |
| Guardrailed AI tutoring | The tutor knows the worked solution but reveals one step at a time; full solutions only after an attempt |
| Sustainable habits | Session lengths of 15 / 30 / 45 minutes, a weekly target, and a break prompt after 40 minutes |

## Development

```bash
make dev            # API on :8765 with reload + Vite on :5173
make test           # pytest and the frontend tests (fast, no API calls)
make test-live      # a few real Claude calls (costs cents)
make check          # lint + type-check + tests
```

See `docs/ARCHITECTURE.md` for how the code fits together.
