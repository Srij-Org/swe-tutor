# Architecture

Personal Tutor is a local web app: a Python backend (FastAPI + SQLite) serving a React frontend,
with Claude doing the language work and an Obsidian vault as a readable copy of your progress.

```
Browser (React)  ──HTTP/JSON──▶  FastAPI (src/swe_tutor/api)
                                   │
                                   ├── curriculum/  reads and checks the subjects' YAML (tracks, concepts, misconceptions), syncs it into the DB
                                   ├── engine/      the learning science (pure Python, no LLM)
                                   │     graph ─ mastery ─ frontier ─ diagnostic ─ scheduler ─ session ─ prepare
                                   │     award ─ catchup ─ notes ─ stats ─ brain ─ progression ─ project_path ─ rescore
                                   │     interview ─ ladder ─ key_terms ─ own_questions ─ codebase ─ *_import (files → DB)
                                   ├── llm/         everything that talks to Claude
                                   │     client (routing, cost, budget) ─ prompts ─ schemas ─ generate ─ batch
                                   │     grade ─ tutor ─ resources ─ projects ─ open_book ─ prompt_runner ─ interview ─ subject_builder
                                   ├── runner/      runs your Python, JavaScript and shell answers (subprocess, sandboxed
                                   │                folder) and checks maths answers (sympy)
                                   ├── vault/       writes markdown notes into the Obsidian vault
                                   └── db/          SQLAlchemy models, SQLite (or Postgres for the phone),
                                                    Alembic migrations, settings, leases, private-repo guard
```

`api/` holds one router per area (`learn` sessions and answers, `content` map/topics/projects,
`meta` status/settings/stats, `subjects`, `interviews`, `codebases`, `pocket` and `cloud` for the phone, `auth`);
`capabilities.py` says which routes the phone may call. The frontend (`frontend/src/`) has one file
per page in `pages/`, shared pieces in `components/`, the 3D brain in `brain/`, and the API client
in `api.ts`.

## The core loop

1. **Curriculum** (`curriculum/tracks/*.yaml`) defines over 200 topics and their prerequisites. The
   loader validates it (unique ids, known prerequisites, no cycles) and syncs it into SQLite on
   every start.
2. **Mastery** (`engine/mastery.py`) keeps a Beta(α, β) belief per (topic, depth level). Every
   graded answer adds evidence, weighted by confidence, hints, speed and whether you saw the
   solution. A level is mastered when the belief reaches 80% (about two clean answers from a
   fresh start) or after three correct answers (≥ 0.8) in a row, whatever came before: the misses
   from before it clicked are dropped, so a slow start can't keep you practising for dozens of
   questions (Rawson & Dunlosky, 2011: three correct, then one per spaced review; Kelly et al.,
   2015: three in a row in a tutoring system). Your *edge* on a topic is the highest level where
   all levels up to it are mastered. "Right" means a score of at least 0.8 everywhere (on screen,
   stats, the vault, the streak and review ratings: `mastery.CORRECT_SCORE`). A learned level
   only shows as confirmed (✅) once it has passed its first spaced review (`scheduler.confirmed`):
   right answers just after a lesson overstate lasting learning (Soderstrom & Bjork, 2015). Only a
   review of the level itself counts: implicit credit from related work (knock-outs) moves a
   confirmed level's next review but never confirms one, and isn't given before that first review
   (levels it used to confirm were taken back once: `scheduler.reconcile_confirmed`).
   Each level's belief holds at most 12 pseudo-answers (`mastery.EVIDENCE_CAP`, about the last
   6 answers), so recent answers count most and old misses fade. A *partly right* answer (0.6
   up to 0.8, `mastery.PARTLY_SCORE`; amber on screen, the same line) is progress: it doesn't reset the streak, adds no re-test and can't pull a learned
   level down. A learned level survives one miss (it's marked `lapsed` and its review comes back
   soon); a second miss in a row loses it, and its review unit goes (`scheduler.drop_unit`): it
   comes back as learning, a lesson and practice, not more reviews. A lesson's checks and try-first
   answers add evidence but don't move the streak (`Evidence.streak`): they show performance right
   after the teaching. Interview work on a curriculum topic whose prerequisites aren't met counts
   but stops just short of learning a level (`frontier.holds_interview_credit`, `record_direct(hold=)`).
