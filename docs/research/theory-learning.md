# Learning theory-heavy subjects: what the research says, and what the app does

Software engineering can be checked by running things. Subjects like psychology can't: understanding
shows up as using ideas on new cases and judging evidence. This note summarises the learning research
behind the app's theory subjects (`style: theory`, curriculum/README.md "Subjects") and where each
finding lives in the code. It's a summary for maintainers, not a literature review.

| Finding | Evidence | What the app does |
|---|---|---|
| Practice testing and spaced practice are the most useful study techniques; rereading, highlighting and summarising help little. | Dunlosky, Rawson, Marsh, Nathan & Willingham (2013), *Psychological Science in the Public Interest* 14(1) | The core loop for every subject: questions first, FSRS spacing (`engine/scheduler.py`). Lessons are short and end in questions. |
| **Successive relearning**: recall until right, then again in later sessions. In an intro-psychology course it gave much better retention weeks later. | Rawson, Dunlosky & Sciartelli (2013), *Educational Psychology Review* 25 | Already built: a missed question returns in the same session (`session._queue_retest`, capped), then in later sessions, then FSRS takes over. |
| Quizzing on application transfers to application; fact-only quizzing mostly doesn't. Mixed quizzing helps both. | Agarwal (2019), *Journal of Educational Psychology* 111(2); Pan & Rickard (2018), *Psychological Bulletin* 144(7) | Theory questions apply ideas to new cases from L1 (`generate.THEORY_ITEM_RULES`), not only after recall is mastered. |
| **Refutation texts** (state the misconception, say it's wrong, explain why) change beliefs more than plain explanation. Revision needs the wrong and right ideas active together. | Schroeder & Kucera (2022), *Educational Psychology Review* 34 (meta-analysis, g ≈ 0.41); Kendeou & O'Brien (2014), the KReC framework | Each subject may ship `misconceptions.yaml` (`curriculum/misbeliefs.py`). Lessons open by refuting them (`THEORY_LESSON_RULES`), and question writers use them for distractors and `two_tier` reasons. |
| **Interleaving** helps most when the things mixed are easy to confuse; it helps less, or hurts, for unrelated expository material. | Brunmair & Richter (2019), *Psychological Bulletin* 145(11) | Confusable pairs only (`contrasts.yaml`, the `contrast` kind): classical vs operant conditioning, negative reinforcement vs punishment, reliability vs validity. Topics aren't shuffled at random. |
| Comparing two cases side by side helps people pull out the shared principle and transfer it. | Gentner, Loewenstein & Thompson (2003), *Journal of Educational Psychology* 95(2) | The `contrast` kind's matched situations; scenario questions use fresh cases, never the textbook's. |
| **Pretesting and prediction** before learning improve later learning, even when the guesses are wrong. | Pan & Sana (2021), *Journal of Experimental Psychology: Applied* 27(2) | Already built: pretests and try-first lessons (`session.choose_style`). Theory lessons also ask for a prediction before a classic study's result. |
| Generative activities (self-explaining, teaching) help, but learners rarely do them unprompted. | Fiorella & Mayer (2016), *Educational Psychology Review* 28 | "Why" questions (`short`, `two_tier`) and `argue` ask for explanations in the learner's own words. (The separate explain step was retired earlier and isn't revived.) |
| Learners are often overconfident, and feedback alone doesn't fix it; high-confidence errors are well remembered once corrected. | Bjork, Dunlosky & Kornell (2013), *Annual Review of Psychology* 64; Butterfield & Metcalfe (2001), *JEP: LMC* 27(6) | Confidence ratings on answers; confident errors come back sooner (`high_confidence_error`). A calibration view is planned on Progress. |
| Psychology education puts scientific reasoning at the centre: judging research, statistical reasoning. Findings vary in strength (the replication crisis). | APA Guidelines for the Undergraduate Psychology Major 3.0 (2023), Goal 2; Open Science Collaboration (2015), *Science* 349 | The `critique` kind (judge a described study's claim) and `argue` (a position from the evidence). Lessons list their `findings` with how well each holds up, including "didn't replicate". |

## Design choices that follow

- **Rules go in the request, not the system prompt.** Theory rules are appended to the question and
  lesson requests (`_theory_request`, `_theory_lesson_request`), so each subject's system prompt stays one
  stable, cached prefix (CLAUDE.md, "Keep system prompts stable").
- **Never invent evidence.** Writers are told to cite the review or textbook consensus when unsure of a
  study's details, and to say so when a famous finding failed to replicate.
- **Any defensible position earns full marks** on `argue`: marking rewards the evidence and the answer to
  the strongest objection, not agreement with a view.
