# Codebases: writing a repo's files

Codebases (`engine/codebase.py`, the Codebases page, key 9) let you point the tutor at a repo, read
why it's built the way it is, and learn it like anything else here: the concepts it uses through
your curriculum, then the codebase itself, deep enough to review a change to it.

Codebases are part of the **Software engineering** subject ([SUBJECTS.md](SUBJECTS.md)): the page
shows only while that subject is on.

Everything about a repo is written **outside the app**, by a Claude Code run in this project (the
skill `.claude/skills/codebase-profile`), into `data/repos/<slug>/`. The app imports those files
with no model calls (`engine/repo_import.py`), checking every reference to the code against the
repo at the pinned commit. Nothing about a repo is ever written in the app: when a topic's
questions run out, its page asks for a top-up. Only marking (and, later, interviewer follow-ups)
uses the API.

## The workflow

1. In Claude Code, in this project: `/codebase-profile <folder path or GitHub URL>` (say if it's a
   work or private repo). The run reads the repo, writes the files below and runs the check until
   it's clean:
   ```bash
   uv run python -m swe_tutor.engine.repo_import --check data/repos/<slug>
   ```
2. Press **Import** on the Codebases page (or restart the app).
3. When the code moves on: `/codebase-profile update <slug>`. When a topic's questions run out,
   its page gives the command to copy: `/codebase-profile top-up <slug> <topic@level>…`.
   **Write more** beside it (and beside a prep task type with no questions) asks Claude for a few
   questions in the app instead (purpose `codebase_topup`, API credits). It sees that topic's code
   with line numbers and the repo's own questions as examples; each question is put through the
   import's checks, and only those that pass are saved, to `bank/app-topups.yaml`, then imported.
   Change tasks, lessons and PR capstones still come from Claude Code.

The slug is the folder name: lowercase letters, digits and dashes, and stable. Re-importing
unchanged files changes nothing.

## Modes

Switches on the repo's page, any mix. They set how deep its own topics go; the deepest one wins.

| Mode | What you get | Its topics go to |
|---|---|---|
| Breakdown | The reasoning: architecture, flows, decisions, risks | (none studied) |
| Concepts | The curriculum ideas it uses join your goals | (none studied) |
| Codebase mastery | Its parts, how they connect and why | L4 |
| Navigate & change | Where to change things, what a change breaks, and making the change | L3 |
| Code review | Diffs on its real code, up to a real merged PR | L4 |
| Git history | Why each commit was made, what reverting one breaks, how its design evolved | L4 |
| Own every line | Code you built with AI help, explained as its author: line by line, why each library, what you'd change | L4 |
| Defend the design | Grilled on its decisions, with follow-ups | L5 |
| Critique & redesign | Its weaknesses, and a justified redesign | L5 |

Every question has a `mode` (mastery by default). A mastery question is served whenever the
repo's topics are studied; a Navigate, Code review, Git history, Own every line, Defend or
Critique question only while its mode is on. The page shows how many questions each mode has.

