# Interview prep: writing profile files

Interview prep (`engine/interview.py`, the Interviews page) drills you for real job applications:
coding, system design and role knowledge, in each company's current style, marked like the rest of
the app and counting toward the same topics. No behavioural rounds.

Interviews are part of the **Software engineering** subject ([SUBJECTS.md](SUBJECTS.md)): the page
shows only while that subject is on.

To save API credits, an application's research and its first questions are written **outside the
app**, by a Claude Code session, into a file the app imports with no model calls. Only marking and
the interviewer's follow-ups use the API, since they react to your answers. The in-app research
button exists but costs credits; it carries on if you leave the page, and a message says when it's done.

## The workflow

1. Drop each job description into `data/interviews/inbox/`, one `.md` or `.txt` file per job, with
   the company and role on the first lines. `data/` is gitignored, so this is your data, not the
   repo's. A PDF is fine too: the import reads text, so the writer saves a text copy beside it
   (`<slug>.md`) and points `inbox_file` at that.
2. In Claude Code, ask for the profiles to be written. For each inbox file the session:
   - reads the job description;
   - web-searches the company's **current** process: recent interview write-ups, the careers and
     engineering pages. It notes each source's URL and date;
   - writes `data/interviews/profiles/<slug>.yaml` in the format below;
   - writes the profile's key terms with the `interview-key-terms` skill (`/interview-key-terms
     <slug>`, see "Key terms" below);
   - runs the check until it's clean:
     ```bash
     uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles
     ```
3. Start the app, or press **Import profiles** on the Interviews page (its Applications tab). New files become applications; a
   changed file updates its application, unless you've edited that profile in the app (then your
   edits win and the import reports a conflict); questions are added once each.

The slug is the file name: keep it stable (`acme-ai-backend-engineer.yaml`). Re-importing the same
file changes nothing.

## The ladder: building up to full-length questions

Design and coding questions aren't asked at full size straight away. Each climbs a ladder of four
rungs (`engine/ladder.py`), one ladder per kind (system design, ML design included; coding), shared
by every application:

| Rung | System design | Coding |
| --- | --- | --- |
| 1 | One section on its own, with a guide | The plan only, no code |
| 2 | A few linked sections, with a guide | An easy problem, plan boxes guided |
| 3 | All five sections, with a checklist | A medium problem in full |
| 4 | All five, timed, no help, one sitting | The role's difficulty, timed, no help |

At rung 1 a drill asks one section of the application's own design questions first (the earlier
sections' model answers shown above it), and the built-in one-section practice questions only when
it has none left.

You start where your existing marks place you (never above rung 3), move up after two good results
in a row (`CORRECT_SCORE`), and back a rung after two poor ones (below half marks). At rung 1 of
design, each section needs one good answer. A result is a coding problem, or a unit of design: a
section, a few sections, or a whole question. You can choose a rung on Interviews → Practice. Rungs
1-3 can be left part-way: the question picks up from the next section in a later drill. Role
knowledge questions are short already and aren't on the ladder.

The first time a unit needs a technique you haven't been taught, its lesson comes first. Those
topics are a curriculum track of their own (`curriculum/tracks/18-interviewing.yaml`, ids `iv-...`)
taught only in drills: they show on the Map, but daily sessions never start or review them and the
phone never sees them. Their lessons, the guides shown beside questions (`guides.yaml`) and a
starter stock of practice questions ship with the app in `curriculum/interview/`, written ahead
and imported at start-up with no model calls (`engine/method_import.py`); the API writes more only
when a rung runs out. Check that folder after editing it:

```bash
uv run python -m swe_tutor.engine.method_import --check curriculum/interview
```

A practice question asking for one section of a design answer is a design question outside a set
with `interview.section` (0-4) and `interview.givens` (what the earlier sections settled). Built-in
ML design questions carry `interview.ml: true`.

## Timed mock interviews

Once drills have written some questions, **Timed mock interview** (on Interviews → Practice) runs a
sitting as an interview would: the rounds you choose, in order (a few role-knowledge questions, one
coding question whose hidden tests decide it, an AI-allowed coding round if you choose one (see
below), then one system design question asked whole, every section in turn), against one timer of
45, 60 or 90 minutes. The questions come from the application
you pick, then the built-in practice questions (or only those). Nothing is written on the spot, so a
round with no questions yet, or one that doesn't fit the length, is left out and the debrief says so.
While it runs, answers are marked but the marks wait; when time is up you may finish the answer
you're on. The debrief lists every question by round with its mark, feedback and time against its
budget, counting one not reached as 0. (`engine/interview_mock.py` plans it; the timer, the held-back
marks and the debrief are shared with codebase mocks in `engine/mock.py`.)

## AI-allowed rounds

Some companies now let you use an AI coding assistant in the coding interview. To practise that,
pick **AI-allowed coding** among a mock's rounds. You get a small project of a few files and a
task (add retries to a client, add expiry to a cache), with an **AI assistant** button beside it.
Ask it anything, have it write code: using it is allowed and is never a hint. Edit the files
yourself or paste in what it wrote, add tests of your own if you like, and press **Run tests** as
often as you want (it runs the visible tests and yours; it doesn't submit). Then write a short
explanation of what you changed, how you checked it, and what you'd still worry about, and submit.

It's marked on four things: how you **broke the task down** before handing pieces to the
assistant, how you **steered** it (clear asks, catching what it got wrong), how you **checked**
the work (your test runs count), and your **explanation**. Hidden tests decide whether the code
works, and failing any of them caps the mark at 70%. It counts in full towards *Coding with
agents* and *Verifying AI output*, and at half weight towards the problem's own topic. An
AI-allowed round takes about 40 minutes, so it fits a 45-minute mock on its own.

When a company's coding rounds allow AI (the **AI allowed** box on its profile), the same **AI
assistant** button is there in its coding drills too; there your chat with it is marked on the
question's AI-use points, and the answer counts at half weight because the AI helped.

The tasks ship in `curriculum/interview/practice/ai-round.yaml`: a coding question with
`interview.ai_round: true`, the project in `files`, the solution's changed files in
`reference_files`, hidden `tests` (run beside the files as `test_debug.py`) that the project fails
and the solution passes, and visible `interview.example_tests`. Check them with
`uv run python -m swe_tutor.engine.method_import --check curriculum/interview`. They're marked by
the `grade_ai_round` model purpose (Settings → How the tutor works).

## Key terms: the subject before the question

A design question leans on words you may not know yet: a rate limiter needs token buckets and 429
responses; an order-entry agent needs RFQs, ERPs and review queues. The ladder teaches *how* to
answer a section; key terms teach *what the question is about* (`engine/key_terms.py`).

**One catalogue, shared by every drill.** Each idea is one term, with one id, wherever it comes
up, so a term you get right in one drill is got in all of them: learn rate limiting in one company's
drill and another's question that needs it goes straight to the design. A term's check questions are
pooled too: a missed term can come back with another profile's question.

- **General terms ship with the app** in `curriculum/interview/key-terms.yaml` (rate limiting,
  idempotency, multi-tenancy, estimates, tokens, evaluation...), each with two check questions in
  `curriculum/interview/practice/key-terms.yaml`. Check the catalogue before defining a term: if
  it's there, point at it by id.
- **A profile file** lists `key_terms` in three shapes:
  - a catalogue term it has something to say about: `{id: idempotency, note: ...}`. The note (a
    sentence or two: how this business meets it, with its numbers) shows under the general card;
  - its own name for a catalogue term: `{id: bucket, same_as: rate-limit-algorithms}`;
  - a term only its business needs: `{id, name, card}`. The card says what it is, why it matters
    here and gives a small example (60-150 words, Markdown). It joins the catalogue, so a later
    profile can point at it by id.
- Each term a profile defines gets **two check questions**: role-knowledge questions (`mcq` or
  `short`, difficulty 1-2) with `interview.term: <id>`. Two, so a missed term can be asked again
  another way. A catalogue term needs none (its checks already exist), though a profile may add its own.
  **A check never repeats the card's worked example**: if the card turns £50M at £40 into 3,400
  orders a day, its check asks about £18M at £30. Asking you to recall what the card taught (429
  means "too many requests") is fine, since the card is put away while you answer.
- A design question lists the terms it needs in `interview.needs` (two or three per section;
  the estimates sections need the arithmetic terms too).

The **`interview-key-terms` skill** writes all of this for a profile from its job posting, free, in
Claude Code: `/interview-key-terms <slug>`, or `all` for every profile whose design questions need
nothing yet. It backs the file up to `data/interviews/backups/` first. To see the catalogue and what
a profile's design questions need:

```bash
uv run python -m swe_tutor.engine.interview_import --check data/interviews/profiles --terms <slug>
```

In a drill, below the top rung, each term a design unit needs that you haven't got right yet, in
any drill, is checked first, and the unit waits until you've got it. A new term's card comes first,
on its own; "Ask me the question" puts it away (a term you've got is asked with no card), and it
comes back with your marks. A missed term comes back with another of its questions (the profile's own first); once a term
has no check left to ask in that drill, the unit goes ahead with the cards beside it. The check
fails a file where a needed term has no check question anywhere, and warns about a term nothing uses,
a card for a term that's already in the catalogue (that card is ignored: use `note`), and a check
whose answer is on its card or note. Editing `needs`, notes, a card or a check question in a profile
you've already imported updates the questions on the next import.

```yaml
key_terms:
  - id: idempotency                  # a catalogue term: just what's particular to this business
    note: The connector's PO call can time out after the supplier accepted it.
  - id: token-bucket                 # a term the catalogue doesn't have
    name: Token bucket
    card: |
      A bucket refills at a steady rate (10 tokens a second, up to 100); each request takes one...
