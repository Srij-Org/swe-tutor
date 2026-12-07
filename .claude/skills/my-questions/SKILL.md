---
name: my-questions
description: Prepare the interview questions the learner saved in Personal Tutor for Claude Code ("Save for Claude Code" under My questions) - reads data/interviews/my-questions/inbox/, writes them into data/interviews/profiles/my-questions.yaml, then checks the file. Use for "/my-questions", "prepare my saved questions" or "write up my interview questions".
---

# Prepare my saved interview questions

The learner pasted interview questions into the app and chose "Save for Claude Code". You write
each one as a drill question, free, in the profile format. Read `docs/INTERVIEWS.md` first, every
time: "My questions", "Rules for the writer" and "The format". The app imports what you write with
no model calls and rejects anything that fails its checks.

## Never

- Touch the app's database, `data/tutor.db`, `.env` or the vault. Write only
  `data/interviews/profiles/my-questions.yaml` and move files inside `data/interviews/my-questions/`.
- Change what a question asks. Tidy the wording only (spelling, grammar, a missing word); keep its
  constraints and difficulty. Vague stays vague: clarifying it is part of answering.
- Write a behavioural question (conduct, teamwork, conflict, motivation). Skip it and say so.
- Invent a curriculum topic id. Pick from `curriculum/tracks/*.yaml` (never an `iv-` one) or
  `data/added-topics.yaml`.

## Steps

1. **Read the inbox.** Every `data/interviews/my-questions/inbox/*.yaml` (not `done/`). Each entry has
   `id`, `round` (coding, design or knowledge: the learner chose it, keep it), `original` (exactly as
   pasted) and `context` (their note, may be empty).
2. **Read the existing file** `data/interviews/profiles/my-questions.yaml` if there is one, and keep
   everything in it. Start it if not:

   ```yaml
   company: My questions
   role: Questions you've added
   questions: []
   ```

   Skip an entry whose `id` is already an `interview.own_id` there.
3. **Write each question** at the end of `questions`, following the format and its rules. On every
   question: `interview.provenance: own`, `interview.own_id: "<id>"` (quoted), `interview.original`
   (the paste, verbatim, as a YAML block scalar) and `interview.context` when there is one.
   - **knowledge:** one question, kind `short` or `scenario`, whose `prompt` is the tidied question.
     `import_key: <id>`. 2-5 points with tiers, 2-3 `follow_ups` with answers and points.
   - **coding:** one `code` question. `prompt`: the tidied question, then the function to write (name,
     inputs, output). `starter_code`, hidden `tests` (`from solution import *`), 1-2
     `interview.example_tests`, a `reference_answer` that passes both, and points for approach,
     complexity, code quality and edge cases. `difficulty` as the question really is.
     `import_key: <id>`.
   - **design:** a five-stage set, `set: own-<id>`, stages 0-4 with `import_key: <id>-s0` to
     `<id>-s4`: 0 requirements (`ds-design-process`), 1 estimates (`ds-estimation`), 2 API and data model
     (`be-api-design`, or `ml-features` for ML design), 3 high-level design (`ds-scalability`, or
     `ml-serving`), 4 the deep dive on the hardest part (the topic it's most about). Each stage's
     prompt states the tidied question in a line, then asks for that stage. Only the deep dive has
     follow-ups. ML design: `interview.ml: true` on every stage.
4. **Check** and fix until clean:

   ```bash
   uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles
   ```

5. **Move** each inbox file you finished into `data/interviews/my-questions/inbox/done/`.
6. **Tell the learner** how many questions you wrote, any you skipped and why, and to press
   **Import profiles** on the Interviews page (or restart the app).
