# Using SWE Tutor

A plain-English guide to the app, for after you've set it up ([START-HERE.md](../START-HERE.md)).
No technical knowledge needed.

## The idea in one minute

SWE Tutor teaches software engineering the way good tutors do: it works out what you already know,
teaches the next thing you're ready for, and brings each idea back just before you'd forget it.
Almost everything is a question, because answering from memory is what makes things stick.

- **Topics** are single things to learn ("Loops", "Database indexes"). There are over 200.
- **Tracks** group topics into subjects: Maths, Python, Developer tooling, Databases, AI engineering
  and so on.
- **Levels** are how deep you know a topic, from 1 to 5:
  1 recall it, 2 explain it, 3 use it, 4 compare and analyse it, 5 design with it.
  Each topic has a *target* level, the depth worth reaching.
- **Prerequisites**: some topics need others first. A topic opens once the topics it needs are deep
  enough. The set of topics you can start right now is your **frontier**.
- **Languages**: questions are written in Python unless a topic is about another language. Before
  topics written in another language (frontend topics are in JavaScript), you learn that language's
  basics in its own track. Once you know Python well, those basics are taught side by side with
  Python. JavaScript questions run in Node, as Python ones run in Python.
- **Reviews** are quick questions on things you've learned, timed so each comes back just as you're
  about to forget it. A level only shows as confirmed (✅) after a review of that level itself goes
  right. Getting a related question right moves a review's date, but never confirms it for you.
  An answer is *partly right* (amber) from 0.6 up to 0.8: it doesn't break your run of right
  answers, but doesn't add to it either.
- **Written answers** are marked point by point: each point is met (✓, 1), *mostly* met (outlined
  ✓, 0.85: the idea is there, only a detail is missing, and its note says what), partly met (½,
  0.5: a real gap) or missed (✗). The mark is their average, and 0.8 or more is right, so one
  point mostly met still leaves an answer right.

You don't need to manage any of this. Press **Start today's session** and the app picks for you.

## A daily session

1. On **Today**, pick a length: 15 minutes (a *minimum day*: your reviews and one coding question),
   30, 45, or the full plan. A weekly target in Plan keeps it steady rather than daily.
2. The session mixes reviews, one or two new topics, and a short coding block. Every other day or
   so, a 45-minute or full session also has a **LeetCode problem** on a pattern you're learning (or
   one due to re-solve): open it on LeetCode, solve it, paste your solution back for a review, or
   press **Not today**. Problems open as you learn their pattern: Easy ones once you can recall it,
   Medium once you can explain it, Hard once you can apply it. Every review is kept: on Practice →
   LeetCode, **Past reviews** beside a solved problem shows each solution you pasted and its review.
3. A new topic starts with a question before the lesson (it's fine to get it wrong: trying first
   helps the lesson land). The lesson comes in 2 to 4 short parts, each with a check question.
   Under every piece of code in a lesson, **What this code does** opens a line-by-line
   explanation of it. Lessons written before this get theirs the first time you open them again
   (the explanation shows up from the next time).
4. You keep practising a level until you get **3 right in a row** (the lesson's own check questions
   don't count toward the run). Questions get harder as you go, and easier again after a miss.
5. Anything you miss comes back with a fresh question at the end of the session and next time.
   Beside the progress bar, a count of what you got right and the levels you learned keeps adding
   up for the whole session, catch-ups included, even if you close it with × and pick it up later.
   Next to each question a small note says about how many more right answers its level needs
   (for example "1 more right answer"). It's an estimate: an unsure or hinted right answer
   counts for less, so now and then it takes one more. Taking your time doesn't: a slow right
   answer counts in full (it only keeps a review from being rated Easy). If the level also needs
   a written answer, or has to be confirmed on a later day, the note says so. Under the progress bar, one line says
   what's next ("Next: 2 more questions on Pipes · then 5 reviews"). Press **P** (or click
   *Plan*) to see the rest of the session. Both update after every answer, so a miss shows its
   retry and a level you learn drops its remaining questions.
