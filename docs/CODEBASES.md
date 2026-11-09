# Codebases: writing a repo's files

Codebases (`engine/codebase.py`, the Codebases page, key 9) let you point the tutor at a repo, read
why it's built the way it is, and learn it like anything else here: the concepts it uses through
your curriculum, then the codebase itself, deep enough to review a change to it.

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

The slug is the folder name: lowercase letters, digits and dashes, and stable. Re-importing
unchanged files changes nothing.

## Modes

Switches on the repo's page, any mix. They set how deep its own topics go; the deepest one wins.

| Mode | What you get | Its topics go to |
|---|---|---|
| Breakdown | The reasoning: architecture, flows, decisions, risks | (none studied) |
| Concepts | The curriculum ideas it uses join your goals | (none studied) |
| Codebase mastery | Its parts, how they connect and why | L4 |
| Navigate & change | Where to change things, what a change breaks | L3 |
| Code review | Diffs on its real code, up to a real merged PR | L4 |
| Defend the design | Grilled on its decisions, with follow-ups | L5 |
| Critique & redesign | Its weaknesses, and a justified redesign | L5 |

Breakdown, Concepts and Codebase mastery have questions now; the other four can be switched on
but their question kinds come later.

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
give it, must be exactly those lines). At most 80 lines. Evidence for a reason may also be
`{commit: <sha>, note: …}` (must be in the repo) or `{pr: https://github.com/…/pull/12, note: …}`.

### profile.yaml

```yaml
repo:
  name: Tinyshop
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
```

### track.yaml

```yaml
id: repo-tinyshop                     # repo-<slug>
name: Tinyshop
description: Reading Tinyshop's code.
default_required_level: 1             # how deep a concept must be before a topic opens (default 1)
topics:                               # in reading order: prerequisites first
  - id: rp-tinyshop-architecture      # rp-<slug>-<name>
    name: Tinyshop architecture       # unique across the whole curriculum: say the repo's name
    kind: architecture                # architecture | module | flow | decision | concept
    module: api                       # optional: its module in the breakdown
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
        snippets: [{file: app/api.py, start: 4, end: 5}]     # shown after the explanation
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
    difficulty: 2                     # 1-3
    prompt: Which module talks to the database?
    snippets: []                      # quoted under the prompt
    choices: [Storage, HTTP API, Orders]     # mcq/two_tier; reasons + reason_index for two_tier
    answer_index: 0
    rubric: []                        # written kinds: points, each optionally {point, topic_id: be-x@2}
    answers: []                       # locate: [file] or [file:symbol]
    steps: []                         # trace: [{file, symbol, what}] in the order the code runs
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
  trace, short). L3: tracing and changing it (trace, locate for a change, scenario). L4: trade-offs
  and failure (scenario, review_diff, two_tier). L5: design (design, scenario). About three
  questions per topic and level up to its depth, so re-tests have stock, plus a lesson per level.
- **Rubric points are marked one by one.** Point a rubric point at the curriculum topic it shows
  (`topic_id: be-x@2`) when it does: the answer counts there too, at full weight.
- **Multiple choice gives nothing away**: options of similar length, the right one never the
  longest by far, no "both of the above", and the explanation never names options by position.
- **Update** (`/codebase-profile update <slug>`): set the new `commit`, rewrite what changed, and
  give a question a new prompt when its quoted code changed. A question whose quoted code changed
  while it didn't is retired as stale.
- **Top up** (`/codebase-profile top-up <slug>`): add questions (new `import_key`s) and missing
  lessons for the topic levels the page lists; leave the rest alone.

## Still to come

Phase 1 (this) is Breakdown, Concepts and Codebase mastery. Next:

2. **Navigate & change and Code review**: `impact` ("what breaks if…", marked against the callers
   the import finds) and `planted_bug` (a real function with one change; find the line and say why)
   kinds; `review_diff` on the repo's real code; the capstone, a real merged PR's diff (pulled by the
   skill with `gh`), marked against a rubric plus what its reviewers actually raised.
3. **Defend the design and Critique & redesign**: L5 targets; interviewer exchanges from L4 (your
   answer, up to three follow-ups, one mark: `llm/interview.pick_followup`, `grade_interview`);
   design and critique questions; linking one of your own repos to an interview past-work entry
   (`Repo.application_id`) so its Defend questions come up in application drills.
4. **This app's own code**: fold the `17-codebase` track into a codebase entry, keeping its mastery.
