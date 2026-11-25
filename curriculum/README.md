# Curriculum format

What the tutor teaches lives in this folder as YAML files. You can edit them by hand; the app reads
them on every start. In plain terms: a **track** is a subject, a **topic** is one thing to learn in
it, a **level** (1-5) is how deep, and a **prerequisite** is a topic that must come first.

| File | What it holds | Checked by |
|---|---|---|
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
(`kinds_for`): `python` and `dsa` run code, `tooling` runs shell tasks, `maths` checks numbers,
`agentic` runs prompts against a model, and the engineering tracks get diff reviews and estimates.
Any other track id gets written questions (multiple choice, short answers, scenarios, design). The
daily coding block always uses `python` (`session.CODING_TRACK`). `interviewing` is drill-only.

## Added topics

Topics created for the learner (by "New to me" catch-ups, curriculum research or interview
proposals) go in `data/added-topics.yaml`, the learner's data rather than the repo's, in the format
of `custom/added-topics.yaml`: a topic plus `track`, `required_by` (existing topics that now depend
on it), `added` and `because`.