questions:
  - import_key: acme-kt-token-bucket-1
    round: knowledge
    topic_id: be-api-design
    kind: mcq
    prompt: A token bucket holds 100 tokens and refills 10 a second. ...
    choices: [...]
    answer_index: 1
    interview:
      term: token-bucket
      points: [{point: "About 110", dimension: accuracy, tier: 1}]
  - import_key: acme-d1-0
    round: design
    set: acme-d1
    stage: 0
    interview:
      needs: [token-bucket, http-429]
      points: [...]
```

## Break it down: when you're stuck on a design question

Stuck on a system design question because you can't recall what a section needs (the
non-functional requirements that sound right, say)? Press **Break it down**, under the question. The app
writes 4-6 small questions on the section you're on, each asking for one thing its model answer
needs: one requirement, one number and why, one table or component. They're asked straight away,
then the design question comes back with your draft as you left it, so you put the parts together.

- They're kept in that application's drill as role-knowledge questions, so they come back in later
  drills too. Pressing it again on the same question asks the ones you haven't got right yet; new
  ones are written only once you've got them all.
- A missed one shows its answer and moves on (no lesson queued), and none of them moves your rung.
- It's there below the top rung, where Hint is: the top rung is the real interview.
- It's written in the app (Sonnet by default, about a cent or two), and keeps working past the
  monthly budget, like marking.

## Your past work

A profile can be your own past work instead of a job application: set `experience: true` under
`profile` (or tick "This is my own past work" on its page). Its questions are the deep dives an
interviewer runs on what you built: how the product works, why it's built that way, how it fails
and how that's measured. Write them all with `provenance: cv`; drills label them "About your work at
<company>". Use the inbox file to describe the product (it becomes the entry's description), and
put the company as `company` and something like "Past experience: <what it does>" as `role`.

Its knowledge questions, and its design sets when an application has a design round, also come up
in your applications' drills, about one question in five, marked against the past work's own
profile. Its coding problems stay in its own drills.

## My questions

Questions you collect yourself (from an interview you sat, a friend, a list) go in "My questions" on
Interviews → Practice (`engine/own_questions.py`): paste one, one with a note about it, or several at
once. The paste is split into a review list on your Mac (no API calls), where you fix the split, each
question's round and its note. Then, for the whole paste:

- **Prepare now** (uses credits, about 1-3 cents a question on Sonnet; purpose `interview_own`,
  stopped by the monthly budget): each question is written in the background. Its wording is tidied
  only; if the tidied text shares too little of yours, yours is used. A coding question's reference
  solution must pass its own tests (one retry, then it shows "needs attention" with Retry). A
  behavioural question is declined.
- **Save for Claude Code**: the questions go into
  `data/interviews/my-questions/inbox/<date>.yaml` and wait there. Run the `my-questions` skill in
  Claude Code: it writes them into `data/interviews/profiles/my-questions.yaml` in the format below,
  and Import (or the next start) adds them, free.

Either way the question you pasted is kept as `interview.original` and shown under the prompt.
A design question is written as a five-section set, so the ladder asks it a section at a time like
any other; "Do it in full now" asks one question whole, timed and unaided, without moving the
ladder. The collection has its own drill and never mixes in past work.

In `my-questions.yaml`, `company: My questions` and `role: Questions you've added` are required but
the profile is ignored. Each question carries the inbox entry's id as `interview.own_id` (so it stops
waiting), `interview.original` (verbatim), `interview.context` (the note, if any) and
`provenance: own`. Use the id as the `import_key` (a design set's stages: `<id>-s0` to `<id>-s4`,
with `set: own-<id>`).