The **reading path** (`curriculum/reading-path.yaml`) is eight chapters of
[500 Lines or Less](https://github.com/aosabook/500lines), then one real repository chosen later.
The Codebases page shows the next chapter and `/codebase-profile reading <id>`. A chapter's
`repo.reading` is its id, its `scope` is the chapter folder, and its slug is `500lines-<id>`.
Its modes are breakdown, concepts, mastery, navigate, defend and critique. Leave out `history`,
`tests` and any `change` or history question: the code is 2015 Python, so a chapter is read,
traced and defended. The import refuses the rest (`reading_path.problems`).

From L4, a written question with `follow_ups` is an **interviewer exchange** (it runs through
interview drills' machinery, `engine/interview.py`): your answer, up to three follow-ups the
interviewer picks, then one mark for all of it. Defend and Critique questions are usually these.
Own every line questions become exchanges a rung earlier, from L3: "why did you write it like
that?" comes early in an interview.

## This app's own code, and folding into a track

`repo.track: codebase` folds a repo into a curriculum track that already exists: its topics,
targets and your mastery stay as they are, and the repo adds its breakdown, concepts and a bank
of questions on those topics. `track.yaml` then only adds the page's extras (`kind`, `module`) for
the track's topics. A folded track is still a curriculum track: daily sessions may start it, and
the app keeps writing its lessons and questions as before. This app's own repo is folded into
"Reading this tutor's code" (`data/repos/swe-tutor/`). A private repo can't fold in.

## Interview prep

For a live interview on a codebase (reviewing and changing it, and being grilled as its author),
its **Interview prep** tab (`engine/codebase_prep.py`):

- **What you'll be asked to do**: pick the task types: add a feature, fix a bug, refactor, review
  a PR, defend the design, explain code you built with AI help, its history, finding your way
  round. Picking one switches on the mode its questions belong to; nothing is switched off.
- **Readiness** per task type: your latest mark on each of its questions, averaged, with a question
  you haven't answered counting as 0, so 100% means every one answered right.
- **What you've covered**: every module, flow, decision and era of the breakdown, with how deep the
  topics that teach it are and how you did on the questions about it. A topic teaches its `module`
  and anything it `covers` (track.yaml); a decision also has its own questions (`decision:`), and an
  era the history questions on its commits.
- **Start prep**: the picked task types, weakest first, two questions each, each after its lesson if
  you haven't studied it. A question waits until you're one rung below it on its topic; with
  nothing ready yet, the session is the repo's usual one (the concepts in the way, then L1 up).
  The concepts in the way are the whole prerequisite path to its first topic not yet at depth
  (`codebase.on_the_way`, the same one `plan_session` teaches): the Learn tab lists it under
  **On the way** with how far each topic has to go, and each step it adds carries `towards`, shown
  in the session header ("on the way to News Analyser architecture").
- **Skeptical interviewer** (on by default): follow-ups push on your least supported claim, and a
  reason only counts in full when it's tied to the code or to a trade-off with its cost. It applies
  to the repo's interviewer exchanges and change tasks' plan follow-ups, wherever they're asked.

### Timed mocks

**Timed mock interview** (same tab, `engine/codebase_mock.py`): choose 30, 45 or 60 minutes and the
tasks. It goes as an interview would: two quick questions to orient (find where something lives,
trace a request), one question for each task you chose (at the highest level you're ready for),
then defending a design decision, then the debrief.

- One timer from the start, shown in the session's header. When it runs out you can finish the
  answer you're on; then the mock ends, and what's left counts as not reached (a mark of 0).
- Your answers are marked as you send them (so your mastery moves as usual), but you only see
  "Answer recorded" until the end: no marks, no tally, no looking back. The interviewer's
  follow-ups and Run tests on a change task still work, as they would in the room.
- The debrief: each question with its task, your mark, the feedback and your time against its
  budget (a change task's is its `minutes`), the overall mark and your total time. Tasks that
  didn't fit the length, or have no questions yet, are named.

## Your past work

On one of your own repos (`owner: me`), the Learn or Interview prep tab can link it to an interview past-work entry.
Its Defend the design and Own every line exchanges then also come up in your applications' drills, in the slot for
your own work, marked against that entry.

## Privacy

`private: true` (any work repo) keeps the code, and anything quoting it, on this Mac
(`db/private.py`): the breakdown, questions, lessons, your answers, the marker's feedback, chats
and notes go to `data/repos/<slug>/private.db`, never the shared database. The vault (in iCloud)
gets the structure and reasoning without code; the phone gets nothing from any repo. **Topic
names, summaries and key concepts in `track.yaml` are stored in the shared database**, so for a
private repo write them as plain descriptions ("Retrying failed payments"), not identifiers.

## The files

```
data/repos/<slug>/
  profile.yaml       the repo and its breakdown
  track.yaml         its own topics
  bank/*.yaml        lessons and questions (any number of files)
  clone/             a shallow clone, when you gave a URL
```

### References to the code

Everything that points at the code is a **ref**, checked at the pinned commit:

```yaml
{file: app/orders.py}                          # the file exists
{file: app/}                                   # a folder (ends in /)
{file: app/orders.py, symbol: place_order}     # the name appears in the file, as a word
{file: app/orders.py, start: 13, end: 16}      # those lines are inside the file
```

A **snippet** is a ref with lines that's quoted: its `text` is filled in from the file (or, if you
give it, must be exactly those lines). At most 80 lines. A lesson's snippet also has `explain`:
Markdown shown in an `explain` block straight under the code, going through it line by line (what
each line or small group does and why, naming every library call, constant and argument a learner
might not know), then a "What it shows:" sentence tying it to the idea. Single backticks only.
Without it the snippet still imports, with a warning; a code fence inside it is an error. Evidence for a reason may also be
`{commit: <sha>, note: …}` (must be in the repo) or `{pr: https://github.com/…/pull/12, note: …}`.

### profile.yaml

```yaml
repo:
  name: Tinyshop
  track: ""                            # optional: fold into an existing curriculum track (see above)
  location: /Users/me/code/tinyshop    # or https://github.com/owner/repo (cloned into clone/)
  commit: 3f2a9c1e…                    # the full sha the run read
  scope: ""                            # a folder, for a big repo
  owner: me                            # me | others: "why did you…" or "why did they…"
  private: false
  modes: [breakdown, concepts, mastery]   # the starting modes; the page keeps your changes
overview:
  one_line: A small order API over SQLite.
  what_it_does: Markdown, a few paragraphs.
  stack: [{name: SQLite, why: One process serves everything., evidence: [ref]}]
  glossary: [{term: SKU, meaning: A product code.}]
architecture:
  summary: Markdown.
  diagram: |                           # Mermaid, optional
    flowchart LR
      api --> orders --> db
  modules:
    - id: api
      name: HTTP API
      paths: [app/api.py]              # refs (files or folders)
      role: What it's for, in markdown.
      depends_on: [orders]             # module ids
      key_files: [{file: app/api.py, why: The only handler.}]
      deep_dive: The module's internals, in markdown.
      snippets: [{file: app/api.py, start: 4, end: 10}]
  reading_order: [{module: api, why: Start where requests come in.}, {file: app/orders.py, why: …}]
flows:
  - id: place-order
    name: Placing an order
    trigger: POST /orders
    steps: [{file: app/api.py, symbol: handle_post_order, what: Check the body}, …]   # 2+
    diagram: ""                        # Mermaid sequence, optional
decisions:
  - id: sqlite
    title: SQLite for storage
    decision: What was decided.
    why: Why.
    provenance: documented             # documented | history | inferred (see the rules)
    evidence: [ref, {commit: …}, {pr: …}]
    alternatives: [Postgres]
    tradeoffs: [No concurrent writers]
risks:
  - {title: No table creation, severity: high, why: …, what_to_check: …, where: [ref]}
review_checklist: [Does a new endpoint validate its body?]
concepts:                              # curriculum topics it relies on (they must exist)
  - {topic_id: be-api-design, why: A REST endpoint., where: [ref]}
proposals:                             # concepts the curriculum lacks (approved on its page)
  - {track_id: backend, id: be-idempotency, name: Idempotent writes, summary: …, prereq_ids: [be-api-design],
     key_terms: [idempotency key], target_level: 2, rationale: …}
tests:                                 # how its own tests run, for change tasks (optional)
  setup: uv sync                       # run once when you press Prepare test env: with network
  command: uv run --offline pytest -q  # run on every change: no network, exit 0 means passed
  timeout: 120                         # seconds a run may take (at most 600)
  keep: [.venv]                        # what setup made that a reset between runs keeps (default:
                                       # .venv and node_modules)
history:                               # every commit up to repo.commit, grouped into eras, oldest first
  summary: How it was built, in a paragraph.
  eras:
    - id: first-orders
      name: Taking the first orders
      summary: What this stretch of work was for.
      decisions: [sqlite]              # decisions it shaped (ids above)
      commits:
        - sha: 3f2a9c1                 # date, subject and files changed come from git
          what: Adds the order API.    # one line; enough for a typo or WIP commit
          why: Why it was needed, and what was wrong before.   # optional
          provenance: history          # documented | history (default) | inferred
          pr: https://github.com/owner/repo/pull/3            # optional
```

The History tab shows it era by era. Every sha must be in the repo's history up to `repo.commit`
(a later or off-branch one is an error) and listed once; the import warns with how many commits no
era covers. A shallow clone only has the commits it fetched: clone the full history for this.

### track.yaml

```yaml
id: repo-tinyshop                     # repo-<slug>
name: Tinyshop
description: Reading Tinyshop's code.
default_required_level: 1             # how deep a concept must be before a topic opens (default 1)
topics:                               # in reading order: prerequisites first
  - id: rp-tinyshop-architecture      # rp-<slug>-<name>
    name: Tinyshop architecture       # unique across the whole curriculum: say the repo's name
    kind: architecture                # architecture | module | flow | decision | concept | history
    module: api                       # optional: its module in the breakdown
    covers: [place, sqlite]           # optional: the flows, decisions, eras (or more modules) it teaches
    summary: One sentence.
    prereqs: [be-api-design@1, rp-tinyshop-…@2]   # curriculum topics and its own
    concepts: [layers, request path]  # its key concepts: each question tests one
    max_level: 3                      # optional: no deeper than this whatever the modes (default 5)
```

### bank/*.yaml

```yaml
lessons:
  - topic_id: rp-tinyshop-architecture
    level: 1
    title: Tinyshop's layers
    hook: One or two sentences.
    parts:                            # 1-4, one small skill each
      - skill: Find the handler
        explanation_md: About 150 words at most.
        snippets:                     # shown after the explanation, each followed by its explain
          - file: app/api.py
            start: 4
            end: 5
            explain: |
              `def handle_post_order(request)` is the function the web framework calls for
              POST /orders; `request` is the incoming HTTP request. …

              What it shows: a request enters the app here, in the API layer.
        worked_example:
          problem: Where does POST /orders start?
          steps: [{subgoal: Find the route, step: Open app/api.py, why_prompt: Why there?, why_answer: …}]
          final_answer: handle_post_order
        questions:                    # 1-2 quick checks: mcq | two_tier | short | locate | trace
          - {kind: locate, prompt: Which function handles POST /orders?, answers: [app/api.py:handle_post_order],
             explanation: …, key_concept: request path}
    key_takeaways: [api, then orders, then db]
    common_mistakes: []
questions:
  - import_key: tinyshop-t1          # unique in the repo's bank; never reuse one for another question
    topic_id: rp-tinyshop-architecture
    level: 1                          # 1-5
    kind: mcq                         # mcq | two_tier | short | scenario | design | review_diff | locate | trace
                                      # | impact | planted_bug | commit_why | revert_impact | evolution
                                      # | change
    mode: mastery                     # mastery | navigate | review | history | defend | critique (default:
                                      # mastery; impact navigate, planted_bug and review_diff review, the
                                      # history kinds history)
    difficulty: 2                     # 1-3
    prompt: Which module talks to the database?
    snippets: []                      # quoted under the prompt
    choices: [Storage, HTTP API, Orders]     # mcq/two_tier; reasons + reason_index for two_tier
    answer_index: 0
    rubric: []                        # written kinds: points, each optionally {point, topic_id: be-x@2}
    answers: []                       # locate: [file] or [file:symbol]
    steps: []                         # trace: [{file, symbol, what}] in the order the code runs
    target: {}                        # impact: {file, symbol}, the thing that changes; the import lists
                                      # every file that names it and puts them in the model answer
    bug: {}                           # planted_bug: {file, start, end, line, replace}: those real lines with
                                      # `line` replaced by `replace`; you pick the line, then say what breaks
    diff: {}                          # review_diff: {file, start, end, after}: a change to the real lines
    pr: {}                            # review_diff, the capstone: {url, title, base, head, files, raised}: a
                                      # real merged PR's diff between two commits in the repo (narrow it
                                      # with files, 400 lines at most) and what its reviewers raised
    commit: ""                        # commit_why, revert_impact: the commit (its diff is shown; narrow it
                                      # with files, 400 lines at most)
    commits: []                       # evolution: 2+ commits, shown as a timeline, oldest first
    task: bugfix                      # change: feature | bugfix | refactor
    files: [app/orders.py]            # change: the 1-6 real files the editor opens on (2,000 lines in all)
    checks: {}                        # change: {file, text}: a hidden test file added beside the repo's
                                      # tests when yours run (never shown); Python is parse-checked
    follow_ups: []                    # from L4, written kinds: [{question, answer, points}], asked by the
                                      # interviewer one at a time
    minutes: 6                        # an exchange's soft time budget
    reference_answer: …
    explanation: …
    key_concept: layers               # one of its topic's concepts, copied exactly
    concept_topics: [be-persistence@1]   # curriculum topics a right answer is also evidence for
    decision: sqlite                  # optional: the decision it asks about
```

## Rules for the writer

- **Ground everything.** Every file, folder, symbol and line range must be in the repo at
  `repo.commit`. Quote code only through snippets, never pasted into prose (the import can't check
  pasted code, and a private repo's prose reaches the vault).
- **Explain every lesson snippet.** Each one in a lesson gets `explain` (see References to the code), so no
  code is shown without saying what it does. Question snippets get none.
- **Provenance is honest.** `documented`: written in the repo (a doc, ADR, README or comment),
  with that place as evidence. `history`: from a commit message or PR discussion, with the commit
  or PR as evidence. Otherwise `inferred`. A question about an inferred decision can't be multiple
  choice (there's no one right reason): ask it as `short` or `scenario`, its rubric a plausible
  reason that fits the code and what in the code points to it. The import adds the "most likely
  reason" framing.
- **Concepts first.** Name the curriculum topics the repo really relies on, by id
  (`curriculum/tracks/*.yaml`, `data/added-topics.yaml`). One it lacks goes under `proposals`,
  never as a made-up id. Repo topics require concepts at the level they need (usually 1, sometimes
  2) and each other.
- **Topics are what's worth knowing**, 6-20 for a whole repo: the architecture, each significant
  module, the key flows, and decisions that shape everything. Give small ones a `max_level`.
- **Questions climb the ladder.** L1: what's where (mcq, locate). L2: how it works (two_tier,
  trace, short). L3: tracing and changing it (trace, locate for a change, impact, planted_bug,
  scenario). L4: trade-offs and failure (scenario, review_diff, impact, two_tier). L5: design
  (design, scenario). About three questions per topic and level up to its depth, so re-tests have
  stock, plus a lesson per level (a folded track may skip lessons: the app writes them).
- **Every mode gets its own questions.** Navigate: `impact`, `locate` for a change, `trace`.
  Code review: `planted_bug`, `review_diff` from `diff`, and a PR capstone or two when the repo has
  merged PRs with review comments (`gh pr view <n> --comments`, `gh api
  repos/<owner>/<repo>/pulls/<n>/comments`): its `raised` are what the reviewers found, never
  invented. Defend and Critique: L4-L5 `scenario`/`design` with 1-3 `follow_ups`.
- **Own every line** (`mode: authorship`) is for a repo built with AI help, asked of its author:
  the questions an interviewer uses to find out whether you understand code you didn't type. Each
  is `short`, `scenario` or `design` and quotes the code it asks about (`snippets`) or names its
  `decision`. Three sorts, across the repo's key code: **walk me through it** (L2-L3, a snippet;
  the rubric is what each part does and why, including the non-obvious line), **why this library
  or pattern** (L3-L4, a decision or the import that brings it in; the rubric names the
  alternative and the trade-off), and **what would you write differently now** (L4, with
  follow-ups that push on the answer). From L3, give them 1-2 `follow_ups` ("what happens if that
  call fails?", "why not X?").
- **Change tasks** (`kind: change`, Navigate & change) are the live-coding part of an interview:
  about three each of `feature`, `bugfix` and `refactor` across the repo, at L3-L4. The prompt is
  the brief an interviewer would give ("users see X; make it Y"), never the solution. `files` are
  where a good answer starts; the learner can add files too. `checks` are a test the task's right
  answer passes and the code as it is fails (a refactor's may be none: the repo's own tests must
  still pass). You can't run them, so write them to the repo's test style and keep them small and
  exact. The rubric marks the plan (which files, why, how they'd know it works) and the change
  (correct, minimal, consistent with the code around it, tested). 1-2 `follow_ups` are asked of
  the plan before the editor opens ("how will you know it works?", "what else calls this?").
- **History questions** ask what an interviewer would of its author. `commit_why` (L1-L3): why this
  commit was made and what was wrong before it; its rubric goes beyond the commit message, which is
  shown. `revert_impact` (L3-L4): what reverting it today would break (the import lists the files it
  changed that are still there). `evolution` (L4-L5, usually with follow-ups): how something got to
  where it is over several commits, and whether you'd do it in that order again. Give them topics of
  `kind: history` (one per era that matters) or put them on the topic the change belongs to.
- **A review diff is built from the code**, never typed into the prompt: `diff` for a planted
  change, `pr` for a real one. A planted bug changes one line so it still reads plausibly.
- **Rubric points are marked one by one.** Point a rubric point at the curriculum topic it shows
  (`topic_id: be-x@2`) when it does: the answer counts there too, at full weight.
- **Multiple choice gives nothing away**: options of similar length, the right one never the
  longest by far, no "both of the above", and the explanation never names options by position.
- **Update** (`/codebase-profile update <slug>`): set the new `commit`, rewrite what changed, and
  give a question a new prompt when its quoted code changed. A question whose quoted code changed
  while it didn't is retired as stale.
- **Top up** (`/codebase-profile top-up <slug>`): add questions (new `import_key`s) and missing
  lessons for the topic levels the page lists; leave the rest alone.

## How marking works

- `locate` and `trace`: mechanical (the right file alone is partly right; a trace only in the
  code's order).
- `planted_bug`: the line is mechanical and half the marks; what it breaks is marked against the
  rubric. The wrong line scores nothing.
- `impact`, `review_diff`, `short`, `scenario`, `design`, and the history kinds (marked as short or
  scenario): point by point against the rubric (the
  PR capstone's rubric includes what its reviewers raised).
- Exchanges: the whole exchange once, as in interview drills.
- `change`: when the repo's test env is prepared, its tests and the task's hidden checks run on
  your change in a sandbox (a checkout at the commit under `env/`, no network, writes only inside
  it). Then your plan, your answers to the follow-ups and your change (as a diff) are marked point
  by point against the rubric. Failing tests cap the mark at half, below right. Not prepared: the
  rubric alone, and the feedback says the tests didn't run.
