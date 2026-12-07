---
name: codebase-profile
description: Read a repo and write its files for Personal Tutor's Codebases (breakdown, track, lessons and questions in data/repos/<slug>/), then check them. Use when asked to add, profile, analyse, update or top up a codebase for the tutor, or for "/codebase-profile <path or URL>", "/codebase-profile update <slug>", "/codebase-profile top-up <slug>".
---

# Profile a codebase for the tutor

You write a repo's files for the tutor's Codebases page. The format and the rules are in
`docs/CODEBASES.md`: read it first, every time, and follow it exactly. The app imports what you
write with no model calls, and rejects anything that doesn't match the code.

Arguments: a folder path or GitHub URL (add), `update <slug>`, or `top-up <slug> <topic@level>…`.

## Never

- Touch the app's database, `data/tutor.db`, `.env` or the vault. Write only inside
  `data/repos/<slug>/`.
- Run the repo's own code, tests or install scripts. Read it.
- Paste code into prose. Quote it with snippets (they're checked; prose isn't).
- Invent a curriculum topic id. Missing concepts go under `proposals`.

## Add

1. **Find the repo.** For a URL: `git clone <url> data/repos/<slug>/clone` (the full history: the
   History tab covers every commit; over about 5,000 commits, `--depth 2000` and say so). For a
   path: read it where it is. Pin the commit: `git -C <path> rev-parse HEAD`.
   Pick a stable slug from the repo's name. Ask whether it's private if the user didn't say and it
   looks like work code (a company's name, no public remote). For one of the user's own repos
   (`owner: me`), ask whether they built it with AI help: if so, add `authorship` to `repo.modes`
   and write Own every line questions. To fold it into a curriculum track
   that already exists (this app's own repo: `codebase`), set `repo.track` and skip writing topics.
2. **Size it.** `git ls-files | wc -l` and the line count. Over about 100k lines: ask which folder
   or package to study and set `repo.scope`.
3. **Read for the why**, not only the what: README, docs/, ADRs, CONTRIBUTING, comments that
   explain choices, `git log --format='%h %s%n%b' -n 200`, and, when there's a GitHub remote and
   `gh` works, the significant merged PRs (`gh pr list --state merged -L 30`, then
   `gh pr view <n> --comments`). Note where each reason came from as you go: that's its provenance.
4. **Read the code** in the order a newcomer should: entry points, then the main flows end to end,
   then each module. Note the files, symbols and line ranges you'll cite.
5. **Map the concepts.** List the curriculum's topics (`curriculum/tracks/*.yaml`,
   `data/added-topics.yaml` if present) and pick the ones the repo really relies on.
6. **Write the history.** `git log --reverse --no-merges --format='%h %ad %s' --date=short --stat`
   up to the pinned commit. Group every commit into eras (a feature, a rewrite, a move of storage:
   usually 3-10), oldest first. Each commit gets a one-line `what`; a commit that matters gets a
   `why` too, from its message, its PR or the code (provenance as for decisions), and its `pr` when
   it had one. Link each era to the decisions it shaped. The check warns with how many commits no
   era covers: get it to zero. Then **how its tests run** (`tests`): read the README, Makefile,
   CI config, `pyproject.toml` or `package.json` for the install and test commands. `setup`
   installs what the tests need (it gets network, once); `command` must then work offline
   (`uv run --offline pytest -q`, `.venv/bin/pytest -q`, `npm test --offline`). Don't run them
   yourself. Leave `tests` out when the tests need a database, a service or secrets, and say so.
7. **Write `profile.yaml`** (the breakdown, with the history and `tests`) first, then run the check: it
   reports any reference that doesn't match the code. Fix and re-run until clean.
8. **Write `track.yaml`**: 6-20 topics in reading order, named with the repo's name, each requiring
   its concepts. Add `kind: history` topics for the eras an interviewer would ask about. Give each
   topic `covers: [ids]` for the flows, decisions and eras (by their ids in profile.yaml) it teaches,
   so Interview prep's coverage map shows every part of the breakdown; `module` already covers its
   module. Aim for every flow, decision and era covered by some topic. For a private
   repo, plain descriptions only in names, summaries and concepts.
9. **Write the bank** (`bank/<topic-or-area>.yaml`): for each topic and level up to its depth (L4
   for Codebase mastery unless `max_level` is lower), one lesson and about three questions, kinds
   climbing the ladder in docs/CODEBASES.md. Give every mode its own questions (Navigate: impact;
   Code review: planted bugs, diffs and, when the repo has reviewed merged PRs, a capstone whose
   `raised` are the reviewers' real findings; Defend and Critique: L4-L5 questions with
   follow-ups; Git history: `commit_why`, `revert_impact` and `evolution` on the commits that
   shaped the design, asked of you as its author when `owner: me`; Own every line, when the user
   built it with AI help: walk-throughs of its key code, why each library or pattern, and what
   they'd write differently now, with follow-ups from L3; Navigate & change also gets about three
   `change` tasks each of feature, bugfix and refactor at L3-L4, each with its files, a hidden
   `checks` test written in the repo's own test style that the right change passes and the code as
   it is fails, a rubric for the plan and the change, and 1-2 plan follow-ups). A capstone's commits must be
   in the repo: `git fetch origin <sha>` in a shallow clone. **Every lesson snippet gets `explain`**
   (the lesson shows it in an `explain` block straight under the code): Markdown that goes through
   the quoted lines in order, one line or small group at a time, saying what each does and why, and
   naming every library call, constant and argument a learner might not know; then a last
   paragraph starting "What it shows:" that links the code to the part's skill. Single backticks
   only, never a code fence. Question snippets get none (it would give the answer away). Check
   after each file.
10. **Check until clean**:
   ```bash
   uv run python -m swe_tutor.engine.repo_import --check data/repos/<slug>
   ```
   Errors leave things out; fix them all. Warnings are worth reading; fix every "no 'explain'"
   one (older banks import without it, but a bank you write never lacks it).
11. Tell the user what you wrote (topics, questions, lessons, proposals), anything you couldn't
    ground, and to press **Import** on the Codebases page.

## Reading path

When the argument is `reading <id>` (an id from `curriculum/reading-path.yaml`), profile that one
chapter of https://github.com/aosabook/500lines. Same files as Add, with these limits, which the
import enforces:

- Slug `500lines-<id>`, `repo.reading: <id>`, `repo.scope` the chapter's `folder`, `repo.owner: others`,
  `repo.location` the book URL. A shallow clone is enough. Read only that folder.
- `repo.modes`: breakdown, concepts, mastery, navigate, defend, critique.
- Navigate questions are locate, trace and impact. Write no `change` questions and no `tests:` block:
  the code is 2015 Python and has no test env on 3.13.
- Write no `history:` and no history questions (`commit_why`, `revert_impact`, `evolution`).
- Map the chapter's `topics` as the concepts its own topics require.

## Update

Read `data/repos/<slug>/profile.yaml` for the old commit. Pull or re-read the repo, pin the new
commit, and read `git diff <old>..<new> --stat` and the changed files. Rewrite the breakdown
sections, topics, lessons and questions the change affects (a question whose quoted code changed
gets a new prompt and the new lines; a lesson snippet whose lines changed gets a new `explain`). Add the new commits to the history (a new era if they're a
new stretch of work). A profile with no history yet: write it, as in Add. Set `repo.commit`, check
until clean, tell the user to Import.

## Top up

The command names the topic levels that ran out (`rp-<slug>-…@2`, copied from the codebase's page;
with none named, ask the user to copy it from there). For each: a lesson if it has none, and about
three new questions (new `import_key`s) on key concepts its existing questions cover least. Change
nothing else. Check until clean.

`bank/app-topups.yaml` holds questions written in the app ("Write more"), already checked. Keep it,
never reuse its `app-…` keys, and on an update treat its questions like your own: rewrite or drop
one whose quoted code changed.
