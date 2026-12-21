---
name: subject-profile
description: Write a new subject for the tutor (anything beyond software engineering - psychology, history, astronomy...) as a subject folder in data/subjects/<id>/ - subject.yaml, tracks, core concepts, confusable pairs and common misconceptions - then check it. Use when asked to add, create, draft or extend a subject to learn, or for "/subject-profile <what to learn>", "/subject-profile update <id>".
---

# Write a subject for the tutor

You write a whole subject's map: what the app teaches from. Lessons and questions are written later
by the app, topic by topic, so the map's quality decides everything after it. The format is in
`curriculum/README.md` ("Subjects", "Theory subjects", "Problems subjects", "A track"): read it first, every time. The
built-in psychology subject (`curriculum/subjects/psychology/`) is the worked example: match its
shape and its care.

Arguments: what to learn (add), or `update <id>` (change one you made).

## Never

- Touch `data/tutor.db`, `.env`, the vault or anything outside `data/subjects/<id>/` (and
  `data/subject-drafts/` if you're finishing an in-app draft the user names).
- Invent a study, a statistic, a quotation or a misconception nobody holds. When unsure, leave it out.
- Reuse a topic or concept name another subject has: names become Obsidian notes. The check says.

## Add

1. **Ask, briefly**, what the user didn't say: why they want to learn it, what they already know,
   and how deep (light ~25 topics, standard ~50, deep ~80). Pick an id (lowercase, e.g.
   `astronomy`) and a 2-4 letter prefix every id in it starts with (`ast-`, concepts `astc-`).
2. **Find the shape of the field.** What a good introductory university course and a respected
   textbook cover (OpenStax, a standard syllabus, a professional body's guidelines, such as APA's
   for psychology), plus what the user asked for. Use web search when you have it. Include how the
   field knows what it knows (methods, evidence, measurement): judging claims is part of the subject.
3. **Write `subject.yaml`**: `style: theory`, `problems` when it's learned by working problems and
   proofs on paper (maths, physics), or `hands-on` when it's writing code that runs; `field` (as in "a personal <field> tutor"); a first-person `goal`; `starts`
   (1-3 beginner tracks); `features: []`; `order: 10`.
4. **Write `tracks/NN-<id>.yaml`**, foundations first. Topics are one idea or a closely linked group,
   teachable in one or two short lessons; prerequisites are only the earlier topics a topic can't be
   understood without (`id@1` knows the terms, `id@2` can explain it); most need one or two; starting
   topics none. `target_level` 2-4 (3 is apply-to-a-case, the usual). `concepts:` are 3-6 key terms
   each. A track with calculations says `practice: numbers`; one that's mostly proof, `practice: proofs`
   (`curriculum/subjects/mathematics/` is the worked example of a `problems` subject).
5. **Write `concepts.yaml`**: big ideas that cut across topics; every topic in at least one.
6. **Write `contrasts.yaml`**: ideas learners confuse (similar terms, rival theories), one pair per
   anchor topic, 2-3 labels each. Aim for one per 3-5 topics.
7. **Write `misconceptions.yaml`**: real, documented wrong beliefs people bring to the subject, each
   with `belief` (as its holders say it), `why` (the evidence against it, citing a review where you
   can) and `correct`. Aim for one per 2-3 topics. This is what lessons open by refuting.
8. **Check it** until it says ok:

   ```bash
   uv run python -m swe_tutor.curriculum.check data/subjects/<id>
   ```

9. **Tell the user** how many tracks and topics it has, to restart Personal Tutor (or wait for the next
   start) so it's loaded, and to switch it on in Settings → Your subjects.

## Update

Read the folder, make the change asked for, keep ids stable (the user's progress hangs off them:
rename a topic's `name`, never its `id`; remove a topic only if asked), then check it as above.
