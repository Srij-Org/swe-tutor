# Your subjects

Personal Tutor can teach any subject. Two come with it, and you can add your own. This page is for
learners first; the last part is for anyone writing or checking a subject's files.

## What a subject is

A **subject** is what you're learning. It's split into **tracks** (areas, in order: foundations
first), each a list of **topics** (one idea each, taught in one or two short lessons). Topics need
other topics first (**prerequisites**), so the tutor only offers what you're ready for. A subject
also lists the **big ideas** that cut across its topics, **look-alikes** that people mix up (taught
side by side), and the **wrong beliefs** people commonly bring to it (lessons open by clearing them
up).

Subjects come in two styles:

- **Hands-on**: answers can be run or calculated and checked (software engineering: code, shell
  commands, maths).
- **Theory**: nothing to run (psychology, history, most subjects you'd add). Questions apply ideas
  to new cases, judge studies and argue from evidence, and lessons say how strong each finding is.
  Why it's taught this way: [research/theory-learning.md](research/theory-learning.md).

## The subjects that come with it

| Subject | Style | What's in it |
|---|---|---|
| **Software engineering** | hands-on | Over 200 topics from maths and Python to systems, databases, distributed systems and AI engineering, plus Interviews, Codebases, Projects, LeetCode and Labs. Its goal: a better, well-rounded engineer. |
| **Psychology** | theory | About 70 topics in 11 tracks, from research methods and statistics through memory, development, social psychology and mental health, following the APA's guidelines for an undergraduate major. Off until you choose it. |

## Choosing and sharing your time

On the Welcome page, or any time in **Settings → Your subjects**:

- **On or off.** Only subjects that are on reach your sessions. Switching one off loses nothing: its
  reviews wait, and your progress is there when you switch it back on.
- **How much time.** With two or more on, give each **A little**, **Balanced** or **Mostly**. New
  topics come from each in that proportion; reviews always come when they're due, whatever the share.
- **The Map and Progress** can show one subject at a time (a picker at the top of the Map, and beside
  Progress → Depth by track).
- **Pages for one subject** only show while it's on: Interviews, and Practice's LeetCode, Projects,
  Codebases and Labs, are software engineering's.
- **The phone** reviews only the subjects that are on.

## Adding your own

### In the app

1. **Settings → Your subjects → Add a subject** (or **Something else** on the Welcome page).
2. Say **what you want to learn**, and if you like **why** and **what you already know**: the draft
   is shaped by both.
3. Choose **how deep**: Light (about 25 topics), Standard (about 50) or Deep (about 80). The cost is
   shown before you start: about $0.35, $0.55 or $0.75 of Claude credit (at most double), or nothing
   extra on your Claude subscription.
4. **Draft my subject.** Claude writes the whole map in about two minutes. You can leave the page:
   the draft waits under Settings → Your subjects.
5. **Check it.** You see each track and its topics, and how deep each topic goes. Remove what you
   don't want, rename the subject, or make the whole thing **Lighter** or **Deeper**. If the app
   finds a problem it can't fix itself (it fixes most), it says what, and adding waits until it's
   gone: removing the topic named usually does it, or discard the draft and try again.
6. **Add it.** It's switched on straight away, and its starting tracks are offered on Today.

Drafts are written by Claude from what's well known about a field, and checked by the app for
structure (no missing prerequisites, no loops, every topic covered by a big idea). They're not
checked for accuracy by a person: if a topic looks wrong, remove it.

### In Claude Code

If you use [Claude Code](https://claude.com/claude-code), the `subject-profile` skill writes a
subject with more care: it can research the field on the web and asks you questions first. Ask it to
"add a subject for astronomy" (or type `/subject-profile astronomy`). It writes the files to
`data/subjects/<id>/` and checks them; restart the tutor, then switch the subject on in Settings.
`/subject-profile update <id>` changes one you made.

### Removing one

Switch it off in Settings → Your subjects. Its topics leave your sessions, the Map and Progress, and
come back with your progress if you switch it on again. Its Obsidian notes stay where they are,
untouched until it's back on.

## For writers: the files

A subject is a folder:

```
data/subjects/<id>/
  subject.yaml          name, style, goal, starting tracks, which pages it uses
  tracks/NN-<id>.yaml   one per track, in order: its topics, levels and prerequisites
  concepts.yaml         the big ideas; every topic is in at least one
  contrasts.yaml        look-alike pairs taught side by side
  misconceptions.yaml   wrong beliefs: as people say them, why they're wrong, what's true
```

Built-in subjects live in `curriculum/` (software engineering) and `curriculum/subjects/<id>/`
(psychology); yours live in `data/subjects/`, your own data, never in the app's files. The format of
each file is in [curriculum/README.md](../curriculum/README.md#subjects).

Check a subject before adding it:

```bash
uv run python -m swe_tutor.curriculum.check data/subjects/<id>
```

It checks that ids and names are unique beside every other subject (names become Obsidian notes),
that every prerequisite exists and there are no loops, that every topic has a big idea, and that
look-alikes, misconceptions and starting tracks point at real topics.

What makes a good subject:

- **Foundations first**, including how the field knows what it knows (methods, evidence): judging
  claims is part of the subject.
- **Small topics**: one idea, or a closely linked few, teachable in one or two short lessons.
- **Few prerequisites**: only what a topic can't be understood without; most need one or two.
- **Real misconceptions only**: beliefs people actually hold, with the evidence against them. Never
  invent a study, a statistic or a quotation.