6. Ideas that are easy to mix up (TCP and UDP, SQL and NoSQL, prompting, RAG and fine-tuning...)
   sometimes come up together as **Tell them apart**: a few short situations, each to match to the
   idea it calls for.
7. Every third review of something you've learned to apply (level 3 and up) asks you to use it:
   fix a small bug, change some code or work through a short scenario, instead of just recalling it.
8. Before a new topic, you may get a quick review of something it builds on that you learned
   recently but haven't been tested on since.
9. At the end, **Keep going** gives you another 15 minutes of whatever is most useful next. There's
   always something: if nothing new is ready, a topic goes a level deeper, or reviews come early.
   After a codebase session it's **Keep going on <the codebase>**: its next batch, without going back
   to its page (Something else gives you the daily plan instead).

**Depth plan** (Plan): pick the areas you want to know deeply. They're taken to level 4 or 5;
everything else stops at level 3 (apply). To stop your learning spreading thin, new topics wait
while too many are half-finished (8 by default), and your sessions finish those instead. Today
says when that's happening.

**Ahead** (Progress) says how long until you reach every target: at the pace of your last four
weeks, and at your weekly target. Below that it takes one track (the one you've learned most in
lately; pick another from the list) and says when it's done at today's rate, at your weekly target,
and at hours a week you type, alone or as a range like 2-3. **Fun facts** below it add up your study
time, questions answered, longest streak and the hour of day you answer best. Practice questions get
a little easier or harder to keep you right about 85% of the time, the level where learning is
fastest; Progress shows where you are.

**Daily reminder** (Plan → Study rhythm): pick a time and press *Add to Calendar*. It's an event with an alert
in your own calendar, so it reminds you even when the tutor isn't open, and reaches your phone if
your calendar syncs.

While answering you rate your **confidence** (1 to 4). Being sure and wrong is flagged, because
those are the mistakes most worth fixing.

### When you're stuck

- **Hint** (`H`) opens the tutor, who guides you one step at a time without giving the answer away.
- **I don't know** (`0`) is an honest answer, and better than a guess. If you have a vague idea, a
  hint first is often better still: working the answer out yourself sticks more than reading it.
  Either way you see the answer, and the idea comes back to re-test later in the session and the next day.
- **New to me** (`N`) means the question uses ideas you haven't met. You tick which ones, and the
  tutor teaches those first, then brings the question back. If an idea isn't in the curriculum
  yet, it adds a topic for it.
- **Some of this was new to me** under a lesson part (`N`) works the same way for a lesson that
  takes for granted something you haven't met. You tick the ideas, learn them first, and then
  that part comes back for you to read again. You'll find it on a reopened lesson above a question too.
- **Add to the lesson**: ask the tutor about anything in a lesson that wasn't obvious. Under each
  reply there's an "Add to the lesson" button. The tutor tidies the exchange into a clear question
  and answer, and you can edit it before saving. It then stays folded under that part of the
  lesson every time you read it (edit or delete it there). Later lessons and questions on the
  topic take it into account.
- **Help me get this** (`H`) under a lesson part is for when it hasn't clicked but you don't need a
  whole catch-up. Pick what would help (or its number): **Picture it** (a small diagram), **Another
  example**, **Go deeper**, **Say it differently** (using things you already know well), **Compare
  it** with something it's easily confused with, **When it breaks** (edge cases and the common
  mistake), **Step through it** (watch the state change one step at a time, guessing the next step
  first) or **Chart it** (how something grows or compares). Select a bit of the part first to ask
  about just that. The help appears beside the part on a wide screen, under it on a narrow one, and
  ends with a quick question you can answer or skip (it doesn't count towards your progress).
  - **Still not clear** explains it again another way, telling it what you're stuck on. After two
    tries it suggests a catch-up instead.
  - **Ask the tutor about this** sends the help to the tutor with your question.
  - Help stays under the part for 30 days. **Keep** keeps it for good, and kept help also guides
    later lessons and questions on the topic.
  - Asking for help brings that level's first review a little sooner. After you've asked for help
    on the same part three times, the part offers to **rewrite itself** with that help built in.
  - Miss a lesson's question and the answer suggests one kind of help for that part (for example
    "Step through it"), which opens the lesson with that help.
  - Not on the phone.
