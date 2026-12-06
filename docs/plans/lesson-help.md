# Plan: "Help me get this" on lesson parts

Goal: when one part of a lesson hasn't clicked, you can ask for exactly the kind of help you need
(a picture, a step-by-step trace, another example, more depth, a different explanation, a
comparison or the edge cases) beside that part, without a full "New to me" catch-up.

Decided with the learner on 2026-12-06.

## Where it stands

- 2026-12-06: phase 1 (backend core) merged, PR #61. No real model call has been made yet: the
  prompt is only checked by tests and by reading a sample request.
- 2026-12-06: phase 2 (panel and menu) built and passing `make check`; not committed. Checked in a
  browser on a scratch database with seeded cards: beside the part at 1440px, under it at 900px,
  selection fills the focus, the mermaid card draws, the no-key error shows inline, Esc closes.
  Writing a real card wasn't tried (the scratch server has no API key). Merged, PR #62.
- 2026-12-06: phase 3 (trace and chart) built: Step through it and Chart it are 7 and 8 in the
  menu. Checked in a browser on seeded cards in both themes: guess, reveal, changed cells marked,
  chart lines and table. Once a part has cards the menu drops its descriptions, so the card shows.
  Merged, PR #63.
- 2026-12-06: phase 4 (check question) built: the card's question shows under it (Check, Don't
  know, Skip; "Check yourself" brings a skipped one back), is marked by the usual grader through
  `POST /lesson-help/{id}/check`, and comes back with its result when the card is reopened. Its
  answers are recorded with context `lesson_help` and are not mastery evidence (a rescore leaves
  them out, and a dispute re-marks without correcting mastery). Checked in a browser with seeded
  questions: an MCQ marked right, a written one skipped, brought back and answered "Don't know".
  Merged, PR #64.
- 2026-12-06: phase 5 (learning loop) built. A level with any help card gets its first review rated
  Hard. Kept cards reach the lesson and question writers through `notes.for_claude`. A missed part
  question returns `help_nudge` (`lesson_help.nudge`: code → step through, diagram or flow →
  picture, growth → chart, else another example); its button reopens the lesson above the question
  (a check step hides it until answered) with that help on the part. After 3 requests on a part
  since its last rewrite (archived ones count; never on a codebase), the part offers "Rewrite this
  part with that built in" (`POST /lessons/{id}/parts/{part}/rewrite`): the lesson writer's own
  system prompt, same skill and questions, its "New to me" ideas cleared, `rewritten_at` stamped.
  Checked in a browser with no API key: the offer and the nudge show, and both fail inline.
  Merged, PR #65.
