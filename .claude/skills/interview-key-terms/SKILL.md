---
name: interview-key-terms
description: Write the key terms for an interview profile in Personal Tutor from its job posting - the domain words its design questions lean on, each with a card and two check questions, plus what each design stage needs - into data/interviews/profiles/<slug>.yaml, then check it. Use for "/interview-key-terms <slug>", "/interview-key-terms all", "key terms for <company>", or after writing a new profile.
---

# Key terms for an interview profile

A drill checks a design question's key terms before asking it (`engine/key_terms.py`), so the
learner knows what a 3PL or a token bucket is before piecing a design together. You work out
those terms from the job posting and the profile's design questions, free, in this session. Read
`docs/INTERVIEWS.md` first, every time: "Key terms", "Rules for the writer" and "The format".

Arguments: a profile's slug (its file name in `data/interviews/profiles/` without `.yaml`), and
optionally a posting (a file path or URL) when the profile's `job_description` is thin. `all`
means every profile whose design questions need nothing yet. No argument: list the profiles and ask.

## Never

- Touch the app's database, `data/tutor.db`, `.env` or the vault. Write only the profile file
  (and its backup).
- Change a question's prompt, points or anything else in the profile except `key_terms`, the new
  check questions and `interview.needs` on design questions.
- Define a term the catalogue already has under another name: point at it (`note` or `same_as`).
- Edit `curriculum/`: shipped terms are the repo's. Suggest them to the learner instead (step 7).
- Write a term for tool trivia, syntax or anything on the profile's exclusion list.

## Steps

1. **Back up** the profile: copy it to `data/interviews/backups/<slug>-<YYYY-MM-DD>.yaml`.
2. **See the catalogue and the gaps:**

   ```bash
   uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles --terms <slug>
   ```

   It lists every term (id, name, owner, aliases) and what each design question needs. For a
   catalogue term you might use, read its card: `curriculum/interview/key-terms.yaml` for shipped
   ones, the owner's profile file for the others.
3. **Find the words.** Read the posting (`job_description`, or the one given) and every design
   question in the profile, stage by stage. List what a learner new to this business would trip on:
   - **the domain**: what the company sells and to whom, the systems it plugs into (an ERP, a
     storefront, a claims system), its trade's words (DSO, FNOL, 3PL) and its numbers (volumes,
     order values, latency budgets);
   - **the design's building blocks**: what each stage's model answer relies on (webhooks, a review
     queue, idempotency, evals);
   - **the estimates**: the arithmetic the estimates stage needs.

   Keep the ones a design stage leans on: usually 6-12 terms a profile, two or three per stage.
4. **Sort each word** against the catalogue:
   - it's there: `{id: <catalogue id>, note: ...}`, one or two sentences on how this business meets
     it, with its numbers (shown under the general card), or no entry at all if there's nothing
     particular to say;
   - it's there under another name you'd rather write in `needs`: `{id: <your id>, same_as: <id>}`;
   - it isn't: `{id, name, card}`. The card says what it is, why it matters here, and gives a small
     worked example (60-150 words, Markdown, **bold** the term). It joins the catalogue for every
     later profile, so name it for the idea, not the company (`three-pl`, not `acme-warehouse`).
5. **Write two checks per new term**, at the end of `questions`: knowledge round, `mcq` or `short`
   (one of each is good), difficulty 1-2, `topic_id` from the curriculum (never an `iv-` one),
   `import_key: <prefix>-kt-<term>-1` and `-2` (the prefix the file's other keys use), 1-2 minutes,
   points with tiers, and `interview.term: <id>`.
   - **Never repeat the card's worked example.** If the card turns £50M at £40 into 3,400 orders a
     day, ask about £18M at £30. Recalling what the card taught is fine: the card is put away while
     the learner answers.
   - Multiple choice gives nothing away: options of similar length, the right one not the longest,
     wrong ones plausible.
   - One check applies the idea (a small calculation or "what should happen when..."); the other asks
     the learner to explain it in their words.
6. **Add `needs`** to every design question's `interview`: the term ids each stage leans on, two or
   three, the estimates stage including the arithmetic terms. Use catalogue ids or this file's ids.
7. **Check** and fix until there are no errors and no warnings about this file:

   ```bash
   uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles --terms <slug>
   ```

   The summary should show no design question that "needs nothing yet".
8. **Tell the learner**:
   - the terms you defined, and the catalogue terms you pointed at;
   - any idea general enough for every drill (not this business's), as a suggestion to add to the
     shipped catalogue in `curriculum/interview/key-terms.yaml`;
   - that the app picks the terms up when they press **Import** on the Interviews page or restart
     it;
   - where the backup is.
