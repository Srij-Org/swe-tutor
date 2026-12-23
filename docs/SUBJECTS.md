# Your subjects

Personal Tutor can teach any subject. It starts with none switched on: three are ready-made, and you
can add your own. This page is for
learners first; the last part is for anyone writing or checking a subject's files.

## What a subject is

A **subject** is what you're learning. It's split into **tracks** (areas, in order: foundations
first), each a list of **topics** (one idea each, taught in one or two short lessons). Topics need
other topics first (**prerequisites**), so the tutor only offers what you're ready for. A subject
also lists the **big ideas** that cut across its topics, **look-alikes** that people mix up (taught
side by side), and the **wrong beliefs** people commonly bring to it (lessons open by clearing them
up).

Subjects come in three styles:

- **Hands-on**: answers can be run and checked (software engineering: code, shell commands).
- **Problems**: worked out on paper (maths, physics). Questions ask for a number, an expression or your
  reasoning; at deeper levels you find the flaw in an argument, then write a whole proof. No code.
- **Theory**: nothing to run (psychology, history, most subjects you'd add). Questions apply ideas
  to new cases, judge studies and argue from evidence, and lessons say how strong each finding is.
  Why it's taught this way: [research/theory-learning.md](research/theory-learning.md).

## The ready-made subjects

All of them are off until you choose them.

| Subject | Style | What's in it |
|---|---|---|
| **Mathematics** | problems | About 85 topics in 10 tracks at university level, from proof, calculus and linear algebra to analysis, abstract algebra, probability and statistics. It assumes A-level maths or similar: for school maths, add your own subject and say what you know. |
| **Software engineering** | hands-on | Over 200 topics from maths and Python to systems, databases, distributed systems and AI engineering, plus Interviews, Codebases, Projects, LeetCode and Labs. Its goal: a better, well-rounded engineer. |
| **Psychology** | theory | About 70 topics in 11 tracks, from research methods and statistics through memory, development, social psychology and mental health, following the APA's guidelines for an undergraduate major. |

## Each subject is its own space

The app is always in one subject: its name is at the top of every page, and everything you see is
that subject's. Click the name to switch; the menu shows how many reviews wait in each subject, and
the app opens the new one's Today in its own colour.

- **Sessions.** You only study the subject you're in. Its reviews come when they're due; another
  subject's reviews wait until you go back to it (nothing is lost while they wait).
- **Its own settings.** About you, the weekly target (with its own streak and week) and the depth
  plan are in **Plan**; its colour in **Settings → Subjects** and its own monthly limit in **Settings → Spending**. The
  first time you open a subject, a short welcome asks about you, your hours and where to start.
- **Shared.** Your Claude connection and models, the overall monthly budget (a subject's limit sits
  inside it), appearance, and where your notes are kept.
- **Notes.** Each subject has its own folder in your Obsidian notes, with its own topics, lessons,
  day logs, dashboard, mistakes and curriculum map. A **Home** note at the top links them.
- **Pages for one subject** only show while you're in it: Interviews, and Practice's LeetCode,
  Projects, Codebases and Labs, are software engineering's.
- **The phone** has the same switcher, and its Today says what waits in your other subjects. The
  phone and the computer can be in different subjects at once.

## Choosing your subjects

On the Welcome page, or any time in **Settings → Subjects**, switch subjects **on or off**. Only
subjects that are on appear in the switcher. Switching one off loses nothing: its reviews wait, and
your progress is there when you switch it back on.

## Adding your own

### In the app

1. **Add a subject** in the switcher's menu, or in **Settings → Subjects** (or **Something
   else** on the Welcome page).
2. Say **what you want to learn**, and if you like **why** and **what you already know**: the draft
   is shaped by both.
3. Choose **how deep**: Light (about 25 topics), Standard (about 50) or Deep (about 80). The cost is
   shown before you start: about $0.35, $0.55 or $0.75 of Claude credit (at most double), or nothing
   extra on your Claude subscription.
4. **Draft my subject.** Claude writes the whole map in about two minutes. You can leave the page:
   a message says when it's done, and the draft waits under Settings → Subjects.
5. **Check it.** You see each track and its topics, and how deep each topic goes. Remove what you
   don't want, rename the subject, or make the whole thing **Lighter** or **Deeper**. If the app
   finds a problem it can't fix itself (it fixes most), it says what, and adding waits until it's
   gone: removing the topic named usually does it, or discard the draft and try again.
6. **Add it.** It's switched on straight away; switch to it at the top, and its welcome offers its
   starting tracks.

Drafts are written by Claude from what's well known about a field, and checked by the app for
structure (no missing prerequisites, no loops, every topic covered by a big idea). They're not
checked for accuracy by a person: if a topic looks wrong, remove it.

### In Claude Code

If you use [Claude Code](https://claude.com/claude-code), the `subject-profile` skill writes a
subject with more care: it can research the field on the web and asks you questions first. Ask it to
"add a subject for astronomy" (or type `/subject-profile astronomy`). It writes the files to
`data/subjects/<id>/` and checks them; restart the tutor, then switch the subject on in Settings → Subjects.
`/subject-profile update <id>` changes one you made.

### Removing one

Switch it off in Settings → Subjects (while you're in it, there's **Switch <name> off** at the top). It leaves the switcher, and comes back with your progress if you switch it on again.
Its Obsidian folder stays where it is, untouched until it's back on.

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
(mathematics, psychology); yours live in `data/subjects/`, your own data, never in the app's files. The format of
each file is in [curriculum/README.md](../curriculum/README.md#subjects).

Check a subject before adding it:

```bash
uv run python -m swe_tutor.curriculum.check data/subjects/<id>
```

It checks that ids and names are unique beside every other subject (names become Obsidian notes),
that every prerequisite exists and there are no loops, that every topic has a big idea, and that
look-alikes, misconceptions and starting tracks point at real topics.

If an update brings a ready-made subject with the same id as one you made, yours stays and the
ready-made one is left out. Where only a topic's name matches, the ready-made topic is renamed.

What makes a good subject:

- **Foundations first**, including how the field knows what it knows (methods, evidence): judging
  claims is part of the subject.
- **Small topics**: one idea, or a closely linked few, teachable in one or two short lessons.
- **Few prerequisites**: only what a topic can't be understood without; most need one or two.
- **Real misconceptions only**: beliefs people actually hold, with the evidence against them. Never
  invent a study, a statistic or a quotation.