## Rules for the writer

- **Only what today's interviews ask.** Follow the research and the job description. Leave out the
  exclusion list (Interviews → CV and scope; by default: shell and terminal commands, tool trivia such as git
  and editor features, exact syntax and API recall, maths derivations unless the role is ML-heavy and
  the research says they're asked).
- **No behavioural rounds or questions.** The import drops them.
- **Topic ids must exist** in `curriculum/tracks/*.yaml` (or your `data/added-topics.yaml`). A skill the
  curriculum lacks goes under `proposals`, never as a made-up id.
- **Provenance is honest.**
  - `reported`: only with a found source (`source.url`); otherwise the import shows it as `style`.
  - `style`: written in the company's style.
  - `general`: a common interview question.
  - `cv`: about the learner's own projects.
  - `debrief`: from a debrief.
  - `own`: one you added to "My questions".
- **LeetCode problems are pointers, never copies.** Use `kind: linkout` with the title and the
  `https://leetcode.com/problems/<slug>/` URL. The prompt is at most a line about what to do (400
  characters). Never paste the problem statement.
- **Multiple choice gives nothing away**: options of similar length, the right one never the
  longest by far, and the explanation never naming options by position. The check rejects
  questions that do.
- **Code must pass its own tests.** `tests` are hidden; `interview.example_tests` are the ones Run may
  show (when the company's format allows running code). The reference solution must pass both. Code
  is `solution.py`; tests do `from solution import *`.
- **Rubric points are marked one by one.** Each has:
  - a `dimension`
  - a `topic_id`: the topic it's evidence for, or none, which means the question's own topic.
    Technique points never count as topic evidence.
  - a `tier`: 1 is core, 2 is solid, 3 is the role's real bar.

  Marking starts with tier 1, adding tier 2 and then tier 3 as your marks improve. Mastery only ever
  counts tiers 1-2.
- **A starter bank** per application: about 6 knowledge questions (a mix of `mcq`/`two_tier` and
  explain-style `short`/`scenario`), 3 coding problems (`code`, or `linkout` for reported LeetCode
  problems; `delegate` if the company allows AI in interviews), and 1 system design set (5 stages;
  ML/AI system design when the role needs it). Give each explain-style and design question 2-3
  `follow_ups`, the probing questions an interviewer would ask next, with their own points.
- **Key terms** for every design set: the building blocks of the company's domain and of the
  design itself, each with a card and two checks (see "Key terms" above), and `needs` on each stage.

## The format

```yaml
company: Acme AI
role: Backend Engineer
inbox_file: acme-backend.md          # in data/interviews/inbox/: becomes the job description
profile:
  summary: A coding screen, then two coding rounds and a system design round.
  level: graduate                    # intern | graduate | junior | mid
  experience: false                  # true: your own past work, not an application (see above)
  rounds:                            # coding | design | knowledge
    - type: coding
      count: 2
      minutes: 45                    # the soft timer's budget
      format: {can_run_code: true, ai_allowed: false, editor: CoderPad}
      notes: Medium LeetCode-style, expected to test aloud.
    - {type: design, count: 1, minutes: 45, ml: false}
  focus:                             # the curriculum topics these interviews lean on
    - {topic_id: dsa-arrays-hashing, round: coding, why: Most reported problems use hash maps}
    - {topic_id: db-indexes, round: knowledge, why: The posting asks for Postgres}
  bar:
    coding: Optimal solution with complexity stated, tested aloud.
    design: Clear requirements and estimates; one deep dive with trade-offs.
  reported:                          # questions people report, with where and when
    - {round: coding, title: Two Sum, leetcode_slug: two-sum, url: "https://leetcode.com/problems/two-sum/",
       source_title: A candidate's write-up, source_url: "https://…", reported_on: 2026-09}
  sources:
    - {title: Acme engineering blog, url: "https://…", accessed: 2026-11-05}
  exclusion_overrides: []            # exclusion labels this role does ask about after all
proposals:                           # skills the curriculum lacks (you approve them in the app)
  - track_id: ai-eng
    id: ai-structured-outputs
    name: Structured outputs from LLMs
    summary: Getting JSON that fits a schema out of a model, and checking it.
    prereq_ids: [ai-llm-apis]
    required_by: []                  # [{id, level}] existing topics that build on it
    key_terms: [JSON schema, constrained decoding]
    levels: []                       # optional: five lines, L1 Recall to L5 Design
    target_level: 2
    core_concepts: []                # ids from curriculum/concepts.yaml
    rationale: The posting asks for it.
    round: knowledge
questions:
  - import_key: acme-k1              # unique within the file; never reuse one for a different question
    round: knowledge                 # knowledge: mcq | two_tier | short | scenario
    topic_id: db-indexes             # coding: code | modify | fix | delegate | linkout
    kind: short                      # design: design | scenario | short
    difficulty: 2                    # 1-3
    level: 2                         # optional: knowledge 2, coding 3, design stages 3-4 (capped at the topic's target)
    prompt: Why can an index make a query on `orders.customer_id` faster, and what does it cost on writes?
    reference_answer: The model answer, shown after marking.
    explanation: Why, and the common traps.
    interview:
      provenance: style              # reported | style | general | cv | debrief | own
      source: {title: …, url: "https://…", reported_on: 2026-09}
      minutes: 4
      points:
        - {point: Lookups use the sorted index instead of scanning, dimension: accuracy, topic_id: db-indexes, tier: 1}
        - {point: Writes must also update the index, dimension: tradeoffs, topic_id: db-indexes, tier: 2}
      follow_ups:
        - question: When would Postgres ignore that index?
          answer: When most rows match, a sequential scan is cheaper.
          points: [{point: Low selectivity makes a scan cheaper, dimension: depth, topic_id: db-query-planning, tier: 2}]
  - import_key: acme-c1
    round: coding
    topic_id: dsa-arrays-hashing
    kind: code
    prompt: Return the indices of the two numbers in `nums` that add up to `target`.
    starter_code: "def two_sum(nums, target):\n    pass\n"
    reference_answer: |
      def two_sum(nums, target): ...
    tests: |
      from solution import *
      def test_pairs(): ...
    interview:
      example_tests: |
        from solution import *
        def test_example(): ...
      points:
        - {point: States the brute force, then the hash map idea, before coding, dimension: approach, tier: 1}
        - {point: O(n) time and space, stated, dimension: complexity, topic_id: dsa-complexity, tier: 1}
        - {point: Handles no pair and duplicates, dimension: edge_cases, tier: 2}
  - import_key: acme-c2
    round: coding
    topic_id: dsa-arrays-hashing
    kind: linkout
    prompt: Solve it there, then paste your solution here with its complexity.
    interview:
      provenance: reported
      source: {title: …, url: "https://…"}
      linkout: {title: Group Anagrams, url: "https://leetcode.com/problems/group-anagrams/"}
      points: [{point: A canonical key per word (sorted letters or counts), dimension: correctness, tier: 1}]
  - import_key: acme-d1-0            # a design set: stages 0-4 share `set`
    round: design
    set: acme-d1
    stage: 0                         # 0 requirements, 1 estimates, 2 API & data model, 3 high-level, 4 deep dive
    topic_id: ds-design-process
    kind: short
    prompt: "Design a URL shortener for Acme's marketing links. First: what are the requirements?"
    reference_answer: …
    interview:
      points: [{point: Separates functional from non-functional requirements, dimension: requirements, tier: 1}]
```

Dimensions:
- **Correctness and approach:** `correctness`, `complexity`, `approach`, `code_quality`, `edge_cases`
- **How you work:** `technique`, `communication`, `ai_use`
- **Knowledge:** `accuracy`, `depth`, `tradeoffs`
- **Design stages:** `requirements`, `estimates`, `api`, `data_model`, `architecture`, `scaling`,
  `reliability`