- 2026-12-06: phase 6 (docs): docs/GUIDE.md ("When you're stuck" and the keyboard line),
  docs/ARCHITECTURE.md (next to kept tutor answers), the CLAUDE.md map, and the help list's query
  count pinned in tests/test_query_budget.py (6, the same however many cards).




 The menu offers the six text kinds (keys 1-6); Step through it and Chart it join as 7
  and 8 in phase 3, when their drawings exist. Lessons have no Topic-page view: the second place is
  a lesson reopened above a question (`LessonPanel`), where help folds under the part and has no
  shortcuts (H is the question's hint key there). "Ask the tutor about this" sends the card and
  your question to the lesson's tutor thread; there is none yet on a reopened lesson.



## Why these options (the research behind them)

| Finding | What it means here |
|---|---|
| Words plus a picture beat words alone, if the picture sits beside the words it explains (Mayer: multimedia and contiguity principles). Extra or repeated material hurts (coherence and redundancy). | Help goes beside the part. Answers are tight. A diagram never repeats the text. |
| With visualisations, how learners engage matters more than how good the picture is. Predicting the next state beats watching (Hundhausen, Douglas & Stasko 2002; Naps et al. engagement taxonomy). | "Step through it" is a stepper with an optional "what happens next?" before each step. |
| Transfer comes from several examples with different surface details. Analogies help only when the mapping, and where it breaks, is spelled out (Gick & Holyoak; Gentner; Richland). | "Another example" changes the surface and keeps the skill. "Say it differently" analogies say where they break down. |
| Contrasting cases and near-misses sharpen a concept (Schwartz & Bransford). | "Compare it" includes a near-miss that looks right but isn't. |
| "Why does this work?" deepens understanding (elaborative interrogation). | "Go deeper" goes into the mechanism, not wider. |
| Re-reading and extra explanation can feel like learning without being it (illusion of understanding; expertise reversal). | Every card ends with one quick check question (skippable). |
| Learners use open-ended help poorly because they can't name what's missing (Aleven, help-seeking). | A menu of named kinds of help, plus the free tutor chat already there. |

## The options (all in the first version)

| Key | Option | What you get |
|---|---|---|
| 1 | **Picture it** | One mermaid diagram of the structure or flow, with a sentence or two on how to read it |
| 2 | **Step through it** | A state-by-state trace (variables, data structure, request, packets, matrix…) you click through, with "what happens next?" before each step |
| 3 | **Chart it** | A small line or bar chart for numeric ideas (growth rates, curves, percentiles), with what to notice |
| 4 | **Another example** | A fully worked example, same skill, different surface |
| 5 | **Go deeper** | The mechanism one layer down, at the lesson's level. If it has to use next-level ideas it says so ("This is L3 material") |
| 6 | **Say it differently** | A plainer explanation or an analogy drawn from tracks you're strong in or languages you know, with where it breaks |
| 7 | **Compare it** | How it differs from the idea it's most confused with, plus a near-miss non-example |
| 8 | **When it breaks** | Edge cases, failure modes and the common mistake for this part |

The model may refuse an option that doesn't fit (for example a chart for a part with no numbers). The
card then says so in one line and suggests the option that does fit, with no wasted retries.

## How it works for you

- **Where.** Under every lesson part in a session (`LessonStep`) and when re-reading a lesson on the
  Topic page (`LessonPanel`). Not on the phone: hidden there entirely.
- **Asking.** A "Help me get this" button under each part opens the menu (shortcut `h`, then `1`–`8`;
  `Esc` closes). `h` already means "hint" on question steps, so it means help in both places.
- **Focus.** Select some text in the part and a small "Help with this" button appears. It opens the
  menu with that text in an optional focus box, so the help is about that bit only. You can also type
  a focus yourself.
- **Placement.** On wide screens (≥1024px, Session's `WIDE`) the help panel takes the right column
  beside the part. On narrow screens it folds in under the part.
- **Several at once.** One panel per part, one tab per kind you've opened.
- **Length.** Text about 200 words, diagrams up to about 8 nodes, traces 4–10 steps, charts up to 3 series.
- **Still not clear.** Rewrites the same kind from a different angle, told what you found unclear
  (optional note). It can do this twice per kind per part. After that the button becomes "Try a
  catch-up instead", which opens the existing "New to me".
- **Ask a follow-up.** Opens the tutor chat with the card in its context.
- **Check question.** Each card is written together with one quick question on what it explained,
  shown straight after it with a "Skip" link. It is graded as usual.
- **Keeping.** Cards are kept for 30 days automatically and stay under the part on re-reads. "Keep"
  makes one permanent, and archiving removes it. Kept cards (only those you pressed Keep on) are given
  to later lesson and question writers, the way kept clarifications are.
- **Nudge after a miss.** When you miss a part's check question, its feedback suggests the one option
  most likely to help (for example "See it step by step?").
- **Rewrite offer.** After 3 help requests on the same part (over any time), the part offers "Rewrite
  this part with this built in". It never rewrites automatically.
- **Reviews.** Asking for help doesn't touch mastery. The topic level's first review comes a little
  sooner (its first FSRS rating is Hard instead of Good).
- **Cost.** Only written when you press a button, never ahead. Sonnet 5.5 writes all kinds except
  "Step through it", which uses Opus 5.5. Calls count against the daily budget but are never skipped
  because of it (you asked for them).

## Design

### Model output (`llm/schemas.py`)

The card is structured data, not free markdown with code in it: pydantic validates it, our own
components draw it, and the model never writes code that runs in the page.

```python
class TraceStep(BaseModel):
    label: str                      # "i = 2", "Server receives SYN"
    state: dict[str, str]           # column -> value at this step
    note: str                       # what changed and why (1-2 sentences)
    predict: str = ""               # optional "what happens next?" asked before this step is shown

class Trace(BaseModel):
    title: str
    columns: list[str]              # the things being tracked, in display order
    steps: list[TraceStep]          # 4-10

class ChartSeries(BaseModel):
    name: str
    points: list[tuple[float, float]]

class Chart(BaseModel):
    kind: Literal["line", "bar"]
    x_label: str
    y_label: str
    log_y: bool = False
    series: list[ChartSeries]       # 1-3
    notice: str                     # what to notice, one sentence

class HelpCard(BaseModel):
    fits: bool                      # false: this kind doesn't suit the part
    better_kind: str = ""           # when it doesn't fit
    title: str
    body_md: str                    # may hold one ```mermaid block (Picture it) or code + ```explain
    trace: Trace | None = None      # Step through it only
    chart: Chart | None = None      # Chart it only
    check: GeneratedItem            # the quick question
```

### Prompt (`llm/prompts.py`)

One new system prompt, `LESSON_HELPER`, with `{LEARNER}` and `{DEPTH_LADDER}` like the lesson writer,
plus the shared rules (tight length, beside-the-part, no repeating the part's words, stay at the level).
**What each kind wants goes in the user message** (a `HELP_KINDS` dict of short instructions), so the
system prompt stays one stable cache prefix. The request holds the part (`generate.part_text`), the
topic and level, the focus text, kept clarifications on the part, and for a retry the previous card
and what you found unclear. "Say it differently" adds strong tracks and known languages
(`engine/languages.py`).

### Storage (`db/models.py`, new table `lesson_help`)

A new table, not more columns on `Clarification`: a card has a kind, a trace or chart, an expiry, a
check question and a retry count, which don't fit a Q&A row.

| Column | Notes |
|---|---|
| `id`, `topic_id` (index), `level`, `part` (the part's skill, `""` for a lesson without parts) | keyed like `Clarification`, so a rewritten lesson keeps its cards |
| `kind` | one of the 8 keys |
| `focus` | the selected or typed text, `""` for the whole part |
| `content` (JSON) | the `HelpCard` minus `check` |
| `item_id` (nullable) | the check question, stored as an `Item` |
| `round` | 0 for the first card, 1–2 for "Still not clear" rewrites |
| `kept` (bool, server_default `0`), `archived` (bool, server_default `0`) | |
| `expires_at` (nullable) | created + 30 days; set to null by Keep |
| `created_at`, `updated_at` | |

It is an additive migration, with the new head in `db/schema_head.py`. Queries leave out archived and
expired rows. Expired rows are deleted when the app starts. A `_LessonHelpGuard` in `db/private.py`
strips private-repo content, like `_ClarificationGuard`.

### Engine (`engine/lesson_help.py`)

- `write(db, lesson_id, part, kind, focus, unclear=None, previous_id=None) -> LessonHelp`: builds the
  request, commits before the model call (never holding a write lock), calls
  `llm.structured("lesson_help" | "lesson_help_trace", ...)`, stores the card and its check question
  (checked with `generate.validate_item` like a lesson part's questions, so the MCQ key check runs;
  if the question is dropped the card shows without one), and enforces the 2-retry limit.

- `for_part(db, topic_id, level)`: the live cards grouped by part (one query).
- `keep`, `archive`, `prune_expired`.
- `for_claude(db, topic_id, up_to_level)`: kept cards, summarised for writers. Called next to
  `clarifications.for_claude` wherever that is used.
- `nudge(part) -> kind`: a pure rule for the option to suggest after a miss (code in the part → Step
  through it; a mermaid diagram or flow words → Picture it; numbers or growth → Chart it; otherwise
  Another example). Unit-tested on its own.
- `requests_on_part(db, topic_id, level, part) -> int`: for the rewrite offer.
- `rewrite_part(db, lesson_id, part)`: rewrites one part through the lesson writer (a new
  `LessonPart`-only call, purpose `lesson`), keeping its `skill` and its question ids, with the kept
  cards and clarifications as what to explain better.

### Scheduling (`engine/scheduler.py`)

`ensure_unit` rates the first review Hard instead of Good when any `lesson_help` row exists for that
topic and level. That is one extra query, made only when a unit is first created. Mastery is
untouched.

### Model routing

- `settings_store` `"models"`: `lesson_help: SONNET`, `lesson_help_trace: OPUS`, and
  `lesson_part_rewrite: SONNET`, or the rewrite reuses `lesson`.
- `client.py` `EFFORT` entries. Not in `NON_ESSENTIAL`.
- Labels in `pages/Settings.tsx`.

### API (`api/learn.py`; none in `capabilities.CLOUD_ROUTES`)

| Route | Does |
|---|---|
| `POST /lessons/{lesson_id}/help` `{part, kind, focus?, unclear?, previous_id?}` | writes a card |
| `GET /topics/{topic_id}/help?level=` | live cards by part |
| `PATCH /lesson-help/{id}` `{kept?, archived?}` | keep or archive |
| `POST /lesson-help/{id}/check` `{answer, session_id?}` | grades the check question through the usual grader and records an attempt |
| `POST /lessons/{lesson_id}/parts/{part}/rewrite` | the rewrite offer |

The session's check-step answer response gains `help_nudge: kind | null` for a missed lesson check.

### Frontend

- `components/session/LessonHelp.tsx`: `HelpMenu` (the 8 options, focus box, shortcuts through
  `typing()`/`acting()`), `HelpPanel` (tabs, body via `Markdown`, Keep, Still not clear, Ask a
  follow-up, the check question with Skip), and `useLessonHelp(topicId, level)` (TanStack Query).
  Mutations whose error shows by their button set `meta: { inline: true }`.
- `components/session/TraceStepper.tsx`: a table whose columns are the tracked things, one step at a
  time, Prev/Next, and the predict box. Changed cells are highlighted with tone `accent`.
- `components/HelpChart.tsx`: recharts drawn from `Chart`, with colours from CSS variables and the
  "dimmer" ramp (`charts.rampAt`).
- Text selection inside a part shows a floating "Help with this" button (only inside the part's
  container).
- Placement: the session's right column (`<aside>`, now the tutor's) shows the help panel while it's
  open, and the tutor becomes its button. "Ask a follow-up" switches back to the tutor with the card
  attached. On the Topic page and on narrow screens the panel folds under the part.
- The check step's feedback shows the nudge button. The part shows the rewrite offer after 3 requests.
- `labels.ts`: the 8 kind labels.
- Everything is hidden when `CLOUD`.

## Phases (one PR each, `make check` before each)

1. **Backend core.** Schemas, table and migration, private guard, prompt, purposes, `engine/lesson_help.py`
   (write, list, keep, archive, prune, retry limit), the endpoints. Tests: engine with the fake LLM
   (request content, cache-stable system prompt, retry limit, expiry, keep, private repo stripped),
   API.
2. **Panel and menu.** `LessonHelp.tsx` in `LessonStep` and `LessonPanel`, side column and fold,
   tabs, Keep, Still not clear → catch-up, Ask a follow-up, focus by selection, shortcuts. Vitest:
   driven by keys and clicks against faked `fetch`, `expectAccessible()`.
3. **Trace and chart.** `TraceStepper` (with predict) and `HelpChart`. Vitest for both. Looks checked in
   the browser in Ember and Ash.
4. **Check question.** Written with the card, stored, graded, skippable.
5. **Learning loop.** Earlier first review, kept cards to writers, nudge after a miss, rewrite offer
   and part rewrite. Tests for each.
6. **Docs.** `docs/GUIDE.md` (how to use it), `docs/ARCHITECTURE.md`, the CLAUDE.md map, and the
   query-budget test if the lesson page gains a query.

## Open points to settle while building

- Whether the check questions join the topic's question bank afterwards (assumed yes: they are
  ordinary questions on that skill and level).
- When the tutor is open beside a lesson and you open help, the help panel takes the column. Assumed
  fine; say if you'd rather have them side by side or stacked.