- **Not now** moves past a question and keeps it for another time. **Bad question** removes one
  that's broken or unclear (click twice). **Dispute** a mark you think is wrong, and it's checked again.

### Keyboard

`A`-`E` pick an option · `1`-`4` submit with your confidence · `0` I don't know · `N` new to me (on a question or a lesson part) ·
`H` hint (on a lesson part: help, then `1`-`8` to pick the kind, `Esc` closes) · `Enter` continue · `⌘↵` (`Ctrl+Enter` on Windows) leave an answer box so those keys work · `?` every shortcut ·
`⌘K` (`Ctrl+K` on Windows) jump to any page or topic · `1`-`7` the pages in the rail, in order.

On a "which and why" question, `A`-`E` pick the answer and then the reason (`Esc` goes back).

Submitting, skipping and ending a session take two presses, so a stray click does nothing.

For maths, the symbols above an answer box insert notation (previewed as you type), `⌥M` searches
every symbol by name ("sum of", "sigma"), and `Tab` jumps to the next box in a formula.

Too much movement on screen? **Settings → Appearance → Fewer animations** turns it off (as macOS's Reduce motion
does).

## The pages

Every page is in the rail on the left, and only there: **Today**, **Map**, **Practice**,
**Progress**, **Interviews** and **Plan**, with **Settings** at the bottom. The keys `1`-`7` jump to
them in that order, and search (`⌘K`) finds any page, tab or topic by name. Each thing you might
look for lives in one place: your goals in Plan, your spending in Settings, your streak on Today.

