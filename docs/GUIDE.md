# Using Personal Tutor

A plain-English guide to the app, for after you've set it up ([START-HERE.md](../START-HERE.md)).
No technical knowledge needed.

## The idea in one minute

Personal Tutor teaches the way good tutors do: it works out what you already know, teaches the next
thing you're ready for, and brings each idea back just before you'd forget it. Almost everything is a
question, because answering from memory is what makes things stick.

- **Subjects** are what you're learning: mathematics, psychology and software engineering are
  ready-made, none is on until you choose it, and you can add your own (see [Your subjects](#your-subjects)).
- **Topics** are single things to learn ("Loops", "Classical conditioning"). Software engineering
  has over 200, mathematics about 85, psychology about 70.
- **Tracks** group a subject's topics into areas: Maths, Python, Databases in software engineering;
  Research methods, Memory, Social psychology in psychology; and so on.
- **Levels** are how deep you know a topic, from 1 to 5:
  1 recall it, 2 explain it, 3 use it, 4 compare and analyse it, 5 design, argue or prove with it.
  Each topic has a *target* level, the depth worth reaching.
- **Prerequisites**: some topics need others first. A topic opens once the topics it needs are deep
  enough. The set of topics you can start right now is your **frontier**.
- **Languages** (software engineering): questions are written in Python unless a topic is about another language. Before
  topics written in another language (frontend topics are in JavaScript), you learn that language's
  basics in its own track. Once you know Python well, those basics are taught side by side with
  Python. JavaScript questions run in Node, as Python ones run in Python.
- **Reviews** are quick questions on things you've learned, timed so each comes back just as you're
  about to forget it. A level only shows as confirmed (✅) after a review of that level itself goes
  right. Getting a related question right moves a review's date, but never confirms it for you.
  An answer is *partly right* (amber) from 0.6 up to 0.8: it doesn't break your run of right
  answers, but doesn't add to it either.
- **Predict the output** tells a slip from a real mistake. If only the layout differs (`[1,2]` for
  `[1, 2]`) it's right, at 0.9. If the values are right but a type, comma or space differs (`1` for
  `1.0`) it's partly right, at 0.75. A wrong value, or a missing or extra line, is a miss: the mark is
  the share of lines you got right, up to 0.55.
- **Written answers** are marked point by point: each point is met (✓, 1), *mostly* met (outlined
  ✓, 0.85: the idea is there, only a detail is missing, and its note says what), partly met (½,
  0.5: a real gap) or missed (✗). The mark is their average, and 0.8 or more is right, so one
  point mostly met still leaves an answer right. An answer that comes out close to right (0.6 up to
  0.8) is marked a second time by a marker that isn't told the first mark, and yours is the average of
  the two, higher or lower. The page shows both.

You don't need to manage any of this. Press **Start today's session** and the app picks for you.

## Your subjects

**Each subject is its own space.** The subject you're in is named at the top of every page, beside
**Personal Tutor**, and the whole app is that subject's: its sessions, Today, Map, Practice,
Progress, Plan and colour. Click its name to switch to another (the menu shows how many reviews wait
in each); the app opens that subject's Today. You only ever study the subject you're in: reviews
in the others wait until you go back to them.

Each subject has its own:

- **About you**, **weekly target** (with its own streak and week), **goals** and **depth plan**, in **Plan**;
- **colour**, in **Settings → Subjects**, and **monthly limit**, in **Settings → Spending** (the overall budget still applies);
- **folder** in your Obsidian notes.

Shared by all of them: your Claude connection and models, the overall budget, appearance, and where
your notes are kept. The first time you open a subject, a short welcome asks about you, your hours
and where to start, for that subject alone.

In **Settings → Subjects** (also on the Welcome page):

- **Switch subjects on and off.** Only subjects that are on appear in the switcher. Switching one
  off keeps everything you learned in it: its reviews wait until you switch it back on.
- **Add a subject.** Say what you want to learn, why, what you already know and how deep (about 25,
  50 or 80 topics). Claude drafts it in about two minutes; the cost is shown before you start (about
  $0.35 to $0.75, nothing extra on your Claude subscription). Then you see its tracks and topics:
  remove any you don't want, rename it, or make the whole thing lighter or deeper, and add it. A
  draft waits in Settings → Subjects if you leave. More in [SUBJECTS.md](SUBJECTS.md).
Pages and tabs only one subject uses appear only while you're in it: Interviews, and Practice's
LeetCode, Projects, Codebases and Labs belong to software engineering.

**Problem-solving subjects** (mathematics, physics) are worked out on paper, with no code:

- Early questions ask for a number or an expression, checked by its value (3/4 and 0.75 are both
  right), or what a definition's conditions are for. The answer box has a maths keyboard.
- At level 3 you solve problems choosing the method yourself. At level 4 you're shown an argument with
  one real flaw: say where it first goes wrong and why. At level 5 you write the whole proof. Any
  correct route earns full marks.

**Theory subjects** (psychology, and most you'll add) have nothing to run, so they're taught a little
differently:

- Lessons often open with a common wrong belief, say why it's wrong and give the right idea, and ask
  you to predict a classic study's result before telling you. They end with **What the evidence
  says**: each finding labelled *Well established*, *Mixed evidence*, *Contested* or *Didn't
  replicate*.
- Questions ask you to apply an idea to a short new case from the first level, not only to recall it.
- At level 4 a **study to judge**: a described study and its headline claim; say whether the claim
  follows and why (what was measured, on whom, what else could explain it). At level 5 **argue a
  case**: a short argument for a position from the evidence, answering the strongest objection. Any
  position you defend well earns full marks.
- A track with calculations (psychology's statistics) also asks for numbers, checked exactly.

## A daily session

1. On **Today**, pick a length: 30, 45, or the full plan, each with one lesson or more. Once something is due there's also
   15 minutes (a *minimum day*: your reviews, and one coding question in software engineering, with no new lesson). Today says
   about how long your choice takes: a lesson and its practice are finished once started, so it can be longer than the
   length's name. A weekly target in Plan keeps it steady rather than daily.
2. The session mixes reviews, one or two topics, and (in software engineering) a short coding block. Every other day or
   so, a 45-minute or full session also has a **LeetCode problem** on a pattern you're learning (or
   one due to re-solve): open it on LeetCode, solve it, paste your solution back for a review, or
   press **Not today**. Problems open as you learn their pattern: Easy ones once you can recall it,
   Medium once you can explain it, Hard once you can apply it. Every review is kept: on Practice →
   LeetCode, **Past reviews** beside a solved problem shows each solution you pasted and its review.
3. A new topic starts with a question before the lesson (it's fine to get it wrong: trying first
   helps the lesson land), once three of the subject's topics are at level 2: until then lessons come first. The lesson comes in 2 to 4 short parts, each with a check question.
   Under every piece of code in a lesson, **What this code does** opens a line-by-line
   explanation of it. Lessons written before this get theirs the first time you open them again
   (the explanation shows up from the next time).
4. You keep practising a level until you get **3 right in a row** (the lesson's own check questions
   don't count toward the run). Questions get harder as you go, and easier again after a miss.
   When every check in a topic's first lesson goes right first time, with no hints or guesses, you're offered a **Test out**
   there and then: two harder questions instead of the practice. Miss one and you go back to practising.
   The other way round, three misses in a new topic's first level stop it for the day: it's explained another way on a
   short card, you get two easier questions, and it comes back tomorrow.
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
   retry and a level you learn drops its remaining questions. A session on something specific counts
   the levels it set out to teach instead, and its plan lists all of them.
6. Ideas that are easy to mix up (TCP and UDP, SQL and NoSQL, prompting, RAG and fine-tuning...)
   sometimes come up together as **Tell them apart**: a few short situations, each to match to the
   idea it calls for.
7. A level's first review asks for an answer you write or work out; after that, writing one and
   picking one take turns. A right pick never counts as easy, so it can't push the next review far off.
   Reviews of levels you learned before each key idea was asked for go to the ideas you haven't shown.
   Every third review of something you've learned to apply (level 3 and up) asks you to use it:
   fix a small bug, change some code or work through a short scenario, instead of just recalling it.
8. Before a new topic, you may get a quick review of something it builds on that you learned
   recently but haven't been tested on since.
9. At the end, **Back to Today** (`Enter`) finishes. **Keep going** (`K`) goes on to
   whatever is most useful next, and says about how long it takes. There's always something: if nothing new is ready, a topic goes a level
   deeper, or reviews come early. After a codebase session it's **Keep going on <the codebase>**: its next
   batch, without going back to its page (Something else gives you the daily plan instead).

**Your first weeks in a subject.** Its starting tracks (the ones Welcome lists) come first until three of its topics are at
level 2, or a diagnostic finds you already have them. Goals you set still come before those.

**Going deeper before wider.** In sessions of 45 minutes or less, once two topics you've started are still below level 2 they're
taken further before another opens. Level 2 is what most topics need of the ones they build on, so this opens more of the
map. A Full session always opens something new, and a depth plan (next) has its own limit instead.

**Depth plan** (Plan → Depth and open topics): pick the areas you want to know deeply. They're taken to level 4 or 5;
everything else stops at level 3 (apply). To stop your learning spreading thin, new topics wait
while too many are half-finished (8 by default), and your sessions finish those instead. Today
says when that's happening.

**Ahead** (Progress) says how long until you reach every target (shelved tracks left out): at the
pace of your last four weeks, and at your weekly target. Below that it takes one track (the one
you've learned most in lately; pick another from the list) and says when it's done at today's rate,
at your weekly target, and at hours a week you type, alone or as a range like 2-3. **Fun facts**
below it add up your study time, questions answered, longest streak and the hour of day you answer
best. Practice questions get a little easier or harder to keep you right about 85% of the time, the
level where learning is fastest; Progress shows where you are.

**Daily reminder** (Plan → Rhythm): pick a time and press *Add to Calendar*. It's an event with an alert
in your own calendar, so it reminds you even when the tutor isn't open, and reaches your phone if
your calendar syncs.

While answering you rate your **confidence** (1 to 4). Being sure and wrong is flagged, because
those are the mistakes most worth fixing. **Progress → Memory and calibration** shows your accuracy at
each confidence level beside where a well-calibrated learner would be: bars short of the mark mean
you were more sure than right.

### When you're stuck

- **Hint** (`H`) opens the tutor, who guides you one step at a time without giving the answer away.
  The **Tutor** button opens the same panel whenever you like, and it stays the way you leave it: open beside
  the questions that follow, or closed until you open it again.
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
  about just that. The help opens in a side page: the right half of a wide window, with the lesson
  moved over to the left half (its corner button spreads it over the whole window, for a big
  diagram), or the whole of a narrow one. It ends with a quick question you can answer or skip (it doesn't count towards your progress).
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
- The bar at the top shows how far through you are, with about how many minutes are left. **Back** and **End** sit
  beside it; the **⋯** menu holds the rest:
  - **Not now** moves past a question and keeps it for another time, with anything you'd typed.
  - **Bad question** removes one that's broken or unclear (choose it twice).
  - **Keyboard shortcuts** lists every key.
- Code counts as right only when every test passes, including code an agent writes from your spec. If one fails,
  the mark stops at 75% however many pass, and the page says so.
- What you wrote in code, SQL or the shell is shown beside the model answer, with the lines that differ marked.
- **Dispute** a mark you think is wrong, and it's checked again. Say where your answer already makes the point: it's
  marked again exactly as you wrote it, so anything new in your note can't earn marks. The new mark counts as if it
  had been given in the first place: a won dispute counts towards learning the level like any right answer.
- Marking usually takes a few seconds, or about 15 when an answer is close to right and is marked twice. The page says
  how long it usually takes you, once it has marked a few, and does the same wherever else you wait for Claude. If it
  takes longer, it says so, and your answer stays on screen. After a minute, **Try again** sends the same answer once
  more; it still counts only once.
- After a wrong or partly right answer, **Continue** (and `Enter`) wait a second and a half, so you read why before
  moving on. A right answer moves on at once.

### Keyboard

`A`-`E` pick an option (on one, the arrow keys move to the next) · `1`-`4` submit with your confidence · `0` I don't know · `N` new to me (on a question or a lesson part) ·
`H` hint (on a lesson part: help, then `1`-`8` to pick the kind, `Esc` closes) · `Enter` continue (at the end of a session, back to Today; `K` keeps going) · `⌘↵` (`Ctrl+Enter` on Windows) leave an answer box so those keys work · `⌥←` (`Alt+←` on Windows) back a step, to read it again · `?` every shortcut ·
`⌘K` (`Ctrl+K` on Windows) jump to any page or topic, starting with the last few you had open · `1`-`7` the pages in
the rail, in order.

On a "which and why" question, `A`-`E` pick the answer and then the reason (`Esc` goes back).

Lines to put in order can be dragged, or moved by keys: `↑` `↓` go from line to line, `⌥↑` `⌥↓` (`Alt` on Windows)
move the one you're on, and `⌫` takes it out.

Interview drills take the same keys. Submitting, skipping and ending a session take two presses, so a stray click
does nothing (nor does a key held down: that counts as one press).

For maths, the symbols above an answer box insert notation (previewed as you type), `⌥M` searches
every symbol by name ("sum of", "sigma"), and `Tab` jumps to the next box in a formula.

Too much movement on screen? **Settings → Appearance → Fewer animations** turns it off (as macOS's Reduce motion
does).

## How to use it well, and why it works

The same guide is in the app: the **Guide** button at the top of every page (or **Settings → About**). There, each part's *Why it works* folds open, and **Why?** links beside questions and
lessons open the part they're about.

### Study a little most days

Open Today and press Start today’s session. Once reviews are due, fifteen minutes is a real day: it asks your most urgent ones and nothing new. A lesson with its practice takes about half an hour, and Today says about how long each length takes. Set a weekly target in Plan rather than chasing a daily streak.

*Why it works:* Memory holds far better when study is spread over many days than when the same time is crammed into one. Short, regular sessions also leave room for things to come back just before you’d forget them. (Cepeda et al. (2006), Psychological Bulletin: a review of 300+ experiments on spaced practice)

### Answer, don’t reread

Almost everything here is a question, even straight after a lesson. When you want to go over something again, answer a question on it rather than reading the lesson again.

*Why it works:* Pulling an idea out of memory strengthens it much more than seeing it again. Rereading feels productive because the page looks familiar, but familiarity isn’t the same as being able to recall it. (Dunlosky et al. (2013), Psychological Science in the Public Interest: practice testing rated most useful, rereading least)

### Say how sure you are

Each answer is submitted with how sure you are, from 1 (a guess) to 4 (certain). Be honest: the rating changes nothing about your mark. Answers you were sure of but got wrong are flagged and come back sooner.

*Why it works:* People are often more confident than they are right, and nothing in an ordinary study session shows it. Rating yourself makes the gap visible (Progress → Memory and calibration). Mistakes you were sure about are, once corrected, among the best remembered. (Butterfield & Metcalfe (2001), Journal of Experimental Psychology: Learning, Memory and Cognition)

### “I don’t know” is a good answer

Press I don’t know (or 0) when you have no idea. If you have a vague one, try a hint first. Either way you see the answer, and the idea comes back later in the session and the next day.

*Why it works:* A blind guess on a multiple-choice question can leave you remembering the wrong option as right. Saying you don’t know is honest data for the tutor, and costs you nothing. (Roediger & Marsh (2005), Journal of Experimental Psychology: Learning, Memory and Cognition)

### A question before the lesson

Once you have a few topics at level 2, a new one often starts with a question you can’t answer yet. Have a go anyway: it isn’t marked against you. Then read the lesson with your guess in mind.

*Why it works:* Trying to answer first, even wrongly, makes the lesson that follows stick better: you notice what you were missing, and the right answer has somewhere to land. (Pan & Sana (2021), Journal of Experimental Psychology: Applied)

### Why things come back

Reviews are quick questions on what you’ve learned, timed so each returns just as you’re about to forget it. The first asks you to write or work out the answer; then writing and picking take turns. A level counts as confirmed (✅) only after a review of it goes right on a later day.

*Why it works:* Recalling something just as it starts to fade does the most for it, and each successful recall lets the next gap be longer. The scheduler (FSRS) learns those gaps from your own answers. (Cepeda et al. (2008), Psychological Science: the best gap grows with how long you want to remember)

### Misses come back until right

Get a question wrong and a fresh question on the same idea comes back at the end of the session, then again next time. Miss that one too and you get a short card that explains the idea another way, with a new worked example; it’s asked again from the next day.

*Why it works:* Recalling an idea correctly once, then again in later sessions, gave students in an introductory psychology course far better memory weeks after the exam than studying it the usual way. (Rawson, Dunlosky & Sciartelli (2013), Educational Psychology Review)

### A misread isn’t a miss

Got one wrong only because you misread the question or slipped on a key, though you know the idea? Press Silly mistake beside Continue, before you move on. The answer is erased and the session carries on as if it was never asked; a review stays due and comes back another day. Don’t use it when you didn’t know the answer: that’s what the re-test is for. The topic’s page counts how many you’ve marked.

*Why it works:* A misread says nothing about what you know, but counted as a miss it would reset your run of right answers and could even take a learned level away. Only the answer still on screen can be erased, so nothing else has been built on it, and the count keeps you honest: slips that pile up on one topic may be a gap after all.

### Levels 1 to 5

Each topic has levels: 1 recall it, 2 explain it, 3 use it, 4 compare and analyse it, 5 design or argue with it. Each topic has a target level worth reaching; three right in a row learns a level, once you’ve also been right on each of its key ideas, at least once outside the lesson, and from level 3 on a question that uses the idea. Level 4 also needs right answers on two different days. Level 5 is learned by two whole answers instead (a design, an argument or a proof), both right, to different questions on different days. Long case questions say what they’re marked on, and only what the question asks for is marked.

*Why it works:* Knowing a definition and being able to use the idea are different skills, and practice on one transfers only partly to the other. Climbing the levels makes sure you practise each, and a few right answers on one corner of a topic can’t stand for the whole. (Agarwal (2019), Journal of Educational Psychology: higher-order questions transfer to higher-order tests)

### Ask for a hint, not the answer

Stuck? Press H. The tutor guides you a step at a time and never gives the answer away. With a hint, a right answer still counts as right, just for a little less. Asking what the question or a word in it means is free. On a lesson part, Help me get this offers a picture, another example or another way of saying it.

*Why it works:* Working an answer out with a nudge sticks better than reading it, as long as you aren’t left stuck for long. Step-by-step hints keep the effort with you without letting you flounder. (Bjork & Bjork (2011), “desirable difficulties”)

### Try first, or a worked example first

Lessons usually show a worked example, then ask you to do one. For tracks you know well (Plan → About you), lessons from level 2 up have you try first, then compare your attempt with the worked example.

*Why it works:* Worked examples help most when something is new; once you know a field, they slow you down and trying first teaches more. The tutor switches by how much you already know. (Kalyuga (2007), Educational Psychology Review: the expertise reversal effect)

### Telling look-alikes apart

Ideas that are easy to mix up come up together as Tell them apart: a few short situations, each to match to the idea it calls for.

*Why it works:* Mixing similar ideas forces you to notice what makes each one different, which studying them one at a time never does. It helps most exactly when the ideas are easy to confuse. (Brunmair & Richter (2019), Psychological Bulletin)

### Wrong ideas, checked on purpose

Some lessons open with a common wrong belief, say why it’s wrong, and give the right idea. If the same wrong idea shows up in two of your answers, it gets its own check questions until two are right in a row.

*Why it works:* A wrong idea doesn’t disappear when you hear the right one; both sit side by side. Naming the wrong one and showing why it fails, with both in mind at once, is what changes it. (Schroeder & Kucera (2022), Educational Psychology Review: refutation texts)

### How strong the evidence is

Lessons in theory subjects end with What the evidence says: each finding is labelled Well established, Mixed evidence, Contested or Didn’t replicate. *(theory subjects, such as psychology)*

*Why it works:* Findings differ a lot in how well they hold up, and some famous ones failed when repeated. Knowing how sure the field is matters as much as knowing what it claims. (Open Science Collaboration (2015), Science: repeating 100 psychology studies)

### Judging a study, and arguing a case

At deeper levels you’re shown a study and its headline claim, and asked whether the claim follows. At level 5 you argue a position from the evidence in a short answer. Any position you defend well earns full marks. *(theory subjects, such as psychology)*

*Why it works:* Judging evidence is the heart of a theory subject: what was measured, on whom, and whether the result really shows what’s claimed. Writing it in your own words is also where understanding shows. (APA Guidelines for the Undergraduate Psychology Major 3.0 (2023), Goal 2)

### Finding the flaw, and proving it

Work problems on paper first, then type the answer: a number, an expression or your reasoning. At level 4 you’re shown an argument with one real flaw and asked where it first goes wrong. At level 5 you write the whole proof. Any correct route earns full marks. *(problem-solving subjects, such as maths)*

*Why it works:* Following a proof and building one are different skills, and most people read a proof as fine when it isn’t. Hunting for the flaw teaches you to check each step and each condition, which is what your own proofs need. (Selden & Selden (2003), Journal for Research in Mathematics Education: undergraduates checking proofs)

### The Map and the brain

The Map shows every topic in the subject you’re in and what it needs. Regions light up as you learn. Point at a region, on the brain or in the list beside it, to see its topics you haven’t started, and at a topic to see what it needs and what it opens up; click it to see what’s missing before you can start it, or double-click to open it. T goes on to two flat views of the same map. The Graph opens on what you can start next and what each of those builds on; one press shows the whole map. The List has a line for each track, which opens to show each topic’s level and when it’s next reviewed. The labels under the brain on Today open the part of the Map they’re about.

*Why it works:* Seeing how ideas build on one another helps you know why you’re learning something now, and what it opens next.

### The depth plan and open topics

In Plan, pick up to four areas to know deeply; everything else stops at level 3. While too many topics are half-finished, your sessions finish those first (ones toward your goals, then the nearest done) and open just one new topic a week. Park a topic to set it aside. Over your limit, a topic you haven’t touched for two weeks is parked for you, unless it leads to a goal: Today says which, and you can pick it up again.

*Why it works:* Starting many things and finishing few spreads your memory thin: every half-learned topic needs reviews. Finishing before starting more keeps the load you’re carrying small.

### Breaks and Keep going

At the end of a session, Enter finishes and takes you back to Today. Keep going (or K) goes on to whatever is most useful next, and says about how long it takes: there’s always something. Stopping is fine too: nothing is lost.

*Why it works:* A level that keeps going wrong rests for a couple of days and then comes back with a lesson that explains it another way: a short break often does more than more practice that day.

### Study something specific

When you want more on one area, open Study something specific: from Today, the end of a session, a topic’s page or ⌘K. Pick topics or whole tracks and how long. To carry on with earlier picks, start them from the top of that page, for as long as you like this time. A prerequisite you might already know gets two harder questions first; pass them and its lessons are skipped. Topics you can start come first, and each other one comes right after what it builds on. The session keeps going until what it set out to learn is learned, or you end it.

*Why it works:* An idea taught before what it builds on has nothing to attach to, which is where most confusion starts. Going through only what’s missing, and only as far as your topic needs, gets you to the part you wanted soonest while each new idea still rests on the last.

### Your notes in Obsidian

Everything you learn is written as linked notes in a folder you can open in Obsidian, with a folder of its own for each subject. Each topic note has a My notes section the tutor never changes, and reads when writing your lessons. You can also add a note under any answer, right or wrong: it goes there too.

*Why it works:* Putting an idea in your own words makes you work out what it means, and what you write there steers the lessons the tutor writes for you next.

### Reviews on your phone

With the phone set up (see the phone guide), short reviews come with you. They share one database with this computer, and you switch subject at the top, as here.

*Why it works:* Reviews are short and need no lesson, so they fit into spare minutes. Keeping them on time is what keeps spacing working.

### What it costs

Claude writes your questions and lessons and marks your answers. Settings → Spending shows the cost and sets a monthly budget; or use your Claude subscription instead of API credits.

*Why it works:* Questions for tomorrow are written overnight at half price, and studying keeps working at the budget cap: only extras pause.

### Your subjects, one at a time

Each subject is its own space, with its own sessions, Today, Map, Progress, plan and colour. Switch between them from the subject’s name at the top: reviews in the others wait, and the menu shows how many. Add a subject from the same menu: say what you want to learn and how deep, and Claude drafts a map of topics in a couple of minutes, which you trim and add.

*Why it works:* The method here (questions, spacing, levels, look-alikes, wrong ideas) works for any subject. What changes is the map of what to learn, so that’s what a new subject needs. Keeping subjects apart keeps a session’s questions related, so each one builds on the last.

### Interview practice

Add an application and practise coding, system design and role questions in that company’s style, building up to whole timed questions and mock interviews. *(software engineering)*

*Why it works:* Practising in the format you’ll be tested in, under the same time pressure, carries over to the real thing far better than studying the topics alone.

### Learning a codebase

Practice → Codebases teaches a real repository: why it’s built the way it is, where things are, and how to change it, with tasks run against its own tests. *(software engineering)*

*Why it works:* Most engineering work is reading and changing code someone else wrote. Questions on a real codebase practise exactly that.

### Lessons from your mistakes

After a project or LeetCode review, Lessons worth building suggests what to learn from it; on Plan you can also ask for a lesson in your own words. Build one when you want it, study it, then go back and fix the code that showed the gap. When it has stuck, Build on this suggests the lessons that take it further. *(software engineering)*

*Why it works:* A mistake in your own work shows exactly what you’re missing, and you have somewhere to use the lesson straight away. Choosing what to build keeps your plan yours, and growing one lesson into linked topics gives each new idea something to rest on.

### Projects

Practice → Projects has builds that tie the tracks together. Each milestone is reviewed from the code in your own folder. *(software engineering)*

*Why it works:* Using several ideas together in something real is a different skill from answering about each one, and it shows what you can actually do.

## The pages

Every page is in the rail on the left, and only there: **Today**, **Map**, **Practice**,
**Progress**, **Interviews** (with software engineering on) and **Plan**, with **Settings** at the
bottom. **Guide** at the top opens [how to use it well](#how-to-use-it-well-and-why-it-works). The keys `1`-`7` jump to
them in that order, and search (`⌘K`) finds any page, tab, section or topic by name. Each thing you might
look for lives in one place: your goals in Plan, your spending in Settings, your streak on Today.

The top of the window says where you are, such as Map / Databases and data modelling / Indexes, and
each step takes you back up. `⌘K` starts with the last few places you had open in this subject, so
`⌘K` then `Enter` goes back to the one before. Your browser's Back returns to a page as you left it: at
the same spot, with what you'd typed, chosen and opened.

**Saving.** In Settings and Plan what you change saves itself, and says **Saved** beside it: a switch
or a menu at once, a number or a row of picks when you stop. Only longer writing, such as About you,
waits for its Save button. That writing, your notes and your answers are still there when you come back
to them unsaved, even if you closed the window. What can't be brought back, like removing a topic from
a draft, asks for a second press.

**Long jobs.** Curriculum and interview research, a review of your code, a lesson you asked for, project
ideas and a new subject's draft each take a minute or more. Start one and carry on: it runs while
you're elsewhere in the app. The top of the window shows what's running and what's ready, and a message
says when one is done. Click either to go to it. Pressing the button again while one runs doesn't start,
or pay for, a second. If you quit the app halfway, it says so, and you can start it again.

| Page | What it's for |
|---|---|
| **Today** | Start a session, see what's due, your frontier, this week's study and streak, your next LeetCode problem and active project, and the brain of what you know, with links to its hottest part, what's cooling and what's next on the Map |
| **Map** | Every topic and what it needs, three ways (`T` goes from one to the next). The **Brain** lights up what you know. The **Graph** opens on what you can start next and what each builds on; **Started**, one track and the **Whole map** are a press away, and the arrow keys go from topic to topic. The **List** has a line for each track, which opens to show each topic's level and next review. Click a topic on the brain or the graph to see what's missing before you can start it; double-click it to open it. `/` finds any topic by name |
| **Practice → Library** | Videos and articles the tutor found for topics you're studying: **Quick** (15 minutes or less) or **Deep dives**, one switch apart, with what you've finished folded away. Mark one done and you get a few questions on it later |
| **Practice → LeetCode** | The problems due to re-solve from scratch and what to try next, then every pattern as one row you open to see its problems (Easy ones open first, harder ones as you go deeper); a locked pattern lists the topics still to learn before it opens, each linked to its page, with how far along you are and a **Study these** button; **Past reviews** on a solved problem shows every solution you've pasted, with its score, review and code |
| **Practice → Projects** | Five builds that tie the tracks together (a notes app in the terminal, your own AI-assisted workflow, then an API, then search by meaning, then an AI tool over your notes). Each milestone is reviewed from the code in your own folder, and **Lessons worth building** under the review suggests what to learn from it (LeetCode reviews have it too); the open ones are listed on Plan, where you can also ask for a lesson in your own words. **Build** lets you change the title and what it covers, then writes the lesson; **Study it** checks what it builds on first, then teaches it, and the end screen sends you back to the code that showed the gap. **Build on this** suggests follow-on lessons, each yours to build or dismiss. **Suggest lessons** does the same for a review you had before |
| **Progress** | Levels learned over time, weekly accuracy, your best topics and the ones needing work (with **Practise** and **Relearn** buttons). **Do your levels last?** shows how often you're right the first time a level you've learned comes back, which says whether a level asks enough of you before it counts. Compared only with your own past |
| **Progress → Memory and calibration** | Questions per day, how well your confidence matches your results, how well reviews hold |
| **Plan** | What you're learning toward in this subject, a section at a time: **Rhythm** (your weekly target and daily reminder), **About you**, **Goals**, **Depth and open topics**, **Shelved** tracks, and **Research and lessons** (new topics to add, and lessons worth building) |
| **Settings** | How the app runs, a section at a time: **Claude** (your API key or subscription), **Spending** (the monthly budget, this subject's own limit, and what it went on), **How the tutor works** (which Claude model does what, and what it writes ahead), **Obsidian** (your notes), **Subjects** (this one's colour, switching subjects on and off, adding one), **Appearance**, and **About** (the guide, and Quit). A dot beside a section means it needs you |
| **Interviews** | Practice for real job applications: coding, system design and role questions in each company's style (optional, see below). Three tabs: **Applications** (yours and your past work; Add application and Import profiles are at the top), **Practice** (the ladder every drill asks at, timed mock interviews with a debrief at the end, including an AI-allowed coding round, and My questions) and **CV and scope** (your CV, and topics today's interviews don't ask) |
| **Practice → Codebases** | Learn a real code repository: why it's built the way it is, where things are, how to change it. The **reading path** there is eight small programs from *500 Lines or Less*, in order, then one real repository. Copy a chapter's command into Claude Code; the code is from 2015, so you read it, find your way through it and defend the design (optional, see below) |
| **Practice → Labs** | Practice that runs for real. The **SQL lab** gives you small tables full of the cases that catch people out (NULLs, ties, rows with no match); you write a query, **Run it** to see its result, and it's marked on what it returns. It practises the SQL topics you've learned, then teaches the next one. The **Git lab** gives you a real repository to work on (a conflict, a commit to find with git bisect, a lost commit to recover) and shows the repository afterwards. The **Debugging and incidents lab** gives you a small package whose test fails, with the real traceback: fix it, **Run tests**, and say the root cause; then logs to search for what went wrong, and a postmortem to write. The **Security lab** gives you code with a hole in it (SQL or shell injection, a path that escapes its folder, a URL fetcher that reaches inside, another user's data, a guessable token, a prompt injection): hidden tests try the attack for real, offline, and your fix must stop it without breaking what the code is for. A fix the attack still gets through is never marked even partly right |

Each topic also has its own page (from the Map or `⌘K`): its levels, your notes, lessons, and
**Test out** if you think you already know it (two hard questions; get both right and it's marked
known, up to level 4). The topics before and after it in its track are at the top, so you can walk
through a track without going back to the Map.

**Goals.** On a topic's page, **Make it a goal** and daily sessions take the topics on the way to it
first (reviews carry on as usual). **Plan → Goals** lists them, how far each is, and
removes one; it also shows the topics an active codebase or interview adds while it's active.

## Your notes in Obsidian

Everything you learn is also written as linked notes in a folder called **Personal Tutor Brain** (**SWE Brain** if you installed before the rename) in your
Documents. Open it in [Obsidian](https://obsidian.md) (free) to browse it as a map. It opens on
**Home**, which links each subject's folder: every subject has its own topics, lessons, day logs,
dashboard, mistakes and curriculum map, and **Open in Obsidian** opens the one you're in. Obsidian's
graph opens on your first subject's knowledge map, lit like the brain from dim ash to bright orange
as you learn; each subject has its own views, and *Everything* shows every note. Each dashboard has a
calendar of the last six months' study time. Each topic note
has practice questions with folded answers, your mistakes, and a **My notes** section that is yours:
the tutor never changes it, and reads it when writing your lessons. When a topic leaves the
curriculum, its note goes to Obsidian's trash, unless you've written in it.

## Costs

Claude writes your lessons and questions and marks your answers, and Anthropic charges a little for
each. Ways the app keeps that down:

- Questions for tomorrow are written overnight at half price.
- **Settings → Spending** shows what Claude has cost (by day and by feature) beside a monthly budget the app stops at.
- The subject you're in can have its own monthly limit inside that budget, set there too; at it,
  that subject's extras pause and studying keeps working.
- The spend limit you set on platform.claude.com is the hard stop.
- **Settings → Claude → Your Claude subscription**: if you pay for Claude (Pro or Max) and have
  [Claude Code](https://claude.com/claude-code) on this computer, the app can use your plan
  instead of API credits. Run `claude auth login` in Terminal once, press **Check again**,
  and switch on **Use my Claude subscription**. Each answer takes a few seconds longer, it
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
on any topic page, or when a first lesson offers it. In **Plan → About you** you can mark tracks you know well, so their lessons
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

**A level needs every key idea.** A topic's page lists its key ideas. Up to level 4, each has to be
right at least once at a level, in a lesson's checks, practice, re-tests or reviews, before the level
counts as learned. Practice goes to the ones you haven't shown yet, and the count beside a question says how
many are left. At least one right answer has to come outside the lesson, and from level 3 one has to
use the idea (a scenario, some code, a calculation) rather than describe it. Levels you'd already
learned stay learned.

**Levels 4 and 5 need two days.** They're about depth, and one good sitting doesn't show that. So
level 4 needs right answers on two different days, in practice, re-tests or reviews. Right on one day
only, a level waits: sessions move on to something else, Today lists it under **Resting**, and it's
asked again from the next day. **Test out** still marks a topic known up to level 4 in one go.

**Level 5 takes two whole answers.** Each is a design, an argument or a proof, and uses most of a
topic's key ideas at once, so you aren't asked about them one by one. Two right ones learn it, to
different questions on different days. A partly right one in between doesn't matter; a miss starts the
count again. A session asks for one a day, and you can't test out of this level.

**A level needs one answer you wrote.** Picking an option or putting lines in order can be right
from recognition, so where a level offers written, traced, worked-out or coding questions, one of
those has to be right before the level counts as learned. Levels you learned before this, or that a
diagnostic placed, stay learned: their next review asks for a written answer instead.

**Too much on the go.** In **Plan → Depth and open topics**, **Park** a topic you've started to set it aside:
it leaves your sessions and doesn't count toward your open-topic limit, and its reviews keep
coming; **Pick up again** brings it back. **Plan → Shelved** freezes whole tracks: no new
lessons and no reviews until you take them off the shelf. A level that's resting doesn't use up a
place either.

With more topics open than your limit, starting a session also parks the ones you haven't touched for
two weeks, the longest first, until you're back at the limit. Days you didn't study don't count, and a
topic that leads to one of your goals is never parked for you. Today lists what was parked for a week:
**Pick up again** gives a topic another two weeks, and studying it yourself, from the Map say, brings
it back too.

**Mistakes that keep coming back.** When the same wrong idea shows up in a second answer (in any
words), it gets its own check questions: the next day, then a few days later after a right one. Two
right in a row and it counts as fixed; if it turns up again later, it's checked again. A partly right
answer passes the check too, as long as the wrong idea isn't in it.

**Tracing practice.** If your recent "what does this print?" answers on Python are mostly wrong,
sessions add a couple of them on Python topics you've learned, until they go better. You'll see them on the topic's page, under
**Taking it slower** in Progress (where **Back to the usual pace** un-flags one), and marked 🐢 in
your Obsidian notes.

**A question is wrong.** Use **Dispute** after it's marked. If it's broken, choose **Bad question** in the **⋯** menu
(twice) to remove it.

**I missed a few days.** Nothing is lost. Reviews pile up a little; a 15-minute minimum day clears
the most urgent ones first.

**Can I change what it teaches?** Plan → Research and lessons has curriculum research: describe an area and the tutor
searches the web and proposes topics for you to approve. They wait there until you add them or clear them. Topics
added for you live in your own data, not in the app's files.
