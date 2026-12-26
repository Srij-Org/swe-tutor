# Curriculum format

What the tutor teaches lives in this folder as YAML files. You can edit them by hand; the app reads
them on every start. In plain terms: a **subject** is what you're learning (mathematics,
psychology), a **track** is one area of it, a **topic** is one thing to learn in a track, a
**level** (1-5) is how deep, and a **prerequisite** is a topic that must come first.

| File | What it holds | Checked by |
|---|---|---|
| `subject.yaml` | This folder's own subject, software engineering (see [Subjects](#subjects)) | `tests/test_subjects.py` |
| `subjects/<id>/` | Other built-in subjects, each a folder like this one: `subject.yaml`, `tracks/`, `concepts.yaml`, `contrasts.yaml` | `tests/test_subjects.py` |
| `tracks/*.yaml` | One track each: its topics, levels and prerequisites | `tests/test_curriculum.py` |
| `concepts.yaml` | Core concepts: ideas that cut across topics (every topic needs one) | `tests/test_curriculum.py` |
| `contrasts.yaml` | Easily confused ideas practised side by side: each pair's anchor topic (one pair per anchor), the topics whose reviews it stands in for, and the 2-3 labels to tell apart | `tests/test_curriculum.py` |
| `projects.yaml` | The project path: five builds with milestones, opened by topic levels | `tests/test_practice_kinds.py` |
| `leetcode/neetcode150.yaml` | LeetCode problems by pattern, mapped to DSA topics | |
| `custom/added-topics.yaml` | Topics added by approved curriculum research (`llm/curriculum_research.py`). Catch-ups and interview proposals, the learner's own, live in `data/added-topics.yaml` | |
| `interview/` | Interview technique lessons, guides and practice | `uv run python -m swe_tutor.engine.method_import --check curriculum/interview` |
| `reading-path.yaml` | Eight chapters of 500 Lines or Less to read before one real repository, mapped to topics | `tests/test_reading_path.py` |

The loader (`src/swe_tutor/curriculum/loader.py`) checks that ids are unique, every prerequisite
exists and the graph has no cycles.

## Subjects

A subject is a folder with a `subject.yaml` and a `tracks/` folder (and its own `concepts.yaml` and
`contrasts.yaml` if it has them). This folder is the software-engineering subject (`id: swe`);
other built-in subjects live in `subjects/<id>/`, and subjects the learner adds live in their data
folder, `data/subjects/<id>/`. A learner's subject that doesn't load is left out with a warning.

```yaml
id: psychology            # unique; track and topic ids must be unique across all subjects too
name: Psychology
description: How minds work, and how we know.
style: theory             # theory (cases and evidence), problems (maths, physics) or hands-on (code that runs)
field: psychology         # as in "a personal psychology tutor" in every prompt (default: the name)
goal: I want to understand psychology well.   # used when the learner hasn't described themselves
starts: [psy-methods]     # tracks offered as a first step, and taught first to a beginner
features: []              # pages only this subject uses: interviews, codebases, projects, leetcode, labs
order: 1
```

Optional: `resources` (where good sources are found, for the resource finder), `accent` (its colour,
one of `subjects.ACCENTS`; without one it gets the next free colour), `explain` (how to explain ideas to its learner), `ladder` (five lines describing L1-L5
for the writers and graders) and `levels` (what each level means for a topic, with `{name}`).
A theory subject's defaults are Recall, Explain, Apply to a case, Analyse the evidence and Evaluate;
a problems subject's are Recall, Explain, Solve, Analyse and Prove. Neither's topics have code
(`language: none`) unless a track or topic names a language.

No subject is on in a new install: `active_subjects` starts empty and the Welcome page fills it.

Which subjects the learner studies is the `active_subjects` setting: the other subjects' tracks are
left out of sessions (`engine/graph.py` `idle`), and software engineering's coding, build and
LeetCode steps come only with it. With two or more on, `subject_weights` (0.5, 1 or 2 per subject,
shown as A little / Balanced / Mostly) scales how often each one's new topics are picked
(`Graph.weight_of` in the frontier); due reviews come regardless.

### Theory subjects