| Page | What it's for |
|---|---|
| **Today** | Start a session, see what's due, your frontier, this week's study and streak, your next LeetCode problem and active project, and the brain of what you know |
| **Map** | Every topic and what it needs. The 3D brain lights up what you know; `T` switches to a flat graph. Click a topic to see what's missing before you can start it |
| **Practice → Library** | Videos and articles the tutor found for topics you're studying: **Quick** (15 minutes or less) or **Deep dives**, one switch apart, with what you've finished folded away. Mark one done and you get a few questions on it later |
| **Practice → LeetCode** | The problems due to re-solve from scratch and what to try next, then every pattern as one row you open to see its problems (Easy ones open first, harder ones as you go deeper); **Past reviews** on a solved problem shows every solution you've pasted, with its score, review and code |
| **Practice → Projects** | Five builds that tie the tracks together (a notes app in the terminal, your own AI-assisted workflow, then an API, then search by meaning, then an AI tool over your notes). Each milestone is reviewed from the code in your own folder |
| **Progress** | Levels learned over time, weekly accuracy, your best topics and the ones needing work (with **Practise** and **Relearn** buttons). Compared only with your own past |
| **Progress → Memory and calibration** | Questions per day, how well your confidence matches your results, how well reviews hold |
| **Plan** | What you're learning toward: About you, your goals, the depth plan, your weekly target and daily reminder, and curriculum research |
| **Settings** | How the app runs: Claude (your API key or subscription), spending and the monthly budget, which Claude model does what, your Obsidian notes, appearance, and Quit |
| **Interviews** | Practice for real job applications: coding, system design and role questions in each company's style (optional, see below). Three tabs: **Applications** (yours and your past work; Add application and Import profiles are at the top), **Practice** (the ladder every drill asks at, timed mock interviews with a debrief at the end, including an AI-allowed coding round, and My questions) and **CV and scope** (your CV, and topics today's interviews don't ask) |
| **Practice → Codebases** | Learn a real code repository: why it's built the way it is, where things are, how to change it. The **reading path** there is eight small programs from *500 Lines or Less*, in order, then one real repository. Copy a chapter's command into Claude Code; the code is from 2015, so you read it, find your way through it and defend the design (optional, see below) |
| **Practice → Labs** | Practice that runs for real. The **SQL lab** gives you small tables full of the cases that catch people out (NULLs, ties, rows with no match); you write a query, **Run it** to see its result, and it's marked on what it returns. It practises the SQL topics you've learned, then teaches the next one. The **Git lab** gives you a real repository to work on (a conflict, a commit to find with git bisect, a lost commit to recover) and shows the repository afterwards. The **Debugging and incidents lab** gives you a small package whose test fails, with the real traceback: fix it, **Run tests**, and say the root cause; then logs to search for what went wrong, and a postmortem to write. The **Security lab** gives you code with a hole in it (SQL or shell injection, a path that escapes its folder, a URL fetcher that reaches inside, another user's data, a guessable token, a prompt injection): hidden tests try the attack for real, offline, and your fix must stop it without breaking what the code is for. A fix the attack still gets through is never marked even partly right |

Each topic also has its own page (from the Map or `⌘K`): its levels, your notes, lessons, and
**Test out** if you think you already know it (two hard questions; get both right and it's marked
known).

**Goals.** On a topic's page, **Make it a goal** and daily sessions take the topics on the way to it
first (reviews carry on as usual). Plan → **Your goals** lists them, how far each is, and
removes one; it also shows the topics an active codebase or interview adds while it's active.

## Your notes in Obsidian

Everything you learn is also written as linked notes in a folder called **SWE Brain** in your
Documents. Open it in [Obsidian](https://obsidian.md) (free) to browse it as a map. Each topic note
has practice questions with folded answers, your mistakes, and a **My notes** section that is yours:
the tutor never changes it, and reads it when writing your lessons. When a topic leaves the
curriculum, its note goes to Obsidian's trash, unless you've written in it.

## Costs

Claude writes your lessons and questions and marks your answers, and Anthropic charges a little for
each. Ways the app keeps that down:

- Questions for tomorrow are written overnight at half price.
- **Settings → Spending** shows what Claude has cost (by day and by feature) beside a monthly budget the app stops at.
- The spend limit you set on platform.claude.com is the hard stop.
- **Settings → Your Claude subscription**: if you pay for Claude (Pro or Max) and have
  [Claude Code](https://claude.com/claude-code) on this computer, the app can use your plan
  instead of API credits. Run `claude auth login` in Terminal once, press **Check again**,
  switch on **Use my Claude subscription** and save. Each answer takes a few seconds longer, it
  uses your plan's usage, and when you hit your usage limit it switches to API credits for a
  while (or waits, if you turn that off). The phone, and web searches for resources, still use
  API credits.

## The optional extras

These are for people comfortable with a little more setup. You can ignore them entirely.

- **Interviews** and **Codebases** are set up by [Claude Code](https://claude.com/claude-code)
  (a separate tool) writing files that the app reads, which saves API credits. A codebase's
  **Study** button teaches its own topics in reading order; until the first one can open, it
  teaches the curriculum topics in the way (say, Python and HTTP before a FastAPI codebase), listed
  under **On the way** on its Learn tab, and each of those steps says which codebase topic it's for.
  A session takes up to four topics; when fewer than that are open on the way, other concepts the
  codebase uses that you can start fill it.
  The guides are
  [INTERVIEWS.md](INTERVIEWS.md) and [CODEBASES.md](CODEBASES.md). A codebase can set you change
  tasks, as in a live coding interview: you say your plan, answer a follow-up, then change the real
  code, and the repo's own tests run on your change once you've pressed **Prepare test env** on its
  Learn tab. For an interview on a codebase, its **Interview prep** tab lets you pick the kinds of
  task you expect, shows how ready you are for each and how much of the code you've covered, and
  starts a session on your weakest ones with a skeptical interviewer. A **timed mock interview**
  there runs the whole thing against one clock, with your marks saved for a debrief at the end.
  When a codebase runs out of questions, **Write more** writes a few in the app (using API
  credits), keeping only those that check out against the real code. Interview questions you paste in
  yourself (**My questions**) can be prepared inside the app instead. Before a system design
  question, a drill checks the **key terms** it depends on (what a 3PL is, what a token bucket
  does) with a short card and a quick question each, so you learn the subject before you're asked
  to piece it all together. You read the card first; it's put away while you answer and comes back
  with your marks. A term you've got in one drill counts in every other. Stuck on a design
  question? **Break it down** asks you a few small questions on the section you're on, then gives
  you the question back with your draft.
- **Machine learning** is its own track: classical models, neural nets from scratch, then PyTorch.
  **The machine-learning extra** (PyTorch) is a large optional download the installer asks about.
  With it, the review scheduler can learn from your own reviews, and the PyTorch lab runs a real
  training loop on the CPU. Your answer is kept, and later updates keep it too.
- **Reviews on your phone**: the same app online, sharing one database with your computer. Needs free
  accounts on Supabase and Vercel; see [PHONE.md](PHONE.md).

## Common questions

**I already know some of this.** On the Welcome page, choose **Take diagnostic** for a track: a
short quiz finds your level, and each right answer also credits what that topic builds on. Later
tracks offer their own diagnostic on Today once you can reach them. And **Test out**
on any topic page. In **Plan → About you** you can mark tracks you know well, so their lessons
let you try first instead of starting with examples.

**I got something wrong that I knew.** One miss doesn't undo a learned level: it brings a review
back sooner. Two misses in a row does, and then the level goes back to lessons and practice
instead of more reviews.

**I keep getting a level wrong.** After misses on two different days it rests for two days, then
comes back with a lesson that explains it another way. If it still doesn't settle, later lessons
are short and aimed at the exact mistakes you've been making. After a miss, the next practice
question is an easier one.

A level that still hasn't settled after 12 answers, or that you keep forgetting at reviews, is
**taken slower**: it's re-taught the day after any bad day, its lessons come in smaller steps, it
only counts as learned once you get it right again on a later day, and its first review comes
sooner. A session works on at most one of these.

**A level needs one answer you wrote.** Picking an option or putting lines in order can be right
from recognition, so where a level offers written, traced, worked-out or coding questions, one of
those has to be right before the level counts as learned. Levels you learned before this, or that a
diagnostic placed, stay learned: their next review asks for a written answer instead.

**Too much on the go.** In **Plan → Open topics**, **Park** a topic you've started to set it aside:
it leaves your sessions and doesn't count toward your open-topic limit, and its reviews keep
coming; **Pick up again** brings it back. **Plan → Shelved for now** freezes whole tracks: no new
lessons and no reviews until you take them off the shelf. A level resting after a bad patch
doesn't use up a place either.

**Mistakes that keep coming back.** When the same wrong idea shows up in a second answer (in any
words), it gets its own check questions: the next day, then a few days later after a right one. Two
right in a row and it counts as fixed; if it turns up again later, it's checked again.

**Tracing practice.** If your recent "what does this print?" answers on Python are mostly wrong,
sessions add a couple of them on Python topics you've learned, until they go better. You'll see them on the topic's page, under
**Taking it slower** in Progress (where **Back to the usual pace** un-flags one), and marked 🐢 in
your Obsidian notes.

**A question is wrong.** Use **Dispute** after it's marked. If it's broken, choose **Bad question**
(click twice) to remove it.

**I missed a few days.** Nothing is lost. Reviews pile up a little; a 15-minute minimum day clears
the most urgent ones first.

**Can I change what it teaches?** Plan has curriculum research: describe an area and the tutor
proposes topics for you to approve. Topics added for you live in your own data, not in the app's
files.
