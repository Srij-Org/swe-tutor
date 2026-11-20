# Plan: Codebase interview prep

Goal: be ready for a live coding assessment on a known repo of your own (built mostly with AI help,
hosted on GitHub with PRs). That means getting grilled as its author, showing you can review and
change it under time, and knowing its history and why each choice was made.

## Where it stands today (checked 2026-11-19)

- Codebases works: 52 codebase tests pass, and `data/repos/swe-tutor` checks clean (13 topics,
  34 questions, 0 errors).
- Already in place, and reused below: the concepts → L1-L5 ramp, the Navigate / Code review /
  Defend / Critique modes, interviewer follow-ups (`engine/interview.py`), PR capstones,
  `owner: me` wording and the past-work link to an application.
- Missing: git history, actually making a change, an interview-prep view, mocks.

## Your answers, in short

| # | Choice |
|---|---|
| 1-3 | Known repo, your own but mostly AI-assisted, on GitHub with PRs |
| 4 | Every task type, and you pick which ones a prep or mock covers |
| 5-6 | An in-app patch editor; your patch runs against the repo's tests in a sandbox |
| 7-8 | Configurable timed mocks; plan out loud before you code |
| 9-11 | Every commit, grouped into eras; a History tab plus questions: why this commit, what reverting breaks, how a decision evolved |
| 12 | Explicit "explain the code you didn't type" questions |
| 13-16 | Its own Interview prep tab and session; optional link to an application; a coverage map plus a score per task type; a skeptical interviewer who pushes back |
| 17 | No deadline logic |
| 18 | Mostly written by the Claude Code skill; the app tops up through the API |
| 19-20 | About 3 change tasks per task type; the repo URL comes later |

## Phases (each one ships on its own, with tests and docs)

### 1. Git history
- `profile.yaml` gets `history: {eras: [{id, name, summary, commits: [{sha, what, why, provenance,
  files, pr?}]}]}`. The import checks that every sha is in the repo and every file exists at that commit.
- The skill reads `git log --reverse --stat` (and `gh pr view` for merged PRs) and sorts commits
  into eras. Trivial commits get a one-line `what` and nothing more.
- Topic kind `history` (one per era, plus a decision-evolution topic). New question kinds:
  `commit_why` (short), `revert_impact` (rubric, like `impact`) and `evolution` (scenario, L4-L5,
  with follow-ups).
- A History tab on the repo's page: era → commit → what, why and files, linking to GitHub.

### 2. Explaining AI-written code
- Questions tagged `probe: authorship`: "walk me through this function", "why this library over X",
  "what would you write differently now". They're written as `short`/`scenario` with a snippet, and
  the interviewer asks follow-ups from L3.

### 3. Change tasks (the biggest phase)
- New kind `change` with `task: feature | bugfix | refactor`. Its parts: a brief, the files to
  start from (refs), a rubric, `checks` (a hidden test file the skill writes, and the import checks
  it parses) and `minutes`.
- Flow: a **plan** step (an interviewer exchange: what you'll touch and why), then the **editor**
  (the real files at the pinned commit, editable, with a diff view), then **run**, then marking.
  Marking is the rubric point by point, plus whether the tests passed.
- Sandbox: the profile names `tests: {setup, command}`. A **Prepare test env** button on the
  page runs `setup` once, with network, only when you press it, into
  `data/repos/<slug>/env/`. Each run checks out the commit into a temp dir (`git archive`), applies
  your patch and the hidden checks, then runs `command` under `sandbox-exec` with no network and a
  timeout (`runner/shell_runner.py` already does this).
- Mac only: the phone never sees change tasks (`phone_eligible`), and the cloud API has no route to
  them.

### 4. Interview prep tab and session (done: `engine/codebase_prep.py`, the Interview prep tab)
- Task-type picks: add feature, fix bug, refactor, review a PR, defend, explain AI-written code,
  history, navigate. These switch on the modes they need.
- A coverage map: every module, flow, decision and era with its mastery, and a readiness score per
  task type.
- A prep session puts the weakest picked task types first, on the same ladder (concepts, then L1
  up).
- Skeptical interviewer: a new system prompt constant in `llm/prompts.py`. It's added, not edited,
  so existing cache prefixes stay as they are.
- Optional link to an application, reusing `link_past_work`.

### 5. Timed mocks (done: `engine/codebase_mock.py`, Timed mock interview on the Interview prep tab)
- You choose a length (30/45/60) and the tasks. The mock chains them: orient (timed locate/trace)
  → your chosen tasks → a defend exchange → a debrief, with one timer and the answers held back
  until the end.

### 6. In-app top-up (done: `llm/codebase_topup.py`, Write more)
- A new purpose, `codebase_topup`: a model in `settings_store`, an `EFFORT` entry, listed as
  `NON_ESSENTIAL`, and a label in Settings. It writes the same YAML shape, which goes through the
  same `repo_import` checks before anything is stored. Nothing ungrounded gets in.

## Assumptions to confirm
- The repo's tests can run offline once `setup` has installed dependencies. A repo that needs a
  database or network for its tests gets marked by the rubric alone, and the page says so.
- Python/JS repos first. Other languages work if `setup` and `command` are plain shell.
- Suggested order: 1 → 2 → 3 → 4 → 5 → 6. Phases 1-2 give you questions to use soonest; 3 is the
  riskiest.
