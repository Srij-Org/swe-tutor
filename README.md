# Personal Tutor

A personal AI tutor for any subject you want to learn. It runs on your own computer (a Mac, Windows or
Linux), uses Claude to write lessons and questions and to mark your answers, and follows what learning
research says works:

- it finds the edge of what you know with a short quiz, then teaches the next thing you're ready for;
- almost everything is a question, and each idea comes back just before you'd forget it;
- in software engineering, code and shell commands are checked by actually running them;
- in problem-solving subjects like maths, you solve problems, find the flaw in an argument and write proofs;
- in theory subjects, lessons start from the wrong ideas people bring, label how strong each finding's
  evidence is, and questions ask you to apply ideas to new cases and judge studies;
- it writes everything you learn into an [Obsidian](https://obsidian.md) notes folder you can browse.

It starts blank: nothing is switched on until you choose it. Three subjects are ready-made:
**mathematics** (university level), **psychology** and **software engineering** (to become a better,
well-rounded engineer, with an interest in applied AI and ML systems). Study any of them, or **add your own**:
say what you want to learn and Claude drafts a map of it for you to trim and add
([docs/SUBJECTS.md](docs/SUBJECTS.md)). Each subject is its own space, with its own sessions, pages,
settings and notes folder; switch between them at the top of the app. Personal Tutor was called SWE Tutor until it taught any subject.

**New here, or not technical? Follow [START-HERE.md](START-HERE.md).** One installer sets everything
up on a Mac or a Windows PC, with no terminal knowledge. Then [docs/GUIDE.md](docs/GUIDE.md) explains the app.

## Documentation

| Document | For |
|---|---|
| [START-HERE.md](START-HERE.md) | Installing, connecting Claude, updating and removing it |
| [docs/GUIDE.md](docs/GUIDE.md) | Using the app: sessions, subjects, pages, keyboard, costs, common questions; the same "how to use it well" guide is in the app |
| [docs/SUBJECTS.md](docs/SUBJECTS.md) | Your subjects: choosing them, adding your own, and what a subject is made of |
| [docs/PHONE.md](docs/PHONE.md) | Optional: reviews on your iPhone (Supabase + Vercel) |
| [docs/INTERVIEWS.md](docs/INTERVIEWS.md) | Optional, software engineering: interview practice, and the profile file format |
| [docs/CODEBASES.md](docs/CODEBASES.md) | Optional, software engineering: learning a real repository, and its file format |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the code fits together, and why it teaches the way it does |
| [curriculum/README.md](curriculum/README.md) | The curriculum files: subjects, tracks, topics, concepts, misconceptions, projects |
| [docs/research/theory-learning.md](docs/research/theory-learning.md) | The research behind how theory subjects are taught |

## Setup (once)

The easy way, with nothing installed: on a Mac (or Linux), run `bash "Install Personal Tutor.command"`
([scripts/install.sh](scripts/install.sh)); on Windows, double-click `Install Personal Tutor.cmd`
([scripts/install.ps1](scripts/install.ps1)). Each downloads pinned, checksummed copies of uv (and
so Python) and Node.js with pnpm into `.tools/` (or uses yours, if you have them; the versions are in
[scripts/tools.lock](scripts/tools.lock)), installs everything, builds the frontend, adds the
launcher (below) and opens the app. To update later, see [Getting updates](#getting-updates). Windows also needs
[Git for Windows](https://git-scm.com/download/win), which the installer offers to install: its Git
Bash runs the shell questions.

With uv and pnpm of your own (on Windows, which has no `make`, run the commands under `setup:` in
the [Makefile](Makefile) yourself):

```bash
make setup
```

Create an API key at <https://platform.claude.com/settings/keys> (set a monthly spend limit there
too), then paste it on the Welcome page (or in Settings → Claude): it's checked with Anthropic
and saved to `.env` in this folder. Other settings you can put in `.env` are listed in
[.env.example](.env.example).

Then, on the Welcome page, choose what to learn (or add a subject), write a few sentences in
**About you** (later in Plan → About you) and pick any tracks you already know well: every lesson, question and
grade is written with it in mind. Left empty, the tutor assumes no particular background.

Optional: in Obsidian, choose **Open folder as vault** and pick `Documents/Obsidian/Personal Tutor Brain` (`SWE Brain` on installs from before the rename)
(the tutor creates it on first start, in your Documents folder: on Windows, often inside OneDrive). The community plugins **Extended Graph**, **Iconic** and
**Breadcrumbs** and the **Minimal** theme are set up for you once you install them.

## Daily use

```bash
make run
```

(Without `make`: `uv run tutor`.) This opens <http://127.0.0.1:8765>. Pick a length (once reviews are due, 15 minutes is a *minimum day*: those, and in
software engineering one coding question) and press **Start today's session**. `make launcher` adds a *Personal Tutor* app to
`~/Applications` with a shortcut on the Desktop (the installer does this for you): it stays in the
Dock while the tutor runs, and quitting it (or Settings → About → Quit) stops the tutor. Use the shortcut
rather than copying the app: a copy doesn't get the launcher's fixes. The first time, allow it to use
your Documents folder when macOS asks, so it can update your Obsidian vault. On Windows the
installer adds *Personal Tutor* to the Start menu and Desktop instead ([scripts/launch.ps1](scripts/launch.ps1)):
it starts the tutor if it isn't running and opens it; Settings → About → Quit stops it.

Keyboard shortcuts and a tour of every page are in [docs/GUIDE.md](docs/GUIDE.md).

## Getting updates

Your copy doesn't update itself. New versions go straight onto this repository's `initial-build`
branch, and the [list of changes](https://github.com/Srij-Org/swe-tutor/commits/initial-build) shows
what's new. Update whenever you like: you can skip versions and go straight to the latest.

Your progress (`data/`), your API key (`.env`) and your Obsidian notes aren't part of the download,
so updating keeps them.

**If you downloaded the ZIP**, follow
[Updating to a new version](START-HERE.md#updating-to-a-new-version) in START-HERE.md: download it
again, copy it over your `swe-tutor` folder and run the installer again.

**If you used `git clone`:**

1. Quit Personal Tutor (**Settings → About → Quit**).
2. Open a terminal in your `swe-tutor` folder (on Windows, open the folder in File Explorer, type
   `powershell` in the address bar and press **Enter**) and get the latest version:

   ```bash
   git pull --ff-only origin initial-build
   ```

3. Run the installer again. It installs anything new and rebuilds the app, then opens it. On a Mac
   or Linux:

   ```bash
   bash "Install Personal Tutor.command"
   ```

   On Windows, double-click `Install Personal Tutor.cmd`. (If you set it up with your own uv and
   pnpm, run `make setup` and then `make run` instead; on Windows, the commands under `setup:` in the
   [Makefile](Makefile), then `uv run tutor`.)

Don't skip step 3: `git pull` alone leaves you with the old screens and packages. The first start
after an update can take a few minutes while it gets your data ready.

- **`git pull` says your local changes would be overwritten:** you, or the app when you approved
  curriculum research, changed a file that the update changes too. Run `git stash`, then step 2
  again, then `git stash pop` to put your changes back.
- **You use the phone version:** update and open the app on your computer first, so it updates the
  shared database, then run `vercel deploy --prod` ([docs/PHONE.md](docs/PHONE.md)).

## How it teaches

Most of these hold in every subject. The coding, project and debugging rows are software
engineering's; the last rows are what theory subjects add.

| Principle | In the app |
|---|---|
| Retrieval practice, spacing | Almost everything is a question; FSRS schedules reviews per topic and depth level, fitted to you once there's enough history |
| Knowledge frontier (Math Academy) | Prerequisite graph, adaptive diagnostic, implicit review credit |
| Interleaving | Reviews alternate across tracks |
| Small learner-paced segments, worked examples | Lessons in 2-4 parts, one skill each, with a check question after each part |
| Pretesting, productive failure (with prior knowledge) | A question before each new topic; "try first" in tracks you know well (and elsewhere from L3), worked examples first otherwise |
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
| Sustainable habits | Session lengths of 15 / 30 / 45 minutes with an honest estimate, a weekly target, and a break prompt after 40 minutes |
| Refutation of misconceptions (theory) | Each subject lists the wrong beliefs people bring; lessons open by naming one, saying why it's wrong and giving the right idea |
| Higher-order retrieval (theory) | Questions apply ideas to fresh cases from level 1, not only after facts are known |
| Judging evidence (theory) | Lessons label each finding (well established, mixed, contested, didn't replicate); deeper levels ask you to judge a study's claim and argue a case |
| Interleaving confusable ideas | Look-alike pairs (classical vs operant conditioning, TCP vs UDP) come up together to tell apart |

## Development

```bash
make dev            # API on :8765 with reload + Vite on :5173 (open that one)
make test           # pytest and the frontend's vitest (fast, offline, no API calls)
make test-ui        # the main screens in a real browser (needs Google Chrome), on made-up data
make test-live      # a few real Claude calls (costs cents)
make check          # lint + type-check + tests
make build          # rebuild the frontend the app serves (frontend/dist)
```

On Windows, which has no `make`: `powershell -ExecutionPolicy Bypass -File scripts\dev.ps1` for
`make dev`, and the commands under each target in the [Makefile](Makefile) for the rest (`uv run
pytest`, `pnpm -C frontend test`, `uv run ruff check src tests scripts`, `pnpm -C frontend build`).

Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Agents working in this repo also read
[CLAUDE.md](CLAUDE.md).