A theory subject's questions use cases and evidence rather than code: L1-L2 mix `mcq`, `short` and
`two_tier` (about a third of them apply an idea to a short new case), L3 is `scenario`, L4 adds
`critique` (judge a described study's headline claim) and L5 `argue` (a short argument for a
position, answering the strongest objection). A track with calculations says `practice: numbers`
(psychology's statistics) and also gets `numeric` questions. Lessons open by refuting the topic's
misconceptions, ask for a prediction before a classic study's result, and list their `findings`
with how well each holds up (well established, mixed, contested, didn't replicate). Why: see
docs/research/theory-learning.md.

### Problems subjects

A problems subject (`style: problems`, such as `subjects/mathematics/`) is learned on paper, with no
code: `mcq`, `numeric`, `two_tier` and `short` at L1-L2, `numeric` and `scenario` (a problem with the
method shown) at L3, `critique` (find where an argument first goes wrong) at L4 and `argue` (a full
proof) at L5. A track says `practice: numbers` when it mostly calculates or `practice: proofs` when
it's mostly argument, which puts written reasoning before numbers. `numeric` answers are one number or
expression (`runner/numeric.py`), never a set, vector, matrix or equation. All its tracks count as
maths (`subjects.is_maths`): notation, the maths keyboard and the phone's rules.

### Misconceptions

A subject may ship a `misconceptions.yaml`: the wrong beliefs most people bring to its topics.

```yaml
misconceptions:
  - id: psym-negative-reinforcement   # unique
    topics: [psy-operant]             # one or more of the subject's topics
    belief: Negative reinforcement is another name for punishment.   # as its holders would say it
    why: Reinforcement always makes a behaviour more likely; ...      # the evidence against it
    correct: Punishment makes behaviour less likely; ...              # what's true instead
```

`tests/test_theory_learning.py` checks the psychology pack's files (`misbeliefs.problems`).

### Adding a subject

Check any subject folder (ids, names and concept names unique beside every other subject,
prerequisites, cycles, concept coverage, pairs, misconceptions, starts) with:

```bash
uv run python -m swe_tutor.curriculum.check data/subjects/<id>
```

Two ways to write one. In the app, Claude drafts it from what you want to learn
(`llm/subject_builder.py`, `api/subjects.py`): the draft sits in `data/subject-drafts/<slug>/`
until you add it, which moves it to `data/subjects/<slug>/` and switches it on. In Claude Code, the
`subject-profile` skill writes it straight to `data/subjects/<id>/` and runs the check.

## A track

```yaml
id: databases                 # unique track id
name: Databases & data modelling
description: One paragraph.
order: 7                      # position in the default path
weight: 1.1                   # priority when ranking frontier topics (higher = sooner)
diagnostic_level: 2           # depth the diagnostic probes at (3 for hands-on tracks)
default_target_level: 3       # depth at which a topic counts as done
default_required_level: 2     # depth a prerequisite must reach before dependents unlock
default_levels:               # optional; this track's own wording of the depth ladder
  3: Use {name} on a real schema ...   # {name} becomes the topic's name
topics:
  - id: db-indexes
    name: Indexes
    summary: One sentence.
    target_level: 4           # optional override
    prereqs: [db-sql-joins, dsa-trees@2]   # "id" or "id@level"
    concepts: [B-tree, composite index, covering index, selectivity]
    levels:                   # optional; missing levels use the track's or the generic ladder
      4: What changes from 2M to 2T rows ...
    files: [src/swe_tutor/db/models.py]    # optional: real files lessons draw on (codebase track)
    lab: sql                  # optional: sql, git, debug, security or torch (loader.LABS): a hands-on lab practises it, for real
```

Generic depth ladder (used when a level isn't written out):

1. **Recall**: define the key terms and facts.
2. **Explain**: explain how it works and why, in your own words.
3. **Apply**: use it to solve a concrete problem or write/trace code.
4. **Analyse**: compare tradeoffs; explain behaviour at scale and under failure.
5. **Design**: design a solution with it under real constraints and justify the choices.

## What isn't plain data

Some tracks get special question kinds by their id, in `src/swe_tutor/llm/generate.py`
(`kinds_for`): `python`, `dsa` and `javascript` run code (JavaScript with Node), `tooling` runs shell tasks, `maths` checks numbers,
`agentic` runs prompts against a model, and the engineering tracks get diff reviews and estimates.
Any other track id gets written questions (multiple choice, short answers, scenarios, design). The
daily coding block always uses `python` (`session.CODING_TRACK`). `interviewing` is drill-only.

## Adding a programming language

A topic whose questions are written in a language you can't yet read is hard at every level, even
L2. So every language gets its own foundation track, and topics in that language build on it. The
frontend track builds on `javascript`, as the Python-based tracks build on `python`. To add one (say Go):

1. **A foundation track**, e.g. `tracks/15b-go.yaml`, with `language: go` and `teaches_language: true`.
   Use the same steps as `15a-javascript.yaml`: running code, values and types, control flow,
   functions, collections, scope and objects, modules and packages, then concurrency. Keep each topic
   small. Each requires the matching Python topic at L2 (`py-functions@2` for functions), so the
   writer can teach the new language from the one you already know. It is told to, once you know
   half of Python's topics to L2 (`engine/languages.py`).
2. **`language: go` on every track whose code is in it.** A topic with no code (HTML and CSS in
   frontend) says `language: none`. Every other topic of that track must build, directly or through
   others, on a topic of the foundation track. `tests/test_curriculum.py` checks this
   (`loader.language_gaps`).
3. **Concepts** for each new topic in `concepts.yaml`, and if you like, a contrast pair of easily
   mixed-up ideas in `contrasts.yaml`.
4. **To run its code** (trace-the-output, Parsons, write/modify/fix questions):
   - a runner in `src/swe_tutor/runner/` like `node_runner.py` (permission-limited, sandboxed,
     tests reported as JUnit)
   - its branch in `code_runner.run_code`/`run_tests`
   - the track id in `generate.CODE_TRACKS` and `OTHER_LANGUAGE_TRACKS`
   - its `WRITE_AS` line in `engine/languages.py`
   - its Monaco language in `frontend/src/components/CodeEditor.tsx`

   Without a runner, the track still gets written questions.

## Added topics

Topics created for the learner (by "New to me" catch-ups, curriculum research or interview
proposals) go in `data/added-topics.yaml`, the learner's data rather than the repo's, in the format
of `custom/added-topics.yaml`: a topic plus `track`, `required_by` (existing topics that now depend
on it), `added` and `because`.
