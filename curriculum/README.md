# Curriculum format

Each file in `tracks/` is one track. The loader (`src/swe_tutor/curriculum/loader.py`) validates
that every prerequisite exists and that the graph has no cycles.

```yaml
id: databases                 # unique track id
name: Databases & data modelling
description: One paragraph.
order: 7                      # position in the default path
weight: 1.1                   # priority when ranking frontier topics (higher = sooner)
diagnostic_level: 2           # depth the diagnostic probes at (3 for hands-on tracks)
default_target_level: 3       # depth at which a topic counts as done
default_required_level: 2     # depth a prerequisite must reach before dependents unlock
topics:
  - id: db-indexes
    name: Indexes
    summary: One sentence.
    target_level: 4           # optional override
    prereqs: [db-sql-joins, dsa-trees@2]   # "id" or "id@level"
    concepts: [B-tree, composite index, covering index, selectivity]
    levels:                   # optional; missing levels use the generic ladder below
      4: What changes from 2M to 2T rows ...
```

Generic depth ladder (used when a level isn't written out):

1. **Recall**: define the key terms and facts.
2. **Explain**: explain how it works and why, in your own words.
3. **Apply**: use it to solve a concrete problem or write/trace code.
4. **Analyse**: compare tradeoffs; explain behaviour at scale and under failure.
5. **Design**: design a solution with it under real constraints and justify the choices.
