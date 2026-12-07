---
name: grading-audit
description: Audit how fairly Personal Tutor's Claude marking scores the learner's written answers (short answers, scenarios, designs, code reviews) in this Claude Code session instead of with API credits - exports recent marked answers, re-judges every rubric point, says whether each verdict was fair, too strict or too lenient, then summarises agreement and what each candidate scoring rule would change. Use for "/grading-audit", "audit my grading", "are my short answers marked fairly" or "/grading-audit <N>".
---

# Audit the marking of written answers

Written answers are marked point by point against a rubric (`llm/grade.py`: `grade_with_claude`,
`rubric_score`): "yes" 1, "partly" 0.5, "no" 0, averaged; at least 0.8 is right. You re-judge a
sample of real answers the same way, so the learner can decide whether the rules should change.
The app's own marking is untouched: this produces a report and a summary only.

## Never

- Write the database, `data/tutor.db`, `.env` or the vault. Only run `scripts/grading_audit.py`.
- Change a row's `attempt_id`, `item_id`, `prompt`, `rubric`, `answer`, `points` or `score`.
- Judge by what you'd have liked the answer to say. Judge what it says against what the question asked.

## The rules

Read `GRADER` and `ITEM_RULES` in `src/swe_tutor/llm/prompts.py` every time: they are what the
marker was told. For each rubric point decide yes (stated, in any wording), partly (gestured at,
or half of it) or no. An answer that's right in substance but says it briefly still meets a point:
wording is not a miss. A rubric point the question never asked for (the prompt didn't ask for it,
or asked "in a sentence" and the point needs a paragraph) means the rubric doesn't fit.

## Steps

1. **Export** (no model calls). The number is how many recent answers; disputed ones always come too:

   ```bash
   uv run python scripts/grading_audit.py --export --last 40
   ```

   It prints the file: `data/backups/grading-audit-<time>.json`.
2. **Judge** every row and fill in:
   - `met`: one of "yes", "partly", "no" for each rubric point that isn't optional (a point starting
     "Optionally" or "Bonus"), in the rubric's order;
   - `rubric_fits`: false if the rubric asks for something the question didn't;
   - `verdict`: "fair" if the stored score's right/not-right is what the answer deserved, else
     "too_strict" or "too_lenient";
   - `why`: one sentence, for any verdict that isn't fair;
   - `judged`: true.
   Up to about 60 rows, judge them yourself. More: split into chunks of about 60 for subagents
   (Agent tool, general-purpose, at most 4 at a time), each given this file's "Never" and "The
   rules", then join them back in order and check every row is judged with its ids unchanged.
3. **Write** the filled-in rows back to the same file.
4. **Summarise:**

   ```bash
   uv run python scripts/grading_audit.py --summarise data/backups/grading-audit-<time>.json
   ```

5. **Report** to the learner: how many verdicts were fair, too strict and too lenient; how often
   the stored point judgements agreed with yours; how many rubrics didn't fit; the rule whose
   results agree best with your verdicts and what it would change across their history; two or
   three examples of each kind of unfair marking. Recommend a rule; the change itself is made in
   the app's code (Phase 2 of the roadmap), not by this skill.