3. **Frontier** (`engine/frontier.py`): topics whose prerequisites have reached their required
   level but which aren't at target depth yet. Ranked by track priority, how many topics they
   unlock, and whether you've started them. A topic's target comes from its `Topic` row, which
   the learner's **depth plan** (`curriculum/depth.py`, setting `depth_plan`, Plan → Depth and
   open topics) rewrites on every curriculum sync: a T-shape, with deep tracks lifted to L4/L5 and
   weighted up, every other topic capped at L3 but never below what a topic built on it needs.
   A **beginner** in a subject (`frontier.beginner`: fewer than `BEGINNER_TOPICS` of its topics at L2, worked out from the
   levels, so a diagnostic can end it at once) gets its starting tracks first (`subject.yaml` `starts`, kept on
   `Graph.starts`, and whatever opens one that's locked), after goals. It's an order, not a boost, since a starting track can
   weigh little. Welcome says what opens a locked one (`opens_after`). "Start from scratch" asks nothing, so it leaves the
   track's diagnostic on offer (`/today` `diagnosed_tracks`).
4. **Diagnostic** (`engine/diagnostic.py`): asks about the topic that best splits the uncertain
   part of the graph, so a right answer settles all its ancestors and a wrong one its descendants.
   A right multiple-choice answer, which a guess gets one time in four, settles only its own
   topic (`diagnostic.settles_chain`); inferred levels get a review unit due within days.
5. **Sessions** (`engine/session.py`): a queue of steps (review, lesson, try-first, practice,
   explain, remediation, recall: questions on a resource you marked done, written from its page,
   asked next session and again a week later). Answers update mastery, FSRS review schedules
   (`engine/scheduler.py`) and the queue itself (keep practising until mastered; remediate a
   weak prerequisite after repeated failure; no write-up after mastering: the explain step is
   only served when an older session queued one). A lesson is shown once: when a level comes round again, its block goes straight
   to questions, and practice questions can reopen the lesson (`GET /api/lessons/{topic}/{level}`).
   Questions avoid repeating themselves: the writer sees the situations already used on that
   topic and level, and a stocked question that is a near copy of one you've answered (word
   overlap ≥ 0.5) counts as seen. How a block runs:
   - **Lessons come in 2-4 parts**, one small skill each (Math Academy's knowledge points; the
     segmenting principle): a short explanation and worked example, then a check question on
     that part (a second if the first is missed), then the next part (`session._lay_out_lesson`).
     The checks are written with the lesson and saved as tagged bank questions; they count at
     half weight, as performance straight after an example. Every code block in a lesson is
     followed by an ```` ```explain ```` block (a line-by-line walkthrough and what it shows),
     drawn under the code as a closed "What this code does" (`Markdown.tsx`). The writer is asked
     for them; `llm/code_notes.py` writes any it left out before the lesson is saved, and for
     lessons from before them a `code_notes` preparation job adds them when the lesson is next
     coming up or reread (purpose `code_notes`, skipped once the budget is spent).
   - **A pretest** opens a new topic's Level 1 block, except for a beginner in the subject (above), who has nothing to guess from: one question with its answer held back,
     asked again after the lesson (pretesting). It's no evidence either way. If a lesson part's
     check on the same idea (concept names that nearly match, `notes.same_idea`) is answered right
     first, the re-ask is dropped: seconds after a right answer it adds nothing.
   - **Try first** (a question before the lesson) is used from L2 in the tracks the learner marked
     as known well (`strong_tracks`), and elsewhere only from L3 once the level below was mastered
     directly (`session.choose_style`; expertise reversal: worked examples first for novices).
   - **Difficulty** follows performance: practice starts easy and gets harder with each right
     answer in a row (`session.target_difficulty`), nudged a step harder or easier by how often
     your latest practice in the track was right (`engine/difficulty.py`: above 90% harder, below
     75% easier, aiming at roughly 85%). The last question before a level counts as learned is
     always a hard one.
   - **Mixing**: once a topic's practice is going well (2 right in a row), its remaining questions
     alternate with reviews and other topics being practised (`session._mix_in`).
   - **Re-tests**: a miss brings a new question on the same idea at the end of the session and
     next session; a right answer you weren't sure of, next session (`retest` steps, written by
     `generate.write_retest`). A missed review's second chance is a re-test of that answer (on the
     phone, a requeued review), and a miss put right later in the session isn't carried over.
     After a practice miss the next practice question puts the right difficulty before a new
     concept (`after_miss`, `generate.select_item`).
   - **Re-teach cards**: a re-test of a miss missed too is the idea's second miss running
     (`feedback.second_miss`). Re-tests of re-tests didn't go right more often, so it's
     explained afresh on a short card (`reteach_card` steps, `lesson_help.reteach`: the gap both
     answers show, a new worked example, a check that counts for nothing; stored as a `LessonHelp`
     with `content.reteach_of`), at most `MAX_CARDS` a session, the rest waiting for the next. The re-test
     comes from the day after the card, and the count starts again (`taught`). A codebase topic shows
     its own lesson part again: nothing is written for it.
   - **Resting a struggling level** (`engine/pace.py`): a level not learned yet that was missed
     (below partly right) on two days in a week, in practice, re-tests or reviews, rests for two
     days, then comes back with a new lesson that teaches it another way. Later returns get a
     short lesson aimed at the recorded misconceptions (`generate.retaught`, `RETEACH_MINI`).
     Eight practice answers on one level in a day rest it until tomorrow. A level that's right for
     today but waits for a later day (below) rests until then too, and comes back to questions, not
     a new lesson.
   - **Hard levels** (`engine/hard.py`): a level not learned after 12 answers, or forgotten at 3
     spaced reviews (Again ratings in `review_logs`), ramps more slowly. One day with misses re-teaches
     it (no rest between); its lessons come in smaller steps (`generate.SMALL_STEPS`); crossing the
     line makes it provisional (`Mastery.provisional_since`) until a right answer on a later day;
     its first review then comes after a day (`hard.FIRST_REVIEW`); and a session takes at most one
     (`session.one_hard_level`). It stops being hard once learned. The Topic page, Progress
     ("Taking it slower", with un-flag: the `hard_dismissed` setting) and the vault topic note (🐢)
     say why. Interview drill and codebase topics are never hard.
   - **What a level needs besides right answers** (`engine/gates.py`, `mastery.Gate`): a right answer
     outside a lesson's checks and try-first (`Mastery.practised`), one you produce (below), from L3 one
     that applies the idea where the level offers such a kind (`Mastery.applied`,
     `mastery.APPLIED_KINDS`), and up to L4 every key concept right once (`Mastery.covered`; from a
     question's `key_concept`). A level missing something is held just under the line whatever moves it
     (`engine/award.py`, below); a deeper right answer shows it for
     the levels below. Practice asks about concepts still to show (`gates.to_show`, `select_item(concepts=)`)
     and `prepare` writes ahead for them; one no valid question comes out on after `WRITE_TRIES` is waived.
     A first right answer on a concept isn't counted in `MAX_PRACTICE_PER_LEVEL`, `pace.DAILY_CAP` or
     `hard.HARD_ANSWERS`. Diagnostics and test-outs place you without it; drills and codebases keep their own
     rules; levels learned before stay learned (`gates.backfill` read what history shows, once).
     `covered` is a deferred column: read it through `mastery.with_concepts`.
   - **Two days from L4** (`mastery.LATER_DAY_FROM`, `gates.two_days`): L4 and L5 also need right answers
     outside a lesson on two different days, read from the answers themselves (`gates.right_answers`). A
     level over the line with only one is provisional, as a hard level is, until a right answer on another
     day; a dispute won counts on its answer's own day. The same exceptions apply.
   - **Two designs at L5**: only a whole piece of work counts there (`mastery.WHOLE_KINDS`: a design, an
     argument, a proof), and it uses most of the concepts at once, so L5 has no list of them. One right
     takes it over the line (`award.Rules.run` is 1) and another, to a different question on a later day,
     learns it; a partly right one in between changes nothing, a miss starts the count again. A session
     asks for one (`session._practice`, `DESIGN_MINUTES`), after a worked lesson, never before it.
   - **One path to progress** (`engine/award.py`): session answers, explanations, builds, interview and
     codebase questions, LeetCode solutions, project reviews and disputes all move levels through
     `award.record`, so each follows the same rules: what the level needs, the later day a hard level or
     an L4 waits for (`award.rules`), credit to prerequisites, and reviews that start when a level is learned and stop when it's
     lost. How much each kind of work counts is its evidence. `rescore.replay_all` replays the whole record
     the same way, holding each answer to the rules there were that day (`gates.SINCE`, `hard.SINCE`), so a
     level learned before a rule stays learned. A mark changed later puts its level right in place
     (`award.settle`): one missing something isn't learned by it, one waiting for a later day still waits.
   - **A produced answer** (`mastery.PRODUCED_KINDS`, `Mastery.produced`): a level whose kinds include
     one you produce (written, traced, worked out or run, not picked or arranged: `generate.written_kinds`)
     is learned only once one is answered right there or deeper (`Gate.written`); the
     last practice question before it would count is one (`session.practice_kinds`). Levels learned
     before the rule, or placed by the diagnostic, stay learned and their next review asks for one
     (`session.review_formats`; marked once from history by `scheduler.backfill_produced`).
   - **Tracing practice** (`session.tracing_steps`): while fewer than 70% of your latest 20 tracing
     answers on Python topics are right, sessions add two tracing reviews on learned Python levels.
   - **Recurring misconceptions** (`engine/misconceptions.py`, table `misconceptions`): after a session a
     preparation worker reads every answer since the last read (`misconceptions_through`, so phone
     sessions are read by the Mac's next one) and keeps the wrong ideas its marking found, merging
     repeats in other words (one `misconception_match` call per topic with ideas already kept; none if
     Claude can't be asked, and nothing is stored twice). From its second sighting an idea gets checks
     (a re-test of the latest answer that showed it, `reason: "misconception"`, at most two a session)
     a day later, then three days after a right one; two right in a row count it fixed, a miss starts
     again, and seen again after that it reopens. A partly right check whose marking finds no wrong
     idea is a right one (it left out a detail); two goes at one question in a session are one sighting;
     and a follow-up on the same idea counts as its check (`link_follow_ups`). Codebase and interview answers are left out.
   - **Shelved tracks and parked topics** (`Graph.shelved`/`parked`, read by `load_graph` from the
     `shelved_tracks` and `parked_topics` settings; Plan → Shelved, Depth and open topics): a shelved
     track is frozen, so `Graph.active` keeps it out of the frontier and every review path (daily,
     keep going, the phone, the overnight stock-up, prerequisite pull-forwards, follow-ups, tracing,
     misconception checks). A parked topic leaves the frontier and the depth plan's open-topic
     count, and its reviews go on. A level resting after a struggle doesn't count as open either
     (`session.plan_daily`, `/today`). Over the limit, a daily session parks the ones gone quiet
     (`pace.quiet`: no answer of any kind in 14 days and 10 study days, longest first, never one
     toward a goal) until it's back at the limit. The `park_log` setting says which it parked, for
     Today's list and so one comes back when a goal needs it or you study it yourself, and when you
     picked one up again, which starts its time over. A preview (`consume_recall=False`) plans the
     same and saves nothing.
     No topic and level is asked more
     than twice in a session as a review or re-test (`session.MAX_ASKS`).
   - **New topics** (`session.pick_topics`): at least one topic you haven't
     started (two in a full session), placed early. A session of up to `SHORT_SESSION` minutes holds one topic's block, so
     without a depth plan it opens another only while fewer than `SHALLOW_MAX` started topics are below L2
     (`session.finish_first`); otherwise it takes those further, the least learned first. Resting levels don't count. Started topics deep enough for
     everything that needs them lose their priority boost (`frontier.compute_frontier`). With a
     depth plan, new topics wait while its `wip_limit` topics are open (started, below target),
     ones toward a goal too (the `goals` setting, set from a topic's page, listed with the
     ones codebases and applications add by `GET /api/goals` in Plan → Goals): sessions
     finish the open ones, those toward a goal first and then the nearest their target. One new
     topic still opens when none has in a week (`session.new_topic_due`), and one whenever every
     open topic rests. A plan names at most `depth.MAX_DEEP_TRACKS` deep tracks (one saved with
     more before the cap applies until it's changed).
   - **The order** (`session.plan_daily`): sessions are often stopped early, so the most useful part
     comes first: catch-ups and recall, `LEAD_REVIEWS` due reviews with the lowest predicted recall,
     the started topic nearest its target, the coding block, then re-tests and the other reviews
     in turn with the other topics. Re-tests a session didn't reach go back on the list
     (`session._return_unreached`).
   - **Prerequisites first** (`session.prerequisite_reviews`): a new topic's block is preceded by
     reviews of up to two of its prerequisite levels that are learned but not yet confirmed by a
     review of their own (and not reviewed in the last 20 hours). Unlocks stay fast; what you're
     about to build on is retrieved first.
   - **Keep going** (`POST /sessions/daily` with `more`, the end-of-session button): the
     next topic block (`plan_daily(teach=True)`) and what else fits a quarter hour, without a second coding block; the button
     shows its estimate (`GET /prepare/status?minutes=15&more=true`). After a codebase session (`summary["repo"]`,
     set in `session.end`) the button starts that codebase's next batch instead (its Study or its
     prep endpoint), with the daily continuation as a second button. No daily session is ever empty: when the plan
     has nothing left, `session.keep_going_steps` takes a topic at its target a level deeper
     (deep tracks first), else reviews early the levels due soonest. Struggle that rests a level
     is counted in days, not sessions (`pace.STRUGGLE_DAYS`), since keeping going makes several.
   - **Test out** (`session.start_testout`): two hard questions at a topic's target depth, L4 at most
     (`session.testout_level`: two quick questions can't stand in for L5's designs); both right marks its
     levels known, whatever they were still missing (a hard level still waits for a later day), a miss
     leads into its normal block. A topic's L1 lesson offers one on its last check (`session._testout_offer`, the reply's
     `testout_offer`) when every check, `OFFER_CHECKS` or more, went right first time with no hint or guess; taking it
     (`POST /sessions/{id}/testout`, `session.take_testout`) swaps the rest of the topic's block for the two questions.
     Moving on lets it go. Not on hard or re-taught levels, catch-ups or codebase topics.
   - **Three misses stop a first level** (`session._after_practice`, `pace.STOP_MISSES`): the rest of its practice is
     dropped for a re-teach card (`lesson_help.reteach`, within `MAX_CARDS`) and `EASED_QUESTIONS` easier questions, then
     it's left. A first topic has no prerequisite to fall back on, so it used to grind. `pace.levels` rests a level 1 with
     that many practice misses today until tomorrow, worked out from the answers, so a silly mistake or a re-mark takes it
     back. The reply's `pause` says so. Catch-ups and codebase topics keep the longer cap.
   - **Study something specific** (`engine/custom.py`, kind `custom`, `/study`, `POST
     /sessions/custom`): topics or whole tracks plus minutes. `custom.plan` lays out the path:
     prerequisites first, each only to the level a pick needs (`frontier.path_to`) and checked once
     with a test-out at that level, then the picks to their target and on to L5, alternating
     between picks. The minutes cut the path's start into the session's goal (estimated with
     `STEP_MINUTES`, as if every check were missed); the session runs until the goal is learned or
     ended, never stopped by time. Minutes a passed check saved go back into the goal
     (`custom._extend_goal`): blocks taught and checks asked count as spent, learned or not.
     It plans as it goes: when the queue empties, `current` calls `custom.refill`, which queues the
     next ready goal levels (two topics at a time). No reviews; retests and remediation as usual.
     What's shown as left (levels, minutes, the plan) is the queue plus the goal's levels after it
     (`custom.ahead`), never the queue alone.
     A level resting (`pace.levels`) or not learned after two blocks is dropped from the goal. Picks
     override shelved tracks and parked topics for that session only; `in_scope`, drill and repo
     rules still apply. Recent and saved picks are the shared `custom_picks` setting, listed per
     subject; the end screen (`summary["custom"]`) offers another 15 or 30 minutes, or
     any length, on the same picks. Each start chooses its own minutes: a pick's stored ones only
     fill in the box (`components/CustomLength.tsx`).
   - **Disputes** (`session.regrade`): the answer is marked again the way it was first, tests
     included (`grade.regrade_disputed`). The learner's reason goes to the marker as a note beside the
     question, never as part of the answer (`grade.DISPUTE_NOTE`): it points to what's there and
     can't add to it. The answer then counts as if marked so from the start. The answer on screen is
     replayed: what its first mark set off is put back from the silly-mistake snapshot
     (`slip.take`/`put_back`), then it's applied at the new mark (streak, lower levels,
     written-answer gate, learned, review, re-tests, tally), and the page gets the new reply. An
     earlier answer (moved on, or a step with no snapshot) can't be replayed: its own evidence is
     swapped at the weight it counted for, its level's learned state and review follow, and a mark
     raised out of a miss undoes what the miss set off (`rescore.undo_miss_effects`). Each review
     keeps the recall the schedule predicted (`feedback.predicted_recall`), to compare with what
     happened.
   - **Stale sessions** left open over 12 hours are ended on start-up and when a new daily
     session starts (`session.end_stale`), so their re-tests, study log and vault notes happen.
   - **Build tasks**: once you can write functions, every 5 levels learned add a small program
     combining recent topics, checked by tests (`session.build_step`).
   - **Reviews are quick** (`generate.QUICK_KINDS`: multiple choice, a sentence or two, predict
     the output, Parsons, a number): a review checks recall, and mixing multiple choice with
     short answers works best (Adesope et al., 2017). Long scenario and design answers stay in
     practice. The screen suggests about 2 minutes and offers a hint or "I don't know" after 5.
     Two in three, that is: every third review of a level at L3 or above is a **transfer review**
     (`session.review_step`), a few-minute application question (fix, modify, a small scenario, a
     number, a shell task or a code review, as the track asks that level), since practice tests
     transfer better when they ask you to apply the idea (Pan & Rickard, 2018). The plan counts it
     as 5 minutes, the overnight stock-up writes for it too, and a miss comes back as a quick review.
     **Which kind** (`session.review_formats`): what the level was learned without first (an applied
     answer from L3, then a produced one); otherwise its first review asks for an answer you produce,
     and then picked and produced take turns, by the kind it was last reviewed with. A right answer of
     a `mastery.RECOGNITION_KINDS` kind is at most Good (`scheduler.rating_for`). A review goes to a key
     concept not shown yet when a question on one is waiting (`prepare` writes them); it never waits for one.
     Transfer, contrast, tracing and phone reviews keep their own kinds.
     **Contrast reviews** (`session.contrast_reviews`, `curriculum/contrasts.yaml`): when topics in a
     pair of easily confused ideas (TCP/UDP, SQL/NoSQL, prompting/RAG/fine-tuning...) have reviews due,
     every topic in the pair is learned, and the pair hasn't come up in 14 days, their reviews become
     one **contrast** question: 3-5 short situations, each matched to the idea it calls for, marked
     by the share matched (`grade.grade_contrast`). Mixing similar items helps most when they're hard
     to tell apart (Brunmair & Richter, 2019). The question lives at L1 of the pair's anchor topic,
     the writer is told the labels (`generate._contrast_request`), a situation that names its
     answer is dropped, and one answer rates every review it stood in for (`apply_learning`).
   - **The coding block**: every daily session has one, on the Python topic coded least
     recently: predict the output, then modify or fix working code, then (every other day)
     write your own
     (`session.coding_block`; PRIMM, Sentance et al., 2019; tracing before writing, Lopez et
     al., 2008).
   - **LeetCode problems** (`session.leetcode_step`, `engine/leetcode.py`): a problem opens by its
     difficulty and your *reach* on its pattern's topic (`mastery.reach_level`, the highest level
     mastered once L1 is, gaps allowed, so one shaky level doesn't hide a mastered one above it):
     Easy at L1, Medium at L2, Hard at L3. At most every 36 hours (`leetcode_step_at`, stamped when
     one is reviewed or skipped), a full or 45-minute-plus daily session gets one: a due re-solve
     first, else the easiest open problem on a topic the session works on, else the easiest open one.
     That day it stands in for the coding block's modify and make stages; it's solved on LeetCode
     (a link, never a copy), pasted back and reviewed (`session.submit_leetcode`), which is L3
     evidence and schedules the re-solve. Never on the phone. Every submission, from a session or
     Practice → LeetCode, is kept with its review (`LeetCodeSubmission`, `leetcode.submissions`,
     `GET /leetcode/{slug}/submissions`: Past reviews); the problem row keeps only the latest.
   - **Session lengths** (`session.fit_to_minutes`): 15 (a minimum day: what's due and one coding
     question, no lesson; with nothing due it's planned as 30), 30 or 45 minutes, or the full plan. Re-tests and recall
     questions are always kept. From 30 minutes so are one whole topic block (one you haven't started first), a planned
     LeetCode problem, the coding block's first question and the `LEAD_REVIEWS` reviews most at risk, however much is due;
     then reviews up to a third of the time, the other coding stages and other topics. So a session can run past its name:
     `session.plan_minutes` is the honest estimate (a lesson with its checks, plus the `LEVEL_QUESTIONS` its level usually
     takes, the same figure as `custom.level_minutes`), returned by `GET /prepare/status` for the length chosen (`minutes`)
     with whether anything is due (`quick`), which is when Today offers 15. The target is weekly (Plan → Rhythm), and the session screen
     suggests a 5-minute break after 40 minutes. While you study it shows about how many minutes
     are left (`session.minutes_left`), and starting a new daily session ends an open one (its
     answers are kept), so there's only ever one. `session.study_progress` adds, to the step and
     to each answer's reply, a countdown on the step's level (`progress.level`,
     `mastery.right_to_learn`: clean right answers replayed through `record_direct`'s rule, with
     the same written and hard-level gates via `session._gates`) and the rest of the queue summed
     up in blocks (`progress.outlook`, `session.outlook`).
   - **Relearn** (Progress, *Needs work*): the topic's lesson again from the lowest level missed
     in the last 30 days, then practice; levels the diagnostic only inferred from there up go
     back to unknown (`session.start_relearn`, `mastery.forget_inferred`).
   Help from the tutor before answering counts like a hint; asking what the question or a word in it
   means is free (`llm/tutor.py help_asked` sorts the messages); in a diagnostic, any question counts
   as "I don't know". A hint lowers the weight of a right answer, never its score, and from three hints
   it no longer meets a level's needs (`mastery.attempt_evidence`). The
   tutor sees the question's reference answer as hidden context, to steer one step at a time and
   never reveal it before you answer (a tutor with the worked solution: Kestin et al., 2025).
6. **Preparation** (`engine/prepare.py`): a pool of worker threads (Settings → How the tutor works,
   default 3) takes jobs from a priority queue and writes questions and lessons
   before they're needed: the whole of an active session (nearest steps first), the next three
   answers' worth of a diagnostic (both outcomes of each), and, while the Today page is open,
   the first `WARM_STEPS` steps of the session Start would create (the rest once you start, or
   by tonight's batch at half price if you don't). The open page asks for those (`POST /prepare`);
   reading its data starts nothing, as that's fetched when you only point at a link to it. Jobs are keyed by what they make, so nothing is written
   twice. If the next step still isn't ready, `session.current()` serves a ready review or
   another topic's block first, and a diagnostic asks a near-best topic (split ≥ 70% of the
   best) whose question is already written.
7. **Overnight stock-up** (`llm/batch.py`): when a session ends, the next sessions' questions
   and lessons (about two sessions' new topics, and reviews due within three days) go to the
   Message Batches API at half price; results are collected on start and every 10 minutes,
   through the same validation as live questions. Each result is stored, its cost logged (under its
   topic's subject) and it's marked done in one transaction, so a pass that stops part-way never
   repeats one; a batch whose collecting breaks five times is given up (what it held is written live
   when needed).

8. **Catch-ups** (`engine/catchup.py`): "New to me" on a question you can't even start. The
   question's ideas (written with it by the question writer, or worked out on demand) are shown
   as chips and highlighted in the question; you tick the new ones. Claude maps each to the
   topic that teaches it, or defines a **new curriculum topic**, which goes in
   `data/added-topics.yaml` with `required_by` making the question's topic depend on it (so the
   map, frontier, canvas and graph show the gap). Saying "new to me" overrides what the
   diagnostic inferred (`mastery.mark_unfamiliar`). A lesson and practice per topic, most
   fundamental first, then the original question (a `retry` step) go to the front of the
   session; the answer stays hidden until then. A diagnostic keeps them for the next session,
   and an unfinished catch-up carries over when a session ends.
   A **lesson part** can be "new to me" too (`create_for_lesson`; the catch-up has `lesson_id`
   and `part` instead of `item_id`). Its ideas come from `generate.lesson_breakdown` (cached on
   the part), the plan and topics are the same, and the lesson's own topic keeps its level. The
   part comes back afterwards as a `revisit` lesson step pinned to that lesson, which finishes the
   catch-up. Opened from a lesson reopened above an unanswered question, that question (marked
   `waiting`) follows the part. The topic note lists such parts under "New to me in its lessons".

   **Kept tutor answers** (`engine/clarifications.py`, table `clarifications`). On a lesson step
   the tutor is shown the part being read (`tutor.lesson_context`), and each reply gets "Add to the
   lesson": `draft` turns the exchange into a question and an answer (purpose `clarify`, nothing
   saved), the learner edits it, and `create` keeps it, keyed by topic, level and part skill, so
   a rewritten lesson keeps it (ones whose part is gone show at the lesson's end). They show as
   dropdowns under their part (`components/session/Clarifications.tsx`) and reach lesson and
   question writers through `notes.for_claude`. A private repo's are kept local (`db/private.py`).

   **Help on a lesson part** (`engine/lesson_help.py`, table `lesson_help`, plan in
   `docs/plans/lesson-help.md`). "Help me get this" writes one card of a chosen kind (picture,
   example, deeper, differently, compare, breaks, trace, chart) on a part, only on request: one
   stable system prompt (`prompts.LESSON_HELPER`), the kind's instructions in the user message
   (`HELP_KINDS`), purpose `lesson_help` (Sonnet) or `lesson_help_trace` (Opus). A card
   (`schemas.HelpCard`) is markdown plus, for its kind, a `Trace` or `Chart` drawn by our own
   components (`HelpVisuals.tsx`, `HelpChart.tsx`), never code from the model. Cards are keyed by topic, level and
   part skill, last 30 days unless kept, and "Still not clear" rewrites one twice (`round`) before
   pointing to a catch-up. Each card's check question is an ordinary `Item`
   (`data.lesson_help`); its answers (`POST /lesson-help/{id}/check`) have context `lesson_help` and
   are not mastery evidence (`rescore` leaves them out). The loop: any card on a level rates its
   first review Hard (`scheduler.first_rating`); kept cards reach writers via `notes.for_claude`; a
   missed lesson part question returns `help_nudge` (`lesson_help.nudge`); after `REWRITE_AFTER`
   requests on a part since its last rewrite, the part can be rewritten (`rewrite_part`, the
   lesson writer's prompt, same skill and questions). Not on the phone; private repos' cards are
   stripped from the shared database (`db/private.py`).

9. **Notes in your own words** (`engine/notes.py`, table `learner_notes`). After a miss, the
   feedback offers to note what you missed, prompted by the rubric points you missed (else the
   explanation's key idea); after a right answer, **Add a note** offers it unprompted. Claude checks each note for accuracy in the background (purpose
   `note_check`), since a wrong point in your own words sticks too. The page asks for the result only
   while a check is queued or running (`notes.being_checked`); one that couldn't be made (no API key,
   the budget spent, the app closed) says *Not checked yet*, with **Check it** (`notes.check_now`)
   to try again and hear why not. Notes show on the topic page
   by level, at the top of that topic's lessons (lower levels too), and right after you answer a
   question on that topic and level (`notes.for_question`: the note written on that question, else
   on the lesson part it checks, else on the same idea; failing those your newest at the level,
   labelled as such). During practice they can be opened before answering, which
   counts like a hint (retrieval stays honest). The lesson and re-test writers build on them, and
   the vault topic note lists them (*My fix notes*).

10. **Progress** (`stats.progress`, `GET /api/progress`, the Progress tab). Levels learned and
    confirmed over time (from `progress_events`, written by `mastery.py` wherever a belief crosses
    the line, by an answer or by credit, and when a spaced review first confirms a level;
    `engine/history.py` turns them into the levels held, so confirmed is always part of learned, and
    at each start on the Mac `history.reconcile` adds, as estimated, whatever they miss), right-first-time per week, study minutes per day over 12 weeks, best topics and the
    ones needing work (with Practise and Relearn buttons), depth per track, milestones and the
    typical minutes per answer for each kind of question (slow formats stand out).
    **Do your levels last?** (`stats.lasting`) checks what a level needs (`engine/gates.py`) against
    what happens next: how often its first written review is right, for levels learned before and
    since those rules (`gates.SINCE`). The aim is 70%, judged after about 40 reviews of levels learned
    since; under it, a level should take more right answers. A level counts once, from when it was
    first learned until it was first lost. Everything
    compares you with your own past: the progress principle (Amabile & Kramer, 2011), goal
    gradient (Kivetz et al., 2006) and progress monitoring (Harkin et al., 2016). A session's
    recap leads with the levels it learned and confirmed (`session._levels_moved`, kept in its
    summary), not with % right: above 90% usually means too easy (the 85% rule, Wilson et al.,
    2019), and a question before its lesson isn't counted as a miss.

11. **How code gets harder** (`engine/progression.py`, `GET /api/progression`, the top of the Projects
    page): the daily coding block (trace, change, write; in every session), build tasks (in
    sessions, from Functions L3, every 5 levels learned) and the project path (your own editor,
    started from Today when one is ready), each with where you are. A topic at its target says
    where it goes from there (reviews, topics built on it, the coding block, projects that use
    it) and offers L4/L5 as optional depth (`progression.projects_using`, `can_go_deeper`).

12. **Projects** (`curriculum/projects.yaml`, `engine/project_path.py`): a fixed path of five
    builds toward an AI product (a notes CLI, your AI-native workflow, a notes API, search by
    meaning, an LLM tool over your notes). The first is open from the start; each later one opens when its `unlock` topics
    reach their levels and the one before is done. Today shows the active project's next
    milestone. Milestones are reviewed from your repo folder (`llm/projects.py`), which also
    credits the topics the code shows; Claude can still propose projects around your frontier.
    **Lessons worth building** (`llm/lesson_suggestions.py`, `LessonSuggestion`): after a milestone
    or LeetCode review, a second call matches its points (nits left out) to the curriculum and
    suggests up to three lessons, on an existing topic or a new one. It's separate so it never holds
    up the review, and reads each review once (`lessons_checked` in the review's JSON); a past review
    has a Suggest lessons button. The same gap in another review adds to its row's
    `sources`; a dismissed one stays dismissed. The learner can also ask in their own words
    (`lesson_suggestions.ask`). **Build** (`engine/lesson_build.py`) is theirs to press, after changing
    the title or scope: it adds the topic if it's new (`data/added-topics.yaml`), then writes one
    whole lesson around the gap (`generate.get_lesson(focus=...)`), on the next level or again on one
    already passed (a `refresher`). **Study** is a `custom` session with a fixed goal (`built` in its
    state): prerequisites checked first, the built lesson, then up to the suggested level; its end
    screen links back to the code that showed the gap. **Build on this** (`lesson_suggestions.extend`)
    suggests up to four lessons that take a built one further, as rows with a `follow_on` source; a new
    topic among them gets the lesson's topic, and any earlier follow-ons already built, as
    prerequisites when it's built.

13. **Resources**: the finder picks 3 per topic (a short video, a short article, one more). A
    lesson ends with one short video on its topic, if one was found, and DSA lessons with an
    open LeetCode problem on the pattern (`session.lesson_video`, `leetcode.for_topic`). The
    Library shows the topics you've studied in the last two weeks by default, at most 3 open per
    topic.

14. **AI-native engineering** (`curriculum/tracks/03b-agentic.yaml`): how LLMs behave,
    prompting for real work, coding with agents, verifying AI output, context engineering,
    Claude Code extensions and LLMs as classifiers, open alongside the fundamentals. The rule is
    *hand-first*: delegating code to an agent is an L3 kind on a programming topic (so only after
    L2 by hand), and is always followed by a change you make yourself
    (`session._change_it_yourself`). Delegating while learning cut later quiz scores sharply in
    Anthropic's 2026 trial, while asking the AI conceptual questions didn't; novices who modified
    AI code by hand kept their learning (Kazemitabaar et al., 2023). Two kinds are judged by
    running real models (`llm/prompt_runner.py`, purposes `run_learner_prompt` on Haiku and
    `delegate_impl` on Sonnet):
    - **prompt** (Prompt Problems, Denny et al., 2024): your prompt is the system prompt and each
      hidden case input the message; outputs are checked mechanically (label, JSON fields,
      contains, regex). A question is kept only if its reference prompt passes 90% of its cases.
      *Try it* runs your prompt on the visible examples (`POST /api/prompt/run`).
    - **delegate**: an agent implements your spec without seeing the tests, and the tests decide.
      A question is kept only if the reference spec passes and the question alone doesn't.
    Agentic topics' review and fix questions show agent-written code with its typical failures.
    The *Your AI-native workflow* path project builds a CLAUDE.md, a skill, a hook, a review
    subagent, an MCP connection and a measured classifier in your own repo.

15. **Marking you can trust**: every question shows what earns its marks (`ItemInputs.MARKED`:
    "only the output is marked", "only the value", "in your own words, a sentence or two"), and
    the writer must say the same in the prompt (`prompts.ITEM_RULES`): a "what does it print?"
    never asks why, and the exact output followed by an explanation is still right
    (`grade.output_then_prose`). A numeric question whose stored answer isn't any value its worked
    solution states is dropped when written (`numeric.worked_answer_disagrees`); if one slips
    through and your answer is the worked solution's, it's solved again from scratch (Opus): if
    that agrees with you, you're right and the question is corrected, otherwise it's retired. A
    question retired after being queued is replaced with a fresh one when its turn comes. Every new
    multiple-choice and which-and-why question is answered blind by a second model before it's
    kept (`generate.check_key`: purpose `check_key`, Haiku by default; when it disagrees,
    `check_key_confirm`, Sonnet, answers too) and dropped if that disagrees with its key
    (it caught `cd ../..` keyed as the wrong folder); code, shell and output questions are checked
    by running them. Checker schemas ask for the answer only: asking the model to write its
    reasoning into structured output gets the request refused. Answer
    boxes turn off autocorrect and inline predictions (`ui.AS_TYPED`), which rewrote `>> ` in
    Chrome on macOS.

    **Fair to mark, and tagged** (`llm/quality.py`): each new short, scenario or critique question is
    checked for rubric points that aren't fair: never asked for (in whole or part), several demands in one, or
    one fixed answer to an open question (`check_rubric`, Haiku; a point it finds goes to
    `check_rubric_confirm`, Sonnet, which decides and repairs the question). Case questions (scenario,
    critique) go straight to Sonnet, since Haiku passed most of the unfair ones, and have at most 3 points at
    L3, 4 from L4. The check also names what each point marks (`data["marked_on"]`, case, design and
    argue questions from L3), shown under the question before you answer. A repair is checked once
    more and dropped if it still fails; a question whose check couldn't run is kept without
    `data["rubric_checked"]`. Interview and codebase questions aren't checked. `key_concept` is put in
    the topic's own words, a re-test takes its missed question's, and one left blank is worked out
    (`tag_concepts`), so the concepts you've shown can be counted. `quality.check_bank` goes through the
    bank's older unused questions (and those checked under older rules, `quality.RULES`), case questions
    first, a few at a time in the Mac app (it waits in saver mode or over
    budget, and leaves out a subject over its own limit), never touching one you've answered or have on
    screen, and starting with your open session's topics (a case
    question still over its limit is asked only when nothing else can be); a repaired question
    keeps its old wording in `data["before_repair"]`.

    **Open-book questions** (`llm/open_book.py`): questions are answered from memory by default,
    but one that leans on a fact engineers always look up (a flag, a signature, a constant) while
    still testing how it's applied is asked with a short reference card beside it. New questions
    are judged as they're stored (`generate.store_items` → `open_book.tag`, purpose `open_book`,
    Sonnet, budget-gated, one request per batch); the bank was judged once with
    `scripts/open_book.py` (a dry-run report first, then `--apply REPORT`, `--undo`), or without API
    credits in a Claude Code session with the `open-book` skill (`--export`, the session fills in the
    report, `--summarise`); `apply_report` checks every card again, whoever wrote it. The card is
    `Item.data["open_book"]["reference"]`, sent as the step's `reference` (`session.item_payload`).
    A question stays closed-book when the judge can't run, or when its card would give the answer
    away (`open_book.leaks`: the right option, the expected output, or eight words in a row of the
    model answer). Open-book answers count in full (the card isn't a hint). Interview, codebase,
    drill and phone questions are never judged, and `phone_fit` keeps open-book ones off the phone.

    **Auditing the marking** (`llm/grading_audit.py`, `scripts/grading_audit.py`, the
    `grading-audit` skill): recent answers Claude marked point by point (and every disputed one)
    are exported, re-judged point by point in a Claude Code session with no API credit, and
    summarised: how often the stored judgements agree, which verdicts were too strict or too
    lenient, and what each candidate scoring rule would make of the audit and of every stored
    answer. It never writes the database; a change to the rules is made in code from what it shows.
    `--second-marks FILE` gives past near misses the second mark new ones get, on the Claude
    subscription and a copy of the database, and writes both marks to FILE. As
    `data/second-marks.json` it's applied once at start-up (`rescore` version 12): marks only go up, and
    only the levels and reviews those marks change move.

16. **Maths notation**: questions and lessons write maths in LaTeX (matrices as `pmatrix`, never
    Python lists outside code; `prompts.ITEM_RULES`). Older maths content with `[[1, 2], [3, 4]]`
    is shown as a matrix: `components/math/notation.ts` in the app (on inside maths topics via the
    `MathsNotation` context) and `notes.latex_matrices` in the vault. Code and existing `$…$` are
    never touched.

17. **The Map's graph and list** (`components/map/`). **`KnowledgeGraph.tsx`** draws what
    `graphLayout.ts` works out (no drawing of its own, so tested on its own): where each topic goes, by
    ELK layered (`elkjs`, loaded only when the graph opens), cached per scope; what the frame looks at;
    and where an arrow key goes. It opens on what's next: the best of the topics ready to start
    (`GET /api/frontier`, in Today's order), as many as the frame holds at full size, each with what it
    builds on, in columns filled across the frame (`columnsOf`, given to ELK as partitions). What
    you've started, one track (with what it needs from others, in grey) and the whole map (about 5,000 px
    square) are a press away. Topic states only restyle it. Clicking a topic lights up everything it
    needs (what's in its way dashed, in amber) and everything it unlocks, and a card shows what's
    missing, the path to unlock it in dependency order, what it unlocks, and Study. Topics show state by
    an icon as well as colour; from farther off by their name alone, then by a bar of colour. Chips by
    state dim rather than hide, and the search at the top finds a topic wherever it is. To the keyboard
    the graph is one thing (`role="application"`, with `aria-activedescendant`): arrows along its links
    and through its columns, Enter to open, `F` what's next, `0` the whole map.
    **`TopicList.tsx`** is a line for each track, which folds, and one for each topic, with its level and
    next review (`next_review` in `GET /api/brain`, asked for only while the list is open).
    All three views share the top of `MapPage.tsx` and its address: `view`, `track` (a region of the
    brain, what the graph shows, one open in the list), `show` and `topic`. Choosing a region is a step
    Back undoes; anything else changes the address in place. A double-click opens the topic its first
    click picked, whatever the second lands on (`doubleClick.ts`): picking one moves the view.

18. **Design rules** (`frontend/src/index.css`, `components/ui.tsx`, `components/nav.ts`): the
    "ember brain" look. Smoked charcoal with hairline frames whose corners are drawn brighter
    (`Frame`, which every `Card` is), no rounded cards (the radius tokens are near zero) and no
    shadows except on floating things. One blackbody ramp (`--heat-0`..`--heat-6`, ash to
    white-hot) is both the brand and the data scale: progress bars fill along it, and hotter
    means more. Charts follow it too (`components/charts.tsx`: hairline grids, mono axes, marks
    coloured by `rampAt`, a glowing point where a line reaches today). The light theme is Ash: the
    same design by day, paper `#efebe6` and ink `#1d1916`, its ramp running from pale ash through
    rust to charcoal so hotter still means more, code (lessons and the editor) on paper too.
    Green, amber and red mean status only (right or at target, in progress, wrong) and
    sit off the ramp; there are no per-page hues (`Tone` is the accent, a quiet grey or a status),
    and `--faint` text is at least 4.5:1 on the page in both themes. Type: Unbounded for titles and big numbers, Geist for UI, Geist Mono for code and
    for lowercase instrument labels (`eyebrow`, `Telemetry`). Text you read is 12 px or more
    (`text-label` for instrument labels, `text-xs`, `text-compact` at 13 px; never `text-[Npx]`);
    `text-micro` (10 px) and a chart's axis ticks are for marks and key labels only. The heat ramp on
    bars (`HEAT_RAMP`) ends at `--heat-4`, orange. Colours live in `index.css` as variables; only
    Monaco's themes, the brain's three.js palette and the logo keep hex (`tests/test_frontend_ratchets.py`
    holds those counts, hover-only `title=` hints and arbitrary px to ceilings that may only fall).
    Accessibility is WCAG 2.2 AA: a named `ProgressBar` is a progressbar, each chart is one picture
    with a summary in words (`ChartBox`) and its numbers under "Show as a table" (`DataTable`), hints
    a mouse would hover are `Tip`s (focusable, closed with Esc, never `title=`), two-step actions have
    no time limit (Esc disarms) and say they're armed, and the Map offers its regions as a menu where
    the list folds away. Page tests run axe-core (`src/test/axe.ts`) on what jsdom can judge. A top frame (wordmark, the trail to where you are,
    ⌘K, the time) and a slim **rail** (`components/Rail.tsx` drawing `nav.ts` `NAV`: Today, Map,
    Practice, Progress, Interviews, Plan, Settings; icons only below `lg`, at every width) carry
    navigation: hidden navigation is found far less often (NN/g). The rail is the only list of pages
    (keys 1-7 jump to them, in `Layout`); ⌘K searches those, the tabs and sections inside them (`nav.ts`
    `TAB_PAGES`, `SECTIONS`) and topics, and starts with the last few places you were (`recents.ts`: kept on the
    device, each subject's its own). Each thing lives in one place: Library, LeetCode, Projects, Codebases and
    Labs are tabs of **Practice** (`/practice/:tab`), **Interviews** has Applications
    (`/interviews`; Add application is a `Dialog`), Practice (`/interviews/practice`: ladder, mock
    interview, My questions) and CV and scope (`/interviews/cv`), Stats is Progress's *Memory and calibration* tab
    (`/progress/memory`; topics needing work only on Growth), **Plan** holds what you're learning
    toward and **Settings** how the app runs. Those two are pages in sections (`components/Sections.tsx`),
    one at a time beside a menu, each with its own address: `/plan/` `rhythm` (weekly target, reminder),
    `about-you`, `goals`, `depth` (the depth plan, open topics), `shelved`, `research` (curriculum
    research, topics added, lessons worth building); `/settings/` `claude`, `spending` (the budget, the
    subject's own limit, what it went on), `tutor` (models, writing ahead), `obsidian`, `subjects`,
    `appearance`, `about` (the guide, the shared database, Quit). A link goes to the section, and one that
    needs you has a dot in the menu. Today keeps the streak and the week; Plan lists goals. The old
    addresses redirect (`Moved`; `/progress/spend` to Settings → Spending, `?tab=leetcode` to its tab). Pages other than Today read `GET /api/pulse` (streak, minutes, the
    open session, the next topic), never `/today`, which works out all of that page.
    The brain is live only on Today, the Map and Progress (`BrainStage.liveHere`), a still frame
    elsewhere. Warnings (`components/warnings.ts`) go up once as island messages when the app
    opens, and each shows beside its setting, in the section it links to. Motion outside sessions is one orchestrated moment per
    page (a title decodes once: `DecodeTitle`) plus what answers your input; motion plays once
    (loops are for waiting only, WCAG 2.2.2), a wrong answer doesn't shake (errors are framed as
    information, Keith & Frese, 2008), the session counts right answers without a resetting
    streak, and *Fewer animations* (Settings → Appearance) turns motion off (count-ups and chart
    animations included) as macOS's Reduce motion does.
    Inside a session nothing moves unless you act (`SessionLight`): a still, low warm glow; when an
    answer is marked, one flare of the window's edge under a second (warm when right, cooling to
    ash when not, gold for a level learned); a quiet tally in plain Geist, no HUD (right answers and
    levels learned, kept in the session's `state["tally"]` by `session.submit`, so leaving and
    resuming carries on from it and a catch-up's steps count too). Its layout
    follows the step (`stepLayout`): questions you work at (code, modify, fix, shell, design,
    review a diff, prompt, delegate) get a wide workspace; lessons, explanations and the rest are
    read, in a column of about 68 characters a size up. The tutor docks beside either (it slides over a
    window under 1024 px) and stays the way you left it, remembered on the device: only a hint opens it
    by itself, for that question. The end of a session is the brain's moment
    (`brain/IgniteBrain.tsx`): it gathers above the recap as it turns to what you learned, which then
    ignites in turn, with a soft chime if sound is on. Enter goes back to Today from there (not in the first
    moment, or a second press on the last question would skip the recap) and K keeps going.
    No GPU shader library: the phone's light is a still gradient.
    How the app behaves, in shared pieces rather than per page:
    - **Failures are never silent or blank.** A page that throws shows `pages/Crashed.tsx` (inside
      its layout, so the frame and rail stay). A mutation that fails raises an island message
      (`queryClient.ts`) unless it draws its error beside its button and says so with
      `meta: { inline: true }`. `ErrorBox`/`PageError` say what failed in a sentence
      (`api.errorText`: never "Bad Gateway" or a validation list as JSON), link to the fix for a
      billing or API-key error, and offer Try again; the layout shows a banner while the app
      can't be reached.
    - **Focus** (`focus.ts`): one `:focus-visible` ring; a layer over the page (`Dialog`, the
      command palette, the shortcuts overlay) holds Tab and gives focus back, and a menu closes on a
      press outside it or on Esc (`useDismiss`). A search field with its results under it (⌘K, Study's
      picker, the maths symbols) is `useResults`: the keyboard stays in the field, ↑↓ mark a result,
      Enter takes it, and a screen reader hears which. A page's shortcuts are `usePageKeys`: it hears only
      fresh presses (not a key held down) that nothing has used and no dialog is over, and listens
      once rather than after every render, because a browser may draw between two listeners of the same
      press and one put back by that would miss it. They leave out `typing()`, and a page-wide "Enter
      continues" uses `acting()` so Enter on a button stays that button's. A group of radio buttons is
      one Tab stop with the arrows moving inside it (`onRadioArrows`, `radioStop`), so going back a
      step is ⌥←.
    - **Questions share their parts** (`components/session/`): the ways to answer one, as buttons
      (`AnswerBar`: four equal ones for how sure you are, the rest on a quiet line below) and as keys
      (`useAnswerKeys`), both given the same `Ways`; trying an answer without sending it (`useRun`, `Ran`:
      the last result stays up, marked once the answer has changed since); lines to put in order
      (`OrderInput`, `order.ts`: a line goes by its number in the question, so the keyboard stays with it as
      it moves, and the draft changes only when a dragged one is let go); and the model answer
      (`ModelAnswer`: laid out as code for the kinds whose answer is code and, given what you sent, beside
      it with the lines that differ marked in the accent, since green and red are for marks: `compare.ts`).
    - **Where you are** is one list, `nav.ts` `PLACES`: a line for each page, with the pages it's under.
      The header's trail (`Trail.tsx`: Map / Databases / Indexes), the tab's title, the light on the rail
      and on the phone's tabs, and ⌘K's recent places all go by it (`title.ts`). A page about one thing
      adds its name with `useTitle`, and the step before it if that isn't in the address (a topic's track).
    - **Navigation** (`Layout.tsx`, `kept.ts`, `transitions.ts`): a new page opens at its top and
      takes the keyboard, Back and Forward return to where you were (`useScrollKept`, on the phone too),
      and `Loading` takes the shape of what's loading. Of two
      clicks close together, the later one wins. A page rises in (`PageIn`), unless you came to it from
      the keyboard; it's plain CSS and not a View Transition, which takes no clicks while it's captured.
      A page scrolls in `main`, never in a box of its own
      (a panel beside it is `sticky`): that is whose place is remembered and what Page Down moves. A
      tab within a page is in its address (`?tab=`), so Back comes back to it; what you'd typed, ticked
      or opened there is kept with that place in the history (`useKept`; a fold is a `Fold`).
    - **Each page is a download of its own** (`pageCode.ts`, a route's `lazy` in `main.tsx`), so the app
      opens with the code of the page you open it at. A page's code and data are fetched when you point at a
      link to it or, failing that, as you go there, with the page you're on staying up: it still comes in
      whole. The phone fetches the rest by itself, once its first page has settled. What was fetched in the
      last few seconds is shown as it is, unless something has been changed since (`queryClient.ts`;
      `api.ts` `send` notes every change), so a page doesn't ask again for what pointing at it just fetched.
    - **Code that comes later** (a page, the editor, the brain) may not come. Drawn inside `OnDemand`, only
      that part says so, with Reload, and what you typed round it stays; without the brain's, the Map
      shows the Graph and a Try again. A page whose code has gone, usually with an update, loads the new
      version by itself, at the page you asked for; if that doesn't bring it, it says so (`Crashed.tsx`).
    - **A rebuild with a window open** (`build.ts`, `keepOldFiles.ts`): the window goes on with its own
      build, whose files stay for two weeks or ten builds. `/status` names the build being served, and
      once that's another the next change of page is a full load, unless something is being saved. A new
      window asks whether its copy of the page is current by a label made from what's in it (`app.py`
      `own_file`): Vercel dates every file the same, so a date can't tell two builds apart.
    - **One header and layout** (`ui.tsx`): `PageHeader` (with `back` and `telemetry`),
      `PAGE_TITLE` everywhere and `HERO_TITLE` for Today and Progress's replay, and three page
      widths (`PAGE`, `PAGE_WIDE`, `PAGE_NARROW`).
    - **Rows and actions**: a row that opens something is one target (`ROW`, `ROW_LINK`,
      `ROW_ABOVE`), and only things you can click answer the pointer; a link that is the action is
      a `LinkButton`, never a button inside a link.
    - **Changes that save as you make them** (`save.ts` `useSave`; `useSubjectSwitch` for subjects)
      show at once, and the next is built on them, so two quick ones both count. The server takes them
      one at a time and has the last word: one it refuses is put back, with the reason beside it (or in
      an island message, if you've left).
    - **Settings save themselves** (`settings.ts` `useSetting`; `components/Setting.tsx` draws them): a
      switch or a menu at once; a number, a time or a row of picks 0.8 s after the last change, or as you
      leave the field, the page or the window (a `keepalive` request, in the subject the change was made
      in). A small "Saved" says so, for a moment. Only long text has a Save button: About you goes into
      every request to Claude, so half a sentence of it shouldn't.
    - **Nothing typed is lost**: what you write is a draft (`drafts.ts` `useDraft`) until it's saved or
      sent, as answers are: About you, a note, a milestone's notes and folder, a debrief, a pasted
      LeetCode solution, your CV, an application and its profile, a lesson or a subject you ask for. A
      form in the page that was open when you left is open again with it (a `Dialog` waits for its
      button, so closing one asks nothing), and Cancel lets it go.
    - **Waiting on Claude** says what it's doing and how long that usually takes here, then that it's
      running late (`components/Waiting.tsx`). The usual time is the middle one of your last 20 waits of that
      kind, kept on the device by `timed` (`waits.ts`), which leaves out what came back at once: a question
      written ahead says nothing of one that has to be written.
    - **Long jobs carry on when you leave** (`jobs.ts`): the page that starts one uses `useJob`, and
      `JobNote` says how it's going or why it stopped. The header's `JobsMenu` is there only while one runs or
      has something to show, and a message that's a button says when one is done (`island(…, go)`). Both open
      the page at the result: a `#part` at the end of an address scrolls to it once, and holds it there while
      what's above it loads (`anchor.ts` `useAnchor`).
      A message sits beside the trail and never over it: below the top line if there's no room.
    - **Two presses are for what nothing brings back** (Quit, End session, forgetting a study plan,
      dismissing a proposal, a topic out of a draft Claude was paid to write): `SureButton`, or
      `useTwoStep` where the button says more. What has its own way back takes one.
    - **Wording**: counts through `text.plural`, the server's codes through `labels.kindLabel`, days
      as you'd count them on a calendar where you are (`text.localDay`, `text.daysUntil`), and a
      question in a list as `text.oneLine`.

19. **The ember brain** (`engine/brain.py`, `GET /api/brain`, `frontend/src/brain/`): every topic
    is an ember in a brain drawn behind the Mac's pages, one lobe per track on alternate hemispheres
    (so neighbours face each other); a subject with fewer tracks spreads them over the whole brain
    (`layout.lobes`), so finishing it lights everything. The brain is one cerebrum (`layout.cerebrum`) at a real brain's
    proportions, about 167 × 140 × 93 mm: an egg from above, widest over the parietal lobes; temporal
    lobes hanging beneath the lateral fissure; the hemispheres parted only by a narrow longitudinal
    fissure, not two separate shapes. In Ember it is drawn **Molten** (`brain/crust.ts`): the cortex as
    a solid surface of obsidian (`brain/cortex.ts`, a cube-sphere mesh of about 137k vertices, built
    once). Its folds (`brain/folds.ts`) are waves of one length laid over it, bent to agree with their
    neighbours and lined up with the great furrows, as a real brain's are; a crease is where a wave
    crosses zero. Each pixel works out its own slope and how far it is from the crease, so folds and
    seams stay crisp at any size. The surface is near-black, wine red down in the creases, under three
    lights that stay put as the brain turns: one above and to the left, a strip overhead that draws a
    thin highlight along each fold, and embers behind it that catch its edge. The creases glow where
    you know the topics beneath, read per pixel from a 96 × 48 map of heat over every direction
    (`cortex.heatField` / `fillHeat`, about 1 ms to refill), wider and hotter with what you know, dimmer
    and narrower round what is due for review. Light is rationed (most of the surface stays dark), toned
    as one colour and capped at orange, so it never goes yellow; anything that overlaps (flames, sparks)
    takes the brightest rather than adding up. Small flames stand on the hottest seams (instanced quads
    at crease points); a few out-of-focus embers drift round it and a faint haze sits behind it.
    On Today, three labels (`brain/callouts.ts`: the hottest region, the one with most due for review,
    the next frontier topic) stand side by side under the brain, or in rows where there isn't the width,
    each a link to its track on the Map with a leader up to a topic: the best in clear view
    (`marks.leadTo`), or, when the brain hides them all, a dashed one that stops at the brain's edge.
    They're placed for where the brain comes to rest, so they hold still while it moves, in the order
    that crosses no leaders (`calloutSlots`). The brain shows whichever half most of them are about
    (`stage.faceLabels`), from the boot on and the same one on every page, the Map's first view included:
    it turns only when the labels do, never for changing page. The boot keeps step with its checklist through
    `framing.BOOT_AT` (crust forms with *cortex*, seams light with
    *recall*); idle, the side view sways slowly and eases still before the 20 s stop; at a session's
    end the brain turns until what you learned faces you, and a ripple runs out along the seams from
    each topic as it lights, all within 2.5 s. In Ash it keeps
    the **Instrument** look: pin-point
    dust over the surface, left out of the great fissures so they read as dark lines, and brightest
    where it turns away so the edge shows without an outline. Either way, each topic is a mark on the
    surface, on a small cut-out of the background (a disc in its heat ringed by its depth, a segment per
    level of its target lit to the level reached; an open ring when ready to start; a dim dot when not
    started), shrinking with the brain to a speck in a corner. The brain is solid: what is on its far
    side shows when you turn it round, and what isn't started only in the region you point at or pick, or
    where a line leads. The shader draws by the rules in `brain/marks.ts` and a click finds a topic by the
    same ones, so it never picks one you can't see. The phone's still sketch (`BrainSketch`) uses the same
    marks. Its heat is depth times recall:
    `(0.3 + 0.7·edge/5) × mean FSRS retrievability of the levels it's lit by`, so it cools as its
    reviews fall due and lights again after one (easing there, never a jump); started but unmastered is
    kindling (0.12), unstarted is ash. A topic's place comes from its id alone, then a gentle push apart within its
    lobe, so adding one barely moves the rest. One canvas lives for the whole visit (BrainStage in
    Layout). A page with the brain forward (Today, Progress, and their skeletons) leaves it an empty box,
    `BrainRoom`, and it's drawn as large as fits there (`fit.fitIn`): enlarged rather than brought nearer,
    so its shape is the same in a small window and on a big monitor. Elsewhere it's a small dim glyph in
    the corner, left out where it would touch the text (`framing.framingFor`). From one page to the next
    it glides in half a second, round itself and never through (`fit.swing`). All that moves is one list
    of movements (`tweens.ts`) whose clock passes only as frames are drawn, so a page that keeps the
    window busy as it opens holds the brain up rather than have it skip the way. It boots once when the
    app opens onto Today: the surface forms, then lights where you know things, beside a checklist of
    the real systems (1.7 s; any key skips it, the page opens without it if the brain isn't ready in
    1.5 s, and opening onto another page goes straight in). three.js loads only where WebGL
    works, in either theme (the throwaway lab, `frontend/lab.html` on the dev server, draws it on the
    real curriculum with a made-up learner and no API calls): light added to the charcoal in Ember, colour laid on the paper in Ash
    (`BrainScene.look`: normal blending and an `ASH` shader define, so the marks read as rust and
    charcoal; topics are laid on in their own colours in both). It draws one multisampled pass at up to
    2× pixel density, no post-processing, at 30 fps unless the
    camera moves, a still frame after 20 s idle, nothing while hidden. *Sound* (Settings →
    Appearance) adds a quiet crackle on Today (WebAudio, no files).
    The Map holds the brain (`brain/stage.ts`: `claimBrain`), so it turns whole under the pointer
    (main lets the pointer through while it's held). Pointing at a topic draws its lines
    (`brain/fibres.ts`): what it needs and what it unlocks next, each pulled tight over the surface like
    a thread, with pulses running along it. A click, or `/` to find one, keeps them, flies to the topic
    and dims the rest, and a card (the 2D graph's `TopicDetails`, plus recall) docks on the right with a leader to its
    mark, while the brain slides into the part of the window left clear, as near as lets the
    whole chain show there. Regions (tracks, also
    from `?track=`) fly to their lobe and list its topics; pointing at one in the list lights that part of
    the brain with its topics and dims the rest (`scene.spotlight`), and resting there turns the whole
    brain to it. T goes on to the graph and the list (17),
    all there is of the Map without WebGL. "Since last week" scrubs the brain back up to
    seven days: `GET /api/brain/history` lists levels learned, lost and forgotten (inferred by the
    diagnostic, then given up: counted by nothing else) by day, and `brain/replay.ts` rebuilds a
    past day from today's by undoing what came after (depth only; today's recall stays).
    Progress puts the brain forward like Today and replays it, from the day before your first
    level to today (`components/progress/BrainReplay.tsx`, sharing `brain/useReplay.ts` with the
    Map): the date at the brain's foot, what each day lit, the milestones along the track. Rising
    sparks scale with how many topics are hot, so the fire grows with what you know. The phone
    opens Progress on its numbers instead. The phone draws no 3D: its Today has a still SVG sketch
    of the same brain (`brain/BrainSketch.tsx`: the same placed topics seen from the side, over the
    cerebrum's edge in points), reading `GET /api/brain`, which its allowlist permits.

20. **Interview prep** (`engine/interview.py`, `api/interviews.py`, the Interviews page, key 5;
    [INTERVIEWS.md](INTERVIEWS.md) has the profile file format). Drills for real job applications:
    coding, system design and role knowledge (never behavioural), in each company's current style,
    marked and taught like everything else, and counting toward the same topics.
    - **An application** is a company and role, an optional job description, and an editable
      **profile**: rounds, their time and format (can code be run? is AI allowed?), focus topics,
      reported questions with source and date, the bar, and proposals for missing skills (added
      like catch-up topics, to `data/added-topics.yaml`). Profiles are usually written outside
      the app, by a Claude Code session, into `data/interviews/profiles/`, with a starter bank of
      questions. They're imported on start and from the page with no model calls
      (`engine/interview_import.py`): code is still run against its tests. The in-app research
      (`llm/interview_research.py`) is an optional, non-essential button. The CV
      (`learner_documents`) and job descriptions never reach the phone, and never the vault.
    - **Questions** are bank items tied to their application (`items.application_id`), so daily
      and phone sessions never see them (`generate.load_bank`). Each has rubric points with a
      dimension, the topic it's evidence for and a **tier** (1 core, 2 solid, 3 the role's bar).
    - **Drills** are open-ended sessions (`kind` interview, `interview` steps). The next question
      comes from the weakest round first, mixing round types, with a debriefed question first and a
      due re-solve at most every other question (`interview_cards`: each problem's own FSRS
      schedule). Unseen bank questions come first; a slot with none is written ahead
      (`prepare.interview_key`). Each question shows its provenance and a soft timer.
    - **An exchange**: your answer, then up to three follow-ups the interviewer picks from the
      question's candidates (`llm/interview.pick_followup`), then one mark for all of it
      (`grade_interview`, the same point-by-point scoring). The score you see counts tiers up to
      the round's strictness stage, which rises after three right in a row; mastery counts tiers
      1-2 only, on every topic the points touch (the question's own at full weight, the others at
      half), so stricter marking never moves what counts as learned. Hidden tests decide coding's
      correctness (a failing test caps the score at 0.7); Run shows only the visible examples,
      and only if the company's interviews run code. Clarifying questions go to the interviewer
      (`interviewer:` thread, in character, never a hint); tutor hints count as hints. In
      AI-allowed rounds an AI pair (`pair:` thread, the step's **AI assistant** panel, never a hint)
      may write code: its chat is marked (`ai_use`) and the answer counts at half weight. A mock's
      **AI round** (`interview.ai_round` items, practice bank only, never in drills) is a multi-file
      project run with `run_project`: `POST /sessions/{id}/ai-round/run` keeps each test run on the
      step, and `grade_ai_round` (Opus, essential) marks decomposition, steering, verification and
      explanation, capped by the hidden tests; it counts in full on `agt-coding-with-agents` and
      `agt-verification`, half on the problem's topic. Technique is marked once its round's primer has been
      shown. The model answer is always shown; a miss brings the lesson for its weakest topic,
      then a similar question, and the problem comes back later rather than now.
    - **Your past work** is an entry whose profile has `experience: true`: deep dives on what you
      built, labelled "About your work at …". Its knowledge questions, and its design sets when the
      application has a design round, also come up in your applications' drills, in the slot for
      your own work (about every fifth question, CV or not; `interview.experience_steps`). Each
      such step belongs to the past-work entry, so it's marked against that profile and its
      re-solves come back there.
    - **System design** runs as a set of five stages (requirements, estimates, API and data
      model, high-level design, a deep dive with the follow-ups), each marked on its own topic,
      with a Mermaid diagram previewed as you write. ML roles get ML stages.
    - **Key terms** (`engine/key_terms.py`): a design question lists the building blocks it leans
      on (`interview.needs`); each is a term in one shared catalogue (`key_terms` table: id, name,
      card, aliases; general ones from `curriculum/interview/key-terms.yaml`, the rest added by
      profile files) with check questions in any profile (knowledge items with `interview.term`,
      which also carry the profile's note). Got is global: any check of the term marked right. Below the ladder's top rung, a unit's terms not yet got (no check
      marked right) are checked first, the card above each check, instead of the unit; the unit
      waits while those checks are queued (`unit_steps` returns nothing, and `pick_next` writes
      nothing meanwhile), and goes ahead with the cards beside it once no check is left to ask.
      A missed check is re-asked with another of the term's checks, not taught with a lesson.
      At rung 1 a section of the application's own design question comes before practice ones.
    - **The rest of the app**: Today suggests a drill for each active application. An active,
      checked application steers daily learning: its focus topics join your goals, and topics on
      the exclusion list you haven't started aren't begun, unless one is on the way to a focus
      topic. Each application shows readiness per round (half recent marks at their strictness,
      half the focus topics' depth; no score before your first answer), its history, debriefs, and its topics lit on the brain
      behind the page. The vault gets one note per application in `Interviews/`.

21. **Codebases** (`engine/codebase.py`, `api/codebases.py`, the Codebases page, key 9;
    [CODEBASES.md](CODEBASES.md) has the file format). Point the tutor at a repo, read why it's built
    the way it is, and learn it like anything else: the concepts it uses, then the code itself.
    - **Reading path** (`curriculum/reading-path.yaml`, `engine/reading_path.py`, the top of the Codebases
      page). Eight chapters of [500 Lines or Less](https://github.com/aosabook/500lines), each a folder,
      mapped to curriculum topics, about two or three weeks, then one real repository chosen later.
      The page shows which chapter is next and the `/codebase-profile reading <id>` command. A chapter
      is studied as Breakdown, Concepts, mastery, Navigate, Defend and Critique. The import refuses
      git history and change tasks (`reading_path.problems`): the code is 2015 Python, with no test
      env on 3.13. It shares the codebases' lobe once imported, like any other repo.
    - **Written outside the app.** A Claude Code run (the `codebase-profile` skill) reads the repo at
      one commit and writes `data/repos/<slug>/`: the breakdown (overview, architecture with a reading
      order, flows, a decision log, risks and a review checklist), its own track of topics, and a bank
      of lessons and questions. The import (`engine/repo_import.py`) makes no model calls and checks
      every reference to the code with `git show <commit>:<path>`: files, folders, line ranges, symbols,
      and a quoted snippet's exact text (filled in from the file, so a quote can't drift). A new commit
      retires questions whose quoted code changed. Only what passed reaches the curriculum
      (`imported-track.yaml`, loaded with the learner's added topics).
    - **Honest reasons.** Every decision says where its reason came from: documented (a doc or
      comment), from history (a commit or PR) or inferred. An inferred one can't be multiple choice: it's
      asked as "the most likely reason", marked on a plausible one.
    - **Modes** (any mix): Breakdown, Concepts, Codebase mastery, Navigate & change, Code review,
      Git history, Own every line, Defend the design, Critique & redesign. They set how deep its topics go (L3 to L5,
      `codebase.MODE_TARGET`), capped by a topic's `max_level`, and which questions are served: each
      question has a mode, and a non-mastery one comes only while its mode is on (`codebase.eligible`).
    - **Navigate and review** have kinds of their own, built from the code at import: **impact** ("what
      breaks if…", the files that name the symbol found with `git grep` and put in the model answer),
      **planted_bug** (real lines with one changed: the line is mechanical and half the marks, what it
      breaks the rest) and **review_diff** from a change to real lines, or the capstone: a real merged
      PR's diff between two commits, marked against what its reviewers actually raised.
    - **Change tasks** (`change`): a feature, bug fix or refactor on the real files. In a session you
      tell the interviewer your plan and answer their follow-up (`codebase.plan_follow_up`, picked
      from the task's own), then edit the files. `runner/repo_runner.py` runs the repo's own tests
      and the task's hidden checks on your files: `prepare` (only when you press Prepare test env)
      checks the commit out under `data/repos/<slug>/env/` and runs its setup with network; each
      `run` resets that checkout, writes your files, takes the diff, adds the checks and runs the
      command under `sandbox-exec` with no network and writes kept inside `env/`. Marked on the
      rubric (`grade.grade_change`) with the test result as context; failing tests cap it at
      `CHANGE_FAILED_CAP`.
    - **History**: the profile's `history` groups every commit up to the pinned one into eras, each
      saying what it did and why; the import checks each sha is in that history and takes its date,
      subject and files from git (`repo_import.build_history`), and warns about commits left out.
      Its questions (`commit_why`, `revert_impact`, `evolution`) show the real commit's diff or a
      timeline of several, and are stored as the written kinds they're marked as (short, scenario)
      with `data["history"]` beside.
    - **Defend and critique**: from L4 a written question with follow-ups becomes an interviewer
      exchange in the repo's session (`codebase.as_exchange`, run by `engine/interview.py` with no
      application). Own every line questions (code you built with AI help, explained as its author)
      are words about quoted code or a decision, and become exchanges from L3
      (`codebase.exchange_from`). A repo of your own can be linked to an interview past-work entry,
      and its Defend and Own every line exchanges then come up in application drills
      (`interview.experience_steps`).
    - **Interview prep** (`engine/codebase_prep.py`, kept in `repo.state["prep"]`): task types
      (feature, bugfix, refactor, review, defend, authorship, history, navigate; `task_of` maps a
      question by its mode, or a change task by its `task`) switch on their modes; readiness per type
      is the mean latest mark with unanswered as 0; coverage maps the breakdown's modules, flows,
      decisions and eras to topics (`module`, track.yaml `covers`) and questions. A prep session
      (kind `codebase`, `prep: true`) presets each step's `item_id`, weakest type first, at most one
      rung above the topic's edge; with nothing ready it is `codebase.plan_session`. Its skeptical
      interviewer is `prompts.FOLLOWUP_PICKER_SKEPTICAL` / `INTERVIEW_GRADER_SKEPTICAL`, separate
      constants so the others' cache prefixes are unchanged (`codebase_prep.skeptical_for`).
    - **Timed mocks** (`engine/codebase_mock.py`, `POST /codebases/{slug}/mock`): a codebase session
      with `state["mock"]` (length, deadline, dropped tasks): orient (locate, trace), one preset item
      per chosen task, a defend exchange, each step with a minute `budget`. `session.current` ends it
      once the deadline passes (the step on screen can still be answered); `_progress` adds its clock
      and hides looking back; the answer endpoint passes replies through `codebase_mock.hold`
      (recorded, mark withheld; follow-ups pass); `session.end` puts `codebase_mock.debrief` in the
      summary, unreached questions counting 0.
    - **Write more** (`llm/codebase_topup.py`, `POST /codebases/{slug}/topup`, purpose
      `codebase_topup`, non-essential): a few questions for a topic level or a task type (its topic
      chosen by `target`), written from that topic's code with line numbers; each goes through
      `repo_import.build_item` before it's appended to `bank/app-topups.yaml` and the folder is
      re-imported. Change tasks, lessons and PR capstones stay with the skill.
    - **Folding in**: `repo.track` puts a repo's breakdown and bank on a curriculum track that already
      exists, keeping its topics and your mastery. This app's own repo is folded into the `codebase`
      track ("Reading this tutor's code"), so that track's questions now include ones checked against
      its real code, and the app keeps writing the rest.
    - **Learning it.** An active repo's concepts join your goals (`interview.steering`), so daily
      sessions teach them. Its own topics require those concepts, sit on the Map and in the brain's
      Codebases region (the `codebase` lobe, one cluster per repo: every lobe already has a track), and
      are learned only in its sessions (kind `codebase`: due reviews, then its next open topics in
      reading order, or the concepts in the way). Their reviews come up in daily sessions too; never on
      the phone. Nothing is written in the app: an empty bank skips the step and the page asks for a
      top-up. Two kinds are codebase-only and marked mechanically: **locate** (where: a file, or
      file:function; the right file alone is partly right) and **trace** (a flow's steps in the code's
      order). Answers also count, at full weight, on the curriculum topics their rubric points (or the
      question) name (`codebase.concept_evidence`). A diagnostic over just its concepts skips what you
      know (`diagnostic.new_state(topics=...)`).
    - **Private repos** (`db/private.py`): the Mac's database is the shared Postgres, so a private
      repo's breakdown, question and lesson text, answers, feedback, chats and notes are stripped from
      every flush into `data/repos/<slug>/private.db` and filled back in on load (`set_committed_value`,
      so filling in never counts as a change). The vault's `Codebases/<name>.md` and topic notes keep
      structure and reasoning only.

## Subjects

Everything above tracks: what's being learned. Software engineering was the only subject until the
app taught any; the engine (mastery, frontier, FSRS, sessions) never knew, because it works on a
graph of topics. What changed is where the graph comes from, how prompts are worded, and which
question kinds and pages a subject gets. Learner's view: [SUBJECTS.md](SUBJECTS.md); file format:
[curriculum/README.md](../curriculum/README.md#subjects).

- **Where subjects live.** `curriculum/` itself is the subject `swe` (`curriculum/subject.yaml`, so
  no file moved), built-in others are `curriculum/subjects/<id>/`, the learner's are
  `data/subjects/<id>/` (`curriculum/subjects.py` `subject_dirs`). `loader.read_tracks` walks them
  all and stamps each track's `subject_id`; `sync_to_db` writes the `subjects` table (`data` keeps
  the subject.yaml, so the phone can rebuild a subject added on the Mac). Ids and topic names are
  unique across subjects: names become Obsidian notes.
- **Which are studied.** The `active_subjects` setting. `load_graph` marks other subjects' tracks
  `idle`; `Graph.active` keeps them out of the frontier, sessions, reviews and the phone, and
  `Graph.shown()` drops them from pages, the dashboard and the vault (their notes are left alone,
  never retired). Progress in an idle subject is kept: switching it back on resumes it.
- **Each subject its own space (the scope seam).** A device is in one subject at a time. The
  frontend keeps it in localStorage (`subjectStore.ts`, key `tutor.subject`) and sends it on every
  request as `X-Tutor-Subject`; `scope.SubjectScope` (plain ASGI middleware, so the value reaches
  thread-pool endpoints and background tasks) puts it in a context variable. `load_graph` reads it
  (`scope.requested()`, or `subject=` explicitly) and idles every other subject's tracks too, so all
  that's built on the graph (frontier, sessions, pages, brain, vault, the phone) sees one subject
  with no code of its own. `scope.current(db)` is the checked value (None for a subject not studied,
  or no header: background work and old pages, which see every studied subject as before), looked up
  only if the request hasn't loaded the graph, which settles it (`scope.check`);
  `scope.use(subject)` runs code as if in one.
  - Sessions and Claude calls record their subject (`study_sessions.subject_id`,
    `llm_calls.subject_id`, server default `swe`), so one daily session can stay open per subject
    and stats and spend count per subject with a filter, never a join or a loop.
  - Answers, progress events and notes only have a topic. A read of them that bypasses the graph is
    narrowed by it: `stats.light_answers` for answers, `stats.in_subject` for anything else. So
    Progress, its replay and Memory and calibration are one subject's. (`engine/history.py` repairs
    every subject's events at start-up: it isn't a page, and has no scope.)
  - Settings in `settings_store.PER_SUBJECT` (About you, weekly target, depth plan, accent,
    `subject_budget_usd`, `onboarded`) are the request's subject's own: software engineering's are the
    plain rows, others' live in `subject_settings`. `get_setting`/`set_setting` pick by scope (or
    `subject=`). Shared id lists (goals, shelved tracks, parked topics) stay one list each, filtered
    by whoever reads them.
  - `client.budget_status` checks the overall budget and the subject's own limit; non-essential work
    stops at either.
  - `GET /subjects` gives each subject's `due` count and `accent` for the switcher
    (`SubjectSwitcher.tsx`, in the Mac header and above the phone's tabs); switching resets the query
    cache and opens Today. `SubjectKeeper` sets `data-accent` on the page, and puts a new device in
    your first subject once it has the list. What the device asked for before that was for every
    subject, so it resets that too: invalidating would keep an answer still on its way. Only your
    first choice ever, with nothing on before it, leaves the page up and asks again.
- **Time share.** `subject_weights` (0.5, 1 or 2 per subject) still multiplies a topic's frontier
  priority (`Graph.weight_of`), but only where a graph spans subjects (no scope); its control is
  gone, since sessions are in one subject.
- **Prompts.** System prompts say `{FIELD}`, `{EXPLAIN}` and `{DEPTH_LADDER}` where the subject's
  wording goes; `llm/client.py` fills them from the topic's subject when a call passes `topic=`
  (`prompts.with_learner`, `subjects.fills`), and logs its cost under that subject. With no topic both
  come from the request, and outside one there's none: the call is worded as software engineering's and
  counts for no subject. So a call about a topic names it, and `tests/test_call_subjects.py` lists the
  ones that name none. One fixed prefix per subject keeps prompt caching
  working, and software engineering's filled text is byte-identical to the wording before subjects
  (`tests/test_subjects.py`). Interview, LeetCode, project, codebase and code-review prompts stay
  software engineering's own.
- **Nothing is on until chosen.** `active_subjects` defaults to `[]` (a migration gave installs already
  in use `["swe"]`). `subjects.features(db)` / `useFeatures()` decide which pages, cards and endpoints a
  subject has, and `engine/switch_on.py` loads LeetCode and interview content and writes the vault notes
  only for subjects that are on. `tests/test_fresh_install.py` scans every other ready-made subject for
  software engineering's words.
- **Problems subjects** (`style: problems`, `subjects.problem_tracks()`: maths, physics) use
  `generate.PROBLEM_KINDS` or `PROOF_KINDS` (`practice: proofs`), never code, with their rules
  (`PROBLEMS_..._RULES`) in the request. `subjects.is_maths(track)` decides notation, the maths keyboard
  and the phone's rules, and reaches the frontend as `topic.maths`.
- **A learner's own subject wins** over a ready-made one an update brings later: `subject_dirs` leaves
  ours out when the id matches, and `loader._make_way` renames our topics where a name does.
- **Theory subjects** (`style: theory`, `subjects.theory_tracks()`) have nothing to run. Their
  questions use `generate.THEORY_KINDS` (apply-to-a-case from L1, `critique` at L4, `argue` at L5;
  `numeric` too where a track says `practice: numbers`), and their rules (`THEORY_ITEM_RULES`,
  `NUMBERS_RULES`, `THEORY_LESSON_RULES`) go in the request, never the system prompt, so the cached
  prefix doesn't change. Each subject's `misconceptions.yaml` (`curriculum/misbeliefs.py`) feeds
  lessons (they open by refuting one) and question writers (distractors, `two_tier` reasons).
  Theory lessons carry `findings`, each with how well it holds up. Why: [research/theory-learning.md](research/theory-learning.md).
- **Pages by feature.** A subject's `features` (interviews, codebases, projects, leetcode, labs:
  only software engineering has any) reach the frontend through `/status` `features`
  (`subjects.features`), which hides the pages and tabs no active subject has. Software
  engineering's coding, build and LeetCode steps check its tracks aren't idle.
- **Adding a subject.** `llm/subject_builder.py` (purpose `subject_builder`, Opus) drafts one in a
  single structured call from what, why, what you know and how deep, as a long job (`engine/jobs.py`); the
  draft is files in `data/subject-drafts/<slug>/` with a `status.json` the page polls. It's tidied
  by rule (ids into the subject's prefix, links to missing topics dropped, names that clash with
  another subject's renamed), checked by `curriculum/check.check_subject`, sent back to Claude once
  if a problem remains, then repaired by rule (prerequisites kept only on earlier topics). The
  learner trims it (`PATCH /subjects/drafts/<slug>`) and adds it: the folder moves to
  `data/subjects/`, the curriculum re-syncs and the subject is switched on. The `subject-profile`
  skill writes the same files from Claude Code and runs the same check.

## The shell sandbox

`runner/shell_runner.py` runs shell answers in a fresh temporary folder with `HOME` pointed at
it, a 10-second timeout and the same resource limits as Python answers. On macOS,
`sandbox-exec` also denies all network access and any write outside that folder.

Python tests (`code_runner.run_tests`, `run_project`) run with the network off too: `sandbox-exec`
on macOS (writes kept inside the run's folder, `TMPDIR` among them), and on every OS a pytest plugin
(`NETWORK_GUARD`) that refuses connections and name lookups beyond this machine.

JavaScript (`runner/node_runner.py`) runs under Node's permission model: it can read only the
run's folder, never writes (tests write one report file), and has no network, child processes or
workers. On macOS it also runs inside the same `sandbox-exec` profile. Tests are a `node:test` file,
run in-process by a small harness that writes a JUnit report.

Every runner (Python, JavaScript, shell, a codebase's tests) starts its command through `runner/proc.py`,
which ends everything the command started when it times out, not just the command itself. On Mac
and Linux the CPU and memory limits are rlimits, and the command gets its own process group, which
is killed. On Windows the command starts suspended inside a Job Object that holds the limits and
everything it starts, and ending the job ends them all. Windows and Linux have no `sandbox-exec`, so
there only the folder, the timeout and the limits apply. The bash is the one on PATH, or Git Bash on
Windows (`runner/bash.py`, never WSL's `System32\bash.exe`). With no bash at all, `generate.kinds_for`
leaves shell questions out. Shell
questions have a setup script (the starting files), your commands, and a check script whose exit
status grades them; *Try it* runs your commands without submitting (`POST /api/shell/run`).

## The SQL lab

A topic's `lab: sql` (`Topic.lab`, from the curriculum) makes `sql` its main question kind at L1-L3
(`generate.kinds_for`): one SQLite query on the question's own small tables, marked on its result.
`runner/sql_runner.py` builds the tables in memory in a fresh `python -I` child (the same limits,
and `sandbox-exec` on macOS with no network and no writes at all), then runs your query read-only:
`PRAGMA query_only` and an authorizer that lets it read and nothing else (no ATTACH, PRAGMA, VACUUM
INTO, extensions or random()), with caps on SQLite's work and the rows returned. When a question is
written, its reference query is run twice and its result stored as the answer; a reference that
can't define one answer (LIMIT without ORDER BY, the current date, random(), no rows) drops the
question. Marking compares values, not column names, and order only when the reference sorts at
the top level. *Run it* tries a query without submitting (`POST /api/sql/run`). Practice -> Labs
(`GET /api/labs`, `POST /api/sessions/lab`, `session.start_lab`) practises the lab's learned topics
with these questions (steps carry `kinds` and `lab`), then teaches the next lab topic you can start.
Reviews, diagnostics and test-outs stay quick (no SQL), and the phone never asks one.

The **git lab** (`lab: git`) uses shell tasks: the writer gets git rules in the request
(`generate._lab_request`: fixed commit dates, `git bisect run`, `--autosquash` with
GIT_SEQUENCE_EDITOR, never an editor or `add -p`), the shell runner sets git up for no one at the
keyboard (no pager, editor or prompts, `main` by default), and a task's feedback shows the
repository afterwards (`git log --graph`, `git status`). The **debugging and incidents lab**
(`lab: debug`) asks code topics the `debug` kind: a small package (`data["files"]`) with a failing
pytest file, whose real failure is captured when it's written (`expected_output`, shown as the
traceback) and whose fix (`reference_files`) must make it pass. `code_runner.run_project` runs it
(relative paths only). An answer is your edits to the package's own files plus the root cause:
the tests decide 70% and Claude marks the root cause against its rubric for the rest
(`grade.DEBUG_TESTS_SHARE`), so failing tests are never right. Incident topics get log forensics
as shell tasks and blameless postmortems as design questions (`LOG_RULES`, `POSTMORTEM_RULES`).

The **security lab** (`lab: security`, seven of the security track's eleven topics) asks `fix` (one
file, from L2) and `debug` (a small package, from L3) questions that are an attack to stop. Their
tests are of two sorts: functional tests, and exploit tests (`test_exploit_...`) that each try an
attack and pass once it fails. A question is kept only if the starting code passes every
functional test and fails an exploit test, and the fix passes them all
(`generate.exploit_problem`, switched on in `store_items` for the lab's topics). The writer's rules
(`SECURITY_RULES`) keep everything offline: SQL in memory, files under `tmp_path`, a URL fetcher
given a fake fetch function, a fake model that obeys injected text. A fix the attack still gets
through is never even partly right (`grade.EXPLOIT_OPEN_CAP`), and feedback says whether it was
blocked (`exploit`). The payload says a question is one (`security`), never its tests.

The **machine-learning track** (`ml`, `curriculum/tracks/12a-ml.yaml`) holds the models. Four topics
moved off MLOps with their ids kept (`ml-fundamentals`, `ml-pytorch`, `ml-evaluation`,
`ml-distributed-training`), so mastery stays. L2-L3 are NumPy from scratch; `lab: torch` (PyTorch
basics and PyTorch in practice) asks for real `torch` code only when the `ml` extra is installed
(`capabilities.torch_installed`), and numbers otherwise. Distributed training is numbers and
one-process simulations (`ML_DISTRIBUTED_RULES`): no workers, no `torch.distributed`. The track
shares MLOps's lobe (`sharedRegion`, `frontend/src/brain/regions.ts`), since every lobe is taken.

## Talking to Claude

`llm/client.py` is the only place that calls the Anthropic SDK. Each call names a *purpose*
(e.g. `grade_deep`), which picks the model (Settings → How the tutor works) and effort level. Every call's
tokens and cost go into `llm_calls`, which powers Settings → Spending and the monthly budget.

**On the learner's Claude subscription** (`claude_backend: "subscription"`, Mac only): the same
`structured`/`text`/`stream` calls run the `claude` command instead (`llm/claude_code.py`):
print mode with the purpose's model and effort, the app's system prompt from a file, no tools,
settings, hooks or MCP servers, an empty temp folder, and no API key in the child's environment
(it would bill the API). Structured replies use `--json-schema` and come back validated against
the same Pydantic model; a conversation is sent as one transcript; streams read `stream-json`
text deltas. Two run at once. Calls are logged with their tokens at $0, so the budget doesn't
apply. A usage limit (HTTP 429) stops subscription calls for 15 minutes; then, and when Claude
Code is signed out, `subscription_fallback` uses the API if there's a key, else raises
`RateLimited`/`SubscriptionUnavailable` and the writers pause. Calls with server tools (web
search) stay on the API, whose result blocks their callers read, and the Mac's overnight batch
isn't sent (the phone's still is).

**Long jobs** (`engine/jobs.py`, `GET /api/jobs`, Mac only). Curriculum and interview research, a milestone's
review, a lesson to build, project ideas and a subject's draft take a minute or more, so `jobs.start`
gives each a thread of its own and its request returns at once. What came of one is a small file in
`data/jobs/`, one for each thing a job can be about, until you've seen it (or used it, for research, whose
result is kept nowhere else). Pressing again joins the one running, so nothing is paid for twice, and a
file still saying "running" after a restart was cut short and says so. The list never reads the database:
the header asks for it every second while one runs. A job commits before it asks Claude, since a
transaction left open for a minute would hold up every answer given meanwhile.

Question kinds by track and level are in `generate.kinds_for`. Maths is quizzed by doing, never
by prose: numbers and expressions to produce (checked with sympy, `runner/numeric.py`; the
chain rule is tested by differentiating compositions and backpropagating through small graphs),
*find the wrong step* multiple choice, **two_tier** "which and why" questions (pick the answer,
then the reason; wrong reasons are written as misconceptions, so a right answer for a wrong
reason is partly right and names the misconception: two-tier diagnostic tests, Treagust 1988),
and numpy code at L3. Conceptual knowledge needn't be verbalisable (Rittle-Johnson & Schneider,
2015), and the old prose answers measured writing: they took much longer than multiple choice
and were right much less often. Past ones are `discounted` (kept, but not
evidence anywhere) and their questions retired (`engine/rescore.py`). Rubric points marked
optional never count, and the grader credits a point the working shows even if unstated. The
tooling track uses real shell
tasks; Python adds **modify** (change working code to a new spec) and **fix** (one planted bug,
with the failing test); engineering tracks add **review_diff** (find the problems in a short
diff) and back-of-the-envelope estimates; **design** questions are a one-page design doc or a
post-mortem. Code is marked by the share of its tests that pass, but a failing test keeps it below
right (`grade.FAILED_TEST_CAP`), as it does an agent's code written from your spec. Lessons' worked
steps carry subgoal labels ("Set up the accumulator"; Margulieux et al.).

Generated questions are checked mechanically before you see them (`llm/generate.py`):
"predict the output" answers are replaced by the program's real output (Python, or bash run in
the shell sandbox), coding exercises are dropped unless the reference solution passes its own
tests (and, for modify and fix, the starting code fails them), shell tasks unless the reference
commands pass the check script and the untouched folder doesn't, and multiple-choice options are
shuffled (the writer put the right answer first 68% of the time), with questions dropped whose
explanation names options by position or whose answer is far longer than the rest. Written
answers are graded rubric point by rubric point (met / partly / not), and the score is worked out
from those (`grade.rubric_score`); an answer that also states a misconception can't count as
right. A misconception is a wrong belief the answer states or relies on; something left out is a
missing point, never a misconception, and every rubric point is something the question asks for
(one point per item when it asks to name several). The first grading audit (2026-11) found
most marking fair, and these two rules behind most of what wasn't. The marker first
writes down what part of each point the question asks for (`schemas.AskedPoint`) and judges only that; a
point it doesn't ask for at all isn't marked. (Told only to ignore unasked demands, it still marked them down.)
A near miss (0.6 up to 0.8) is marked again at the deeper setting, by a marker that isn't told it's the second
or what the first gave, and the mark is the average (`grade.second_mark`; both are kept in `feedback.marks`). What's
shown is the higher mark's reading when the average is right, else the lower's; if the second call fails, the
first mark stands. `session._submit` asks for it, so mock interviews, lesson help, questions before a lesson and
answers marked in parts (`grade.IN_PARTS`) are marked once. It was tested first (2026-12-22), on past near
misses read blind: the average agreed with a careful reading more often than the first mark did, and few of the
answers it passed weren't right.
"Predict the output" answers are compared value by value (`runner/outputs.py`), the worst line
setting the mark: layout only (spacing, quote style, a set's order) 0.9; a slip (1 for 1.0, a
bracket, a comma, a space in text) 0.75, partly right; a wrong value the share of lines right, at
most 0.55, so it stays a miss and is re-tested. Spaces inside quotes are part of the value.

The review scheduler (FSRS) logs every review (`review_logs`). With the optional optimizer
installed (`uv sync --extra ml`, PyTorch; `fit` is the same extra) and 512 reviews it can learn from (each a day or more
after that level's previous one: fewer, and py-fsrs returns its defaults, which are never saved as
fitted), it fits its parameters to your own memory on start (`scheduler.fit_parameters`).
Progress shows the overdue backlog (`stats.retention`), how long until every target at your
recent pace and at your weekly target (`engine/forecast.py`), and a daily calendar reminder is
served as `GET /api/reminder.ics` (Plan → Rhythm): it works with the app closed. A passed review of a level also counts for the
levels below it, and a topic is reviewed once per session, at its highest due level.

## Data ownership

- **SQLite** (`data/tutor.db`) is the source of truth for everything measured.
- **The vault** is a projection. The tutor only rewrites text between
  `<!-- tutor:start … -->` / `<!-- tutor:end … -->` markers; everything else, including each
  note's *My notes* section and tags you add, is yours. The tutor reads *My notes* when writing
  your lessons.
- When a note layout changes, bump `VAULT_VERSION` in `vault/writer.py`: the app re-syncs the
  vault on start, and each older note is rebuilt once from the new template, keeping everything
  you wrote in it (`writer.rebuild`).
- A topic renamed in the curriculum takes its note along (`Vault.adopt`). A full sync
  (`notes.sync_all`) moves notes for topics, lessons, concepts and tracks the curriculum no longer
  has into Obsidian's trash, `.trash/` (`notes.retire_stale_notes`, `Vault.retire`); one you wrote
  in or tagged stays put.
- **Half-written answers** stay in the browser (`frontend/src/drafts.ts`), never the database:
  each belongs to one session step's question (and interview turn), is filled back in when you
  return, and goes when you submit or skip it, when its session ends, or after 30 days untouched.
  Each device keeps its own, and a private repo's answers never leave the machine.

## The vault

Notes are written to be *used*, not just stored, following the learning research:

| Research finding | What the vault does |
|---|---|
| Practice testing is among the most effective study techniques; rereading, highlighting and summarising are among the least (Dunlosky et al., 2013). Retrieval beats concept mapping (Karpicke & Blunt, 2011). | Each topic note's **Practice questions** are self-tests: the question (with its options) is visible and the answer is folded in a callout. |
| Errors followed by corrective feedback are learned well, and confident errors best (hypercorrection; Metcalfe, 2017). | **Mistakes** lists every wrong answer with your answer, the right one and why, confident mistakes first, plus patterns of misconceptions. A mistake moves to *Fixed* once that topic's level is answered right. |
| Explaining in your own words improves understanding (self-explanation, g = 0.55; Bisra et al., 2018). | Lessons fold the *why* of each worked step, and spaced short, scenario and design questions ask targeted why and how; the effect comes from prompting while studying, not from an essay afterwards. **My explanation** keeps any earlier write-up on the topic note. |
| Monitoring progress, and recording it, helps people reach goals (Harkin et al., 2016). | The **dashboard**: streak, active study time, accuracy, what to continue, reviews due, mistakes, tracks by depth reached, and a calendar of the last 26 weeks' study time (`vault/heatmap.py`, an SVG it embeds, lit on the ember ramp). |

Seeing it as a whole: Obsidian's graph of over 200 topics, about 85 concepts and their ~1,000 links is a
hairball when everything is shown at once. So `vault/obsidian.py` sets the graph up once (per
`SETUP_VERSION`, merged with your own settings, and again when your subjects change): it opens on
the first subject's filtered *knowledge map* (topics around their track's hub, coloured by mastery
on the app's ember ramp, dim ash to bright orange, never yellow; orphans, empty links, and the
interview and codebase notes that link dozens of topics across tracks hidden). Each subject has
its own views, searched within its folder (`obsidian.views`: Knowledge map, What I know, Needs work,
Concept web), and *Everything* spans them; the *Personal Tutor* bookmark group switches between
them (`setup_subjects`, run with the Home note and on start), and a CSS snippet makes link lines faint. With the Extended Graph community plugin
installed, those views become its states instead, and links are typed by the property they're in
(`prerequisites`, `track`, `concepts`, `topic`), so the map shows only prerequisite and track
links; node shapes mark tracks, concepts, lessons, logs, interviews and codebases (`obsidian.setup_extended_graph`).
It also draws Iconic's icon in each node in the node's colour, sizes nodes by the `graph_size`
property (topics by `unlocks`, how many topics build on them, `notes.topic_graph_size`; tracks
biggest), points the map's arrows from prerequisite to topic, and adds legends that filter by
`status` and by `track/*` tag with a click (they filter only: no arcs). Each note's local graph gets
the same links, shapes, icons and arrows; you pin it to the sidebar yourself (the tutor never
writes `workspace.json`). For a tidy overview, `Curriculum
map.canvas` is a generated Obsidian canvas: one box per track, topics in columns by prerequisite
depth, coloured by status.

**Kept short enough to use.** A topic note shows your open mistakes (at most 6, confident ones
first) and 3 recent questions as self-tests, your answer and feedback trimmed and folded; earlier
tries are one line, and hint chats stay in the app. Misconceptions are listed only until that
level is answered right (then struck through under *Put right*), with rewordings of the same
belief merged (`notes.current_misconceptions`). The topic's lesson takeaways are collected under
*Key takeaways*. Mistakes.md shows the 15 most important open mistakes, grouped by topic; fixed
ones are counted per topic. Lessons link to the level before and after and end with their check
questions, and may hold a small Mermaid diagram (rendered by Obsidian and by the app,
`MermaidDiagram.tsx`; Mayer's multimedia principle). A code block's explanation is a folded
*What this code does* callout under it.

**Bases** (built into Obsidian, `vault/bases.py`): topic notes carry `last_studied`,
`next_review`, `open_mistakes`, `right_recent`, `order`, `unlocks` and `aliases`; lesson notes `track` and
`skills`. `Study.base` has views *Continue*, *Due for review*, *Needs work*, *By track*, a
*Board* and *This track* (embedded in each track note, where `this` is the track); the dashboard
embeds *Continue*. `Lessons.base` lists lessons; `This topic.base` is for the right sidebar.
Setup also points Obsidian's daily notes at the first subject's `Sessions/` (its daily-note button
opens the study log), declares the property types and bookmarks the bases.

**A folder per subject** (`VAULT_VERSION` 18). Each subject is its own space, so it has a top-level
folder named for it (`notes.subject_folder`) holding its `Topics/`, `Lessons/`, `Concepts/`,
`Tracks/` and `Sessions/`, its own `00 Dashboard`, `Mistakes`, `Resources`, curriculum map and
`Study`/`Lessons` bases; projects, interviews and codebases are software engineering's. A note
follows its topic's track's `subject_id` (concepts carry the subject they're read from). The notes
every subject has one of are written per subject by `notes._each_subject`: for the graph's subject,
or each subject in turn when a graph spans several. `00 Home.md` at the root links the dashboards
and is where Obsidian opens; the bookmarks have a group per subject (`obsidian.setup_subjects`).
Names stay unique across subjects, so plain `[[links]]` resolve; per-subject notes are linked by
path. `vault/layout.py` moves a vault from before (folders at the root) once: each note by the id in
its frontmatter, links that named an old path pointed at the new one, with a vault commit after.

**Looks** (`SETUP_VERSION` 3). A second snippet, `swe-tutor-notes.css`, styles notes by the
`cssclasses` the tutor writes (`swe-topic`, `swe-status-*`, `swe-lesson`, `swe-dashboard`, ...;
your own classes are kept beside them): a status stripe beside each topic's title in its status
icon's colours, aligned numbers and bars, full-width dashboard tables, centred diagrams. Notes named for
what they hold have no H1 (Obsidian already shows the file name); lessons, the dashboard and logs
keep theirs and hide the file name. Topics with open mistakes are tagged `#needs-work`, the graph's
*Needs work* view. The vault opens on the dashboard (`app.json` `openBehavior`, unless you chose
another file). Optional community add-ons are set up when installed, once per version and
after your own settings: **Iconic** (`setup_iconic`): icon rules by folder and, for topics, by the
`status` property, in the status icons' colours; **Minimal Theme Settings** (`setup_minimal`): the
active file in the accent colour (the Minimal theme itself is chosen in Obsidian); **Breadcrumbs**
v4 (`setup_breadcrumbs`, once it has written its own settings): `prerequisites` and `track` as
"up" fields, so each topic's trail runs from its track through what it builds on, and `leads to`
implied from them (not `unlocks`, the count topic notes carry, which it would read as links).

No community plugins are needed. Flashcard plugins (Spaced Repetition and the like) are left out
on purpose: their reviews would run on a second schedule the tutor can't see, so they'd neither
count toward mastery nor stop the tutor scheduling the same review.

Note types (`vault/notes.py`): the dashboard, topics, lessons, core concepts
(`curriculum/concepts.yaml`, the cross-cutting ideas that connect topics in the graph), tracks,
daily study logs, mistakes, resources and projects. Generic text (template level descriptions,
empty sections) is left out. The status stripes and icons (🟢 🟡 🔴 ⚪) keep traffic-light colours in
notes; the graph shows the same statuses on the ember ramp. Study time is the time the session page was open and in use (`StudySession.active_seconds`,
reported by `useStudyClock.ts`: it stops two minutes after your last key, click, scroll or mouse
move); sessions from before it count activity, with gaps over 15 minutes counted as breaks
(`stats.session_minutes`).

## Changing things

- New topics: edit the YAML (see `curriculum/README.md`) or use curriculum research in Plan.
  `tests/test_curriculum.py` validates tracks and concepts.
- Schema changes: edit `db/models.py`, then `uv run alembic revision --autogenerate -m "..."`.
  Migrations run automatically on the Mac's start. They only add things (the phone may run a
  commit behind or ahead), and the new head goes in `db/schema_head.py` (a test checks).
- Prompts: `llm/prompts.py`. Keep them stable - they are the prompt-cache prefix.
- A new question kind: `generate.kinds_for` (which tracks and levels get it), a grader in
  `llm/grade.py`, its rules in `prompts.ITEM_RULES`, and `labels.kindLabel` plus a step test in
  the frontend.
- A new page: a file in `frontend/src/pages/`, its route in `main.tsx` (`lazy={page(…)}`), its place in `components/nav.ts`
  (`NAV` if it belongs in the rail, `TAB_PAGES` for a tab, so ⌘K finds it, else a line in `PLACES`), and a page
  test beside it.
