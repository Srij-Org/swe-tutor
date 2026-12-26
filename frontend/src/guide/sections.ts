// The in-app guide (/guide): how to use each part of the tutor well, and why it works. Plain data so
// the page, the "Why?" links beside features (`WhyLink`) and docs/GUIDE.md ("How to use it well")
// all say the same things; tests check every link's id exists and every section is in the doc.
import type { Feature } from '../components/nav'

export type GuideSection = {
  id: string
  title: string
  /** Shown under "Getting started"; the rest only under "Every feature". */
  start?: boolean
  /** Only while an active subject has this (Interviews, Codebases, Projects). */
  feature?: Feature
  /** Only while you study a subject of this style: theory (such as psychology) or problems (such as maths). */
  style?: 'theory' | 'problems'
  /** How to use it: short and practical. */
  how: string
  /** Why it works, in plain words. */
  why: string
  /** One source for the why, when it rests on research. */
  source?: string
}

export const SECTIONS: GuideSection[] = [
  {
    id: 'daily-habit',
    title: 'Study a little most days',
    start: true,
    how: 'Open Today and press Start today’s session. Once reviews are due, fifteen minutes is a real day: it asks your most urgent ones and nothing new. A lesson with its practice takes about half an hour, and Today says about how long each length takes. Set a weekly target in Plan rather than chasing a daily streak.',
    why: 'Memory holds far better when study is spread over many days than when the same time is crammed into one. Short, regular sessions also leave room for things to come back just before you’d forget them.',
    source: 'Cepeda et al. (2006), Psychological Bulletin: a review of 300+ experiments on spaced practice',
  },
  {
    id: 'answer-dont-reread',
    title: 'Answer, don’t reread',
    start: true,
    how: 'Almost everything here is a question, even straight after a lesson. When you want to go over something again, answer a question on it rather than reading the lesson again.',
    why: 'Pulling an idea out of memory strengthens it much more than seeing it again. Rereading feels productive because the page looks familiar, but familiarity isn’t the same as being able to recall it.',
    source: 'Dunlosky et al. (2013), Psychological Science in the Public Interest: practice testing rated most useful, rereading least',
  },
  {
    id: 'confidence',
    title: 'Say how sure you are',
    start: true,
    how: 'Each answer is submitted with how sure you are, from 1 (a guess) to 4 (certain). Be honest: the rating changes nothing about your mark. Answers you were sure of but got wrong are flagged and come back sooner.',
    why: 'People are often more confident than they are right, and nothing in an ordinary study session shows it. Rating yourself makes the gap visible (Progress → Memory and calibration). Mistakes you were sure about are, once corrected, among the best remembered.',
    source: 'Butterfield & Metcalfe (2001), Journal of Experimental Psychology: Learning, Memory and Cognition',
  },
  {
    id: 'dont-know',
    title: '“I don’t know” is a good answer',
    start: true,
    how: 'Press I don’t know (or 0) when you have no idea. If you have a vague one, try a hint first. Either way you see the answer, and the idea comes back later in the session and the next day.',
    why: 'A blind guess on a multiple-choice question can leave you remembering the wrong option as right. Saying you don’t know is honest data for the tutor, and costs you nothing.',
    source: 'Roediger & Marsh (2005), Journal of Experimental Psychology: Learning, Memory and Cognition',
  },
  {
    id: 'pretest',
    title: 'A question before the lesson',
    start: true,
    how: 'Once you have a few topics at level 2, a new one often starts with a question you can’t answer yet. Have a go anyway: it isn’t marked against you. Then read the lesson with your guess in mind.',
    why: 'Trying to answer first, even wrongly, makes the lesson that follows stick better: you notice what you were missing, and the right answer has somewhere to land.',
    source: 'Pan & Sana (2021), Journal of Experimental Psychology: Applied',
  },
  {
    id: 'spacing',
    title: 'Why things come back',
    start: true,
    how: 'Reviews are quick questions on what you’ve learned, timed so each returns just as you’re about to forget it. The first asks you to write or work out the answer; then writing and picking take turns. A level counts as confirmed (✅) only after a review of it goes right on a later day.',
    why: 'Recalling something just as it starts to fade does the most for it, and each successful recall lets the next gap be longer. The scheduler (FSRS) learns those gaps from your own answers.',
    source: 'Cepeda et al. (2008), Psychological Science: the best gap grows with how long you want to remember',
  },
  {
    id: 'retests',
    title: 'Misses come back until right',
    start: true,
    how: 'Get a question wrong and a fresh question on the same idea comes back at the end of the session, then again next time. Miss that one too and you get a short card that explains the idea another way, with a new worked example; it’s asked again from the next day.',
    why: 'Recalling an idea correctly once, then again in later sessions, gave students in an introductory psychology course far better memory weeks after the exam than studying it the usual way.',
    source: 'Rawson, Dunlosky & Sciartelli (2013), Educational Psychology Review',
  },
  {
    id: 'silly-mistakes',
    title: 'A misread isn’t a miss',
    how: 'Got one wrong only because you misread the question or slipped on a key, though you know the idea? Press Silly mistake beside Continue, before you move on. The answer is erased and the session carries on as if it was never asked; a review stays due and comes back another day. Don’t use it when you didn’t know the answer: that’s what the re-test is for. The topic’s page counts how many you’ve marked.',
    why: 'A misread says nothing about what you know, but counted as a miss it would reset your run of right answers and could even take a learned level away. Only the answer still on screen can be erased, so nothing else has been built on it, and the count keeps you honest: slips that pile up on one topic may be a gap after all.',
  },
  {
    id: 'levels',
    title: 'Levels 1 to 5',
    start: true,
    how: 'Each topic has levels: 1 recall it, 2 explain it, 3 use it, 4 compare and analyse it, 5 design or argue with it. Each topic has a target level worth reaching; three right in a row learns a level, once you’ve also been right on each of its key ideas, at least once outside the lesson, and from level 3 on a question that uses the idea. Level 4 also needs right answers on two different days. Level 5 is learned by two whole answers instead (a design, an argument or a proof), both right, to different questions on different days. Long case questions say what they’re marked on, and only what the question asks for is marked.',
    why: 'Knowing a definition and being able to use the idea are different skills, and practice on one transfers only partly to the other. Climbing the levels makes sure you practise each, and a few right answers on one corner of a topic can’t stand for the whole.',
    source: 'Agarwal (2019), Journal of Educational Psychology: higher-order questions transfer to higher-order tests',
  },
  {
    id: 'hints',
    title: 'Ask for a hint, not the answer',
    start: true,
    how: 'Stuck? Press H. The tutor guides you a step at a time and never gives the answer away. With a hint, a right answer still counts as right, just for a little less. Asking what the question or a word in it means is free. On a lesson part, Help me get this offers a picture, another example or another way of saying it.',
    why: 'Working an answer out with a nudge sticks better than reading it, as long as you aren’t left stuck for long. Step-by-step hints keep the effort with you without letting you flounder.',
    source: 'Bjork & Bjork (2011), “desirable difficulties”',
  },
  {
    id: 'try-first',
    title: 'Try first, or a worked example first',
    how: 'Lessons usually show a worked example, then ask you to do one. For tracks you know well (Plan → About you), lessons from level 2 up have you try first, then compare your attempt with the worked example.',
    why: 'Worked examples help most when something is new; once you know a field, they slow you down and trying first teaches more. The tutor switches by how much you already know.',
    source: 'Kalyuga (2007), Educational Psychology Review: the expertise reversal effect',
  },
  {
    id: 'lookalikes',
    title: 'Telling look-alikes apart',
    how: 'Ideas that are easy to mix up come up together as Tell them apart: a few short situations, each to match to the idea it calls for.',
    why: 'Mixing similar ideas forces you to notice what makes each one different, which studying them one at a time never does. It helps most exactly when the ideas are easy to confuse.',
    source: 'Brunmair & Richter (2019), Psychological Bulletin',
  },
  {
    id: 'misconceptions',
    title: 'Wrong ideas, checked on purpose',
    how: 'Some lessons open with a common wrong belief, say why it’s wrong, and give the right idea. If the same wrong idea shows up in two of your answers, it gets its own check questions until two are right in a row.',
    why: 'A wrong idea doesn’t disappear when you hear the right one; both sit side by side. Naming the wrong one and showing why it fails, with both in mind at once, is what changes it.',
    source: 'Schroeder & Kucera (2022), Educational Psychology Review: refutation texts',
  },
  {
    id: 'evidence',
    title: 'How strong the evidence is',
    style: 'theory',
    how: 'Lessons in theory subjects end with What the evidence says: each finding is labelled Well established, Mixed evidence, Contested or Didn’t replicate.',
    why: 'Findings differ a lot in how well they hold up, and some famous ones failed when repeated. Knowing how sure the field is matters as much as knowing what it claims.',
    source: 'Open Science Collaboration (2015), Science: repeating 100 psychology studies',
  },
  {
    id: 'judging-studies',
    title: 'Judging a study, and arguing a case',
    style: 'theory',
    how: 'At deeper levels you’re shown a study and its headline claim, and asked whether the claim follows. At level 5 you argue a position from the evidence in a short answer. Any position you defend well earns full marks.',
    why: 'Judging evidence is the heart of a theory subject: what was measured, on whom, and whether the result really shows what’s claimed. Writing it in your own words is also where understanding shows.',
    source: 'APA Guidelines for the Undergraduate Psychology Major 3.0 (2023), Goal 2',
  },
  {
    id: 'proofs',
    title: 'Finding the flaw, and proving it',
    style: 'problems',
    how: 'Work problems on paper first, then type the answer: a number, an expression or your reasoning. At level 4 you’re shown an argument with one real flaw and asked where it first goes wrong. At level 5 you write the whole proof. Any correct route earns full marks.',
    why: 'Following a proof and building one are different skills, and most people read a proof as fine when it isn’t. Hunting for the flaw teaches you to check each step and each condition, which is what your own proofs need.',
    source: 'Selden & Selden (2003), Journal for Research in Mathematics Education: undergraduates checking proofs',
  },
  {
    id: 'map',
    title: 'The Map and the brain',
    how: 'The Map shows every topic in the subject you’re in and what it needs. Regions light up as you learn. Point at a region, on the brain or in the list beside it, to see its topics you haven’t started, and at a topic to see what it needs and what it opens up; click it to see what’s missing before you can start it, or double-click to open it. T goes on to two flat views of the same map. The Graph opens on what you can start next and what each of those builds on; one press shows the whole map. The List has a line for each track, which opens to show each topic’s level and when it’s next reviewed. The labels under the brain on Today open the part of the Map they’re about.',
    why: 'Seeing how ideas build on one another helps you know why you’re learning something now, and what it opens next.',
  },
  {
    id: 'depth-plan',
    title: 'The depth plan and open topics',
    how: 'In Plan, pick up to four areas to know deeply; everything else stops at level 3. While too many topics are half-finished, your sessions finish those first (ones toward your goals, then the nearest done) and open just one new topic a week. Park a topic to set it aside. Over your limit, a topic you haven’t touched for two weeks is parked for you, unless it leads to a goal: Today says which, and you can pick it up again.',
    why: 'Starting many things and finishing few spreads your memory thin: every half-learned topic needs reviews. Finishing before starting more keeps the load you’re carrying small.',
  },
  {
    id: 'keep-going',
    title: 'Breaks and Keep going',
    how: 'At the end of a session, Enter finishes and takes you back to Today. Keep going (or K) goes on to whatever is most useful next, and says about how long it takes: there’s always something. Stopping is fine too: nothing is lost.',
    why: 'A level that keeps going wrong rests for a couple of days and then comes back with a lesson that explains it another way: a short break often does more than more practice that day.',
  },
  {
    id: 'study-specific',
    title: 'Study something specific',
    how: 'When you want more on one area, open Study something specific: from Today, the end of a session, a topic’s page or ⌘K. Pick topics or whole tracks and how long. To carry on with earlier picks, start them from the top of that page, for as long as you like this time. A prerequisite you might already know gets two harder questions first; pass them and its lessons are skipped. Topics you can start come first, and each other one comes right after what it builds on. The session keeps going until what it set out to learn is learned, or you end it.',
    why: 'An idea taught before what it builds on has nothing to attach to, which is where most confusion starts. Going through only what’s missing, and only as far as your topic needs, gets you to the part you wanted soonest while each new idea still rests on the last.',
  },
  {
    id: 'obsidian',
    title: 'Your notes in Obsidian',
    how: 'Everything you learn is written as linked notes in a folder you can open in Obsidian, with a folder of its own for each subject. Each topic note has a My notes section the tutor never changes, and reads when writing your lessons. You can also add a note under any answer, right or wrong: it goes there too.',
    why: 'Putting an idea in your own words makes you work out what it means, and what you write there steers the lessons the tutor writes for you next.',
  },
  {
    id: 'phone',
    title: 'Reviews on your phone',
    how: 'With the phone set up (see the phone guide), short reviews come with you. They share one database with this computer, and you switch subject at the top, as here.',
    why: 'Reviews are short and need no lesson, so they fit into spare minutes. Keeping them on time is what keeps spacing working.',
  },
  {
    id: 'costs',
    title: 'What it costs',
    how: 'Claude writes your questions and lessons and marks your answers. Settings → Spending shows the cost and sets a monthly budget; or use your Claude subscription instead of API credits.',
    why: 'Questions for tomorrow are written overnight at half price, and studying keeps working at the budget cap: only extras pause.',
  },
  {
    id: 'subjects',
    title: 'Your subjects, one at a time',
    how: 'Each subject is its own space, with its own sessions, Today, Map, Progress, plan and colour. Switch between them from the subject’s name at the top: reviews in the others wait, and the menu shows how many. Add a subject from the same menu: say what you want to learn and how deep, and Claude drafts a map of topics in a couple of minutes, which you trim and add.',
    why: 'The method here (questions, spacing, levels, look-alikes, wrong ideas) works for any subject. What changes is the map of what to learn, so that’s what a new subject needs. Keeping subjects apart keeps a session’s questions related, so each one builds on the last.',
  },
  {
    id: 'interviews',
    title: 'Interview practice',
    feature: 'interviews',
    how: 'Add an application and practise coding, system design and role questions in that company’s style, building up to whole timed questions and mock interviews.',
    why: 'Practising in the format you’ll be tested in, under the same time pressure, carries over to the real thing far better than studying the topics alone.',
  },
  {
    id: 'codebases',
    title: 'Learning a codebase',
    feature: 'codebases',
    how: 'Practice → Codebases teaches a real repository: why it’s built the way it is, where things are, and how to change it, with tasks run against its own tests.',
    why: 'Most engineering work is reading and changing code someone else wrote. Questions on a real codebase practise exactly that.',
  },
  {
    id: 'lessons-from-mistakes',
    title: 'Lessons from your mistakes',
    feature: 'projects',
    how: 'After a project or LeetCode review, Lessons worth building suggests what to learn from it; on Plan you can also ask for a lesson in your own words. Build one when you want it, study it, then go back and fix the code that showed the gap. When it has stuck, Build on this suggests the lessons that take it further.',
    why: 'A mistake in your own work shows exactly what you’re missing, and you have somewhere to use the lesson straight away. Choosing what to build keeps your plan yours, and growing one lesson into linked topics gives each new idea something to rest on.',
  },
  {
    id: 'projects',
    title: 'Projects',
    feature: 'projects',
    how: 'Practice → Projects has builds that tie the tracks together. Each milestone is reviewed from the code in your own folder.',
    why: 'Using several ideas together in something real is a different skill from answering about each one, and it shows what you can actually do.',
  },
]

export const SECTION_IDS = new Set(SECTIONS.map((s) => s.id))

/** Set once you've opened the guide: until then, the end of a session offers it. */
export const GUIDE_SEEN_KEY = 'tutor.guideSeen'

export function guideSeen(): boolean {
  try {
    return localStorage.getItem(GUIDE_SEEN_KEY) !== null
  } catch {
    return true
  }
}

export function markGuideSeen() {
  try {
    localStorage.setItem(GUIDE_SEEN_KEY, '1')
  } catch {
    // private mode: it's offered again next time, which is harmless
  }
}
