// Typed client for the FastAPI backend.
import { CLOUD } from './mode'
import { subjectHeader } from './subjectStore'

export class ApiError extends Error {
  status: number
  code?: string
  constructor(message: string, status: number, code?: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

/** Called when the phone's deployment says to sign in (401 "auth"): go to the sign-in page. */
export function signInAgain() {
  const here = window.location.pathname + window.location.search
  if (window.location.pathname !== '/login') window.location.assign(`/login?next=${encodeURIComponent(here)}`)
}

type Sending = { headers?: Record<string, string>; signal?: AbortSignal; keepalive?: boolean }

// When this window last changed something in the app, or set about it: what it fetched before may be out of date
// (queryClient.ts).
let changed = -Infinity
export const lastChange = () => changed

/** `fetch`, for a request to the app: it notes when one changes something. */
export async function send(url: string, how: RequestInit): Promise<Response> {
  if (how.method !== 'GET') changed = Date.now()
  try {
    return await fetch(url, how)
  } finally {
    if (how.method !== 'GET') changed = Date.now() // or it may have: a reply that's lost doesn't say
  }
}

async function request<T>(method: string, path: string, body?: unknown, { headers: subject = subjectHeader(), ...how }: Sending = {}): Promise<T> {
  // Every request says which subject this device is in (subjectStore.ts): the server answers for it alone.
  const headers = { ...subject, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }
  const res = await send(`/api${path}`, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    ...how,
  })
  if (res.status === 401 && path !== '/login') {
    const data = await res.clone().json().catch(() => ({}))
    if (data.code === 'auth') signInAgain()
  }
  if (!res.ok) {
    let detail = res.statusText
    let code: string | undefined
    try {
      const data = await res.json()
      detail = readable(data.detail) ?? detail
      code = data.code
    } catch {
      // Not JSON: a proxy answering for an app that isn't there says "Bad Gateway"; say what it means.
      if ([502, 503, 504].includes(res.status)) detail = UNREACHABLE
    }
    throw new ApiError(detail, res.status, code)
  }
  return res.json() as Promise<T>
}

/** FastAPI's `detail` as a sentence: its own text, or the first problem of a validation list
 * ("budget: Input should be greater than 0"), never raw JSON. */
function readable(detail: unknown): string | undefined {
  if (typeof detail === 'string') return detail || undefined
  if (Array.isArray(detail) && detail.length) {
    const first = detail[0] as { msg?: unknown; loc?: unknown[] }
    if (typeof first?.msg !== 'string') return "The app didn't accept that."
    const field = Array.isArray(first.loc) ? first.loc.filter((p) => p !== 'body' && p !== 'query').join('.') : ''
    return field ? `${field}: ${first.msg}` : first.msg
  }
  return undefined
}

/** What to tell the learner about a failure. A request that never reached the app (the browser's
 * "Failed to fetch", "Load failed") says so in plain words. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message || 'Something went wrong.'
  if (isMissingFile(error)) return "This part didn't load. Personal Tutor may have been updated while this window was open: reload it to get the new version."
  if (error instanceof TypeError && /fetch|load failed|network/i.test(error.message)) return UNREACHABLE
  if (error instanceof Error) return error.message || 'Something went wrong.'
  return typeof error === 'string' && error ? error : 'Something went wrong.'
}

/** One of the app's own files, fetched when it's first needed, couldn't be: as Chrome, Firefox, Safari and Vite say it. */
export const isMissingFile = (error: unknown) => error instanceof Error && /dynamically imported module|importing a module script|preload CSS/i.test(error.message)

/** The request never reached the app (it isn't running, or the connection is down). */
export const isUnreachable = (error: unknown) => errorText(error) === UNREACHABLE

const UNREACHABLE = CLOUD ? "Can't reach Personal Tutor. Check your connection, then try again." : "Can't reach Personal Tutor. Check it's running, then try again."

/** A score at or above this counts as right everywhere (engine/mastery.py CORRECT_SCORE). */
export const CORRECT_SCORE = 0.8
/** Below right but at or above this, an answer is partly right: amber on screen and progress for the engine
 * (engine/mastery.py PARTLY_SCORE, its FORGOTTEN_BELOW line). Below it, a miss, scheduled as forgotten. */
export const PARTLY_SCORE = 0.6
/** Steps whose miss can be erased as a silly mistake while it's on screen (engine/slip.py SLIP_STEPS). */
export const SLIP_STEPS = ['practice', 'try_first', 'check', 'review', 'recall', 'remediation', 'retry', 'retest'] as const

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  /** `signal` stops waiting for the reply (the request may still finish on the server). */
  post: <T>(path: string, body: unknown = {}, signal?: AbortSignal) => request<T>('POST', path, body, { signal }),
  put: <T>(path: string, body: unknown, how?: Sending) => request<T>('PUT', path, body, how),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
}

/** Stream the tutor's reply (server-sent events over a POST). */
/** Stream a tutor reply; resolves with the stored reply's id (what "Add to the lesson" keeps). */
export async function streamChat(
  body: { thread: string; message: string; draft?: string; hint_level?: number; lesson_id?: number; part?: number | null },
  onText: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<{ message_id?: number }> {
  const out: { message_id?: number } = {}
  const res = await send('/api/tutor/chat', {
    method: 'POST',
    headers: { ...subjectHeader(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (!res.ok || !res.body) throw new ApiError('The tutor is unavailable right now.', res.status)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const events = buffer.split('\n\n')
    buffer = events.pop() ?? ''
    for (const ev of events) {
      const line = ev.trim()
      if (!line.startsWith('data:')) continue
      const data = JSON.parse(line.slice(5))
      if (data.error) throw new ApiError(data.error, 502)
      if (data.text) onText(data.text)
      if (data.done && typeof data.message_id === 'number') out.message_id = data.message_id
    }
  }
  return out
}

// ---------------------------------------------------------------- types

/** A tutor answer kept under a lesson part ("Add to the lesson"). `part` is the part's skill. */
export type Clarification = { id: number; topic_id: string; level: number; part: string; question: string; answer: string; created_at: string }

/** A kind of help on a lesson part ("Help me get this", engine/lesson_help.py KINDS). */
export type HelpKind = 'picture' | 'trace' | 'chart' | 'example' | 'deeper' | 'differently' | 'compare' | 'breaks'
export type HelpTrace = { title: string; columns: string[]; steps: { label: string; state: Record<string, string>; note: string; predict: string }[] }
export type HelpChart = { kind: 'line' | 'bar'; x_label: string; y_label: string; log_y: boolean; series: { name: string; points: [number, number][] }[]; notice: string }
/** One card of help on a lesson part, under the part's skill (`part`); `round` 1-2: a "Still not clear" rewrite. */
export type HelpCard = {
  id: number
  topic_id: string
  level: number
  part: string
  kind: HelpKind
  focus: string
  round: number
  item_id: number | null
  kept: boolean
  expires_at: string | null
  created_at: string
  fits: boolean
  better_kind: string
  title: string
  body_md: string
  trace: HelpTrace | null
  chart: HelpChart | null
  /** The quick question written with the card (never its answer), and your latest answer to it. */
  check: ItemPayload | null
  checked: AnswerResult | null
  /** Help asked for on this card's part since the part was last rewritten, and whether that's enough
   * to offer a rewrite of the part (lesson_help.REWRITE_AFTER). */
  part_requests: number
  rewrite_offer: boolean
}




export type Budget = {
  spent: number
  budget: number
  warn: boolean
  exceeded: boolean
  /** The subject you're in, against its own limit (none: `budget` null). Exceeding either pauses extras. */
  subject?: { id: string; spent: number; budget: number | null; warn: boolean; exceeded: boolean } | null
}

export type LessonVideo = { id: number; url: string; title: string; author: string; est_minutes: number | null; why: string }

/** A project on the fixed path (curriculum/projects.yaml). */
export type PathProject = {
  key: string
  title: string
  pitch: string
  stack: string[]
  est_hours: number | null
  milestones: number
  state: 'done' | 'active' | 'available' | 'locked'
  missing: { id: string; name: string; level: number }[]
  after_previous: boolean
  /** The project to finish first, when that's what's keeping this one locked. */
  after: string
  project_id: number | null
}

/** The depth plan's limit on open topics (curriculum/depth.py): at it, sessions take started topics deeper. */
export type Wip = { open: number; limit: number; paused: boolean }

/** What every page shows (GET /pulse): Today's light numbers. */
export type Pulse = Pick<Today, 'streak' | 'minutes_today' | 'minutes_this_week' | 'weekly_target_minutes' | 'onboarded' | 'open_session' | 'frontier'> & {
  /** Topics you could start or take further now. */
  ready: number
}

export type Today = {
  streak: number
  wip?: Wip | null
  /** Topics a session parked for you in the last week, and still parked (engine/pace.py quiet). */
  parked?: { topic_id: string; name: string }[]
  minutes_today: number
  minutes_this_week: number
  weekly_target_minutes: number
  due_reviews: number
  due_tomorrow: number
  frontier: {
    topic_id: string
    name: string
    level: number
    target: number
    /** The level a test-out asks at (null: only L5 is left, which can't be tested out of). */
    testout_level: number | null
    track: string
    in_progress: boolean
    /** On the way to one of your goals: the daily plan takes these first. */
    toward_goal: boolean
  }[]
  /** Topics you're working toward, and how many topics still stand in the way of each. */
  goals: { id: string; name: string; edge: number; target: number; to_go: number }[]
  open_session: ({ id: number; kind: string } & Progress) | null
  diagnosed_tracks: string[]
  tracks: { id: string; name: string }[]
  leetcode_due: number
  leetcode_next: LeetCodeProblem[]
  project: {
    id: number
    title: string
    next_milestone: string | null
    milestone_description: string
    milestone_acceptance: string[]
    milestones_done: number
    milestones_total: number
  } | null
  /** With no active project: the next project on the path (curriculum/projects.yaml) open to start. */
  path_next: { key: string; title: string; pitch: string; est_hours: number | null } | null
  budget: Budget
  api_key: boolean
  onboarded: boolean
  topics_done: number
  topics_total: number
  /** This week (since Monday): topics started and levels learned; new_recently: a new topic in the last 7 days. */
  pace: Pace
  /** Levels resting: after a struggle (back with a new lesson), after many answers today, or right for
   * today and asked again on a later day (`confirm`). */
  resting: Resting[]
  /** Interview prep: a drill suggestion for each active application. */
  /** own: My questions, your own collection (its page is the Interviews page). */
  interviews?: { id: number; company: string; role: string; due: number; own?: boolean; rounds: InterviewRound[]; weakest: InterviewRound; open_session_id: number | null }[]
  /** Codebases you're studying (Mac only). */
  codebases?: CodebaseSummary[]
}

export type Pace = { new_topics: number; levels: number; new_recently: boolean }
export type Resting = { topic_id: string; name: string; level: number; until: string; reason: 'struggle' | 'today' | 'confirm' }

export type TopicRef = {
  id: string; name: string; track_id: string; track: string; summary: string
  /** Its track is written in maths (subjects.is_maths): notation, the maths keyboard, and proof wording. */
  maths?: boolean
}

export type ItemPayload = {
  id: number
  kind:
    | 'mcq'
    | 'short'
    | 'predict_output'
    | 'parsons'
    | 'code'
    | 'modify'
    | 'fix'
    | 'shell'
    | 'sql'
    | 'debug'
    | 'numeric'
    | 'scenario'
    | 'review_diff'
    | 'design'
    /** Theory subjects: judge a described study's claim, and argue a position from the evidence. */
    | 'critique'
    | 'argue'
    | 'two_tier'
    | 'contrast'
    | 'prompt'
    | 'delegate'
    /** Interview drills: a reported LeetCode problem, solved there and pasted back. */
    | 'linkout'
    /** Codebases: where something is in the repo, and a flow through it in order. */
    | 'locate'
    | 'trace'
    | 'impact'
    | 'planted_bug'
    /** Codebases: a change to the real code (add a feature, fix a bug, refactor), its tests run on it. */
    | 'change'
  prompt: string
  level: number
  difficulty: number
  /** Case questions from level 3: what each marking point is on, in the question's words (never the answer). */
  marked_on?: string[]
  choices?: string[]
  /** Which-and-why questions: the reasons to choose from, after the answer. */
  reasons?: string[]
  /** A contrast: the situations to match, in order. */
  cases?: string[]
  /** Prompt problems: the visible example cases, and how outputs are checked. */
  examples?: { input: string; expected: string }[]
  check?: 'label' | 'json' | 'contains' | 'regex'

  lines?: string[]
  starter_code?: string
  /** Codebase questions: the repo, and the files and lines the question quotes (to open them). */
  repo?: string
  snippets?: { file: string; start: number; end: number }[]
  /** A planted bug: the code's first line number (its lines are in `lines`, in order). */
  first_line?: number
  /** A change task: the files it starts from (path to text), what kind of task, its time budget. */
  files?: Record<string, string>
  /** A debugging question: the failing pytest file, and the real failure it printed. */
  test_file?: string
  traceback?: string
  /** A fix or debugging question in the security lab: hidden exploit tests try an attack on your code. */
  security?: boolean
  /** The language its code is in, when not Python (it runs in Node). */
  language?: 'javascript'
  task?: 'feature' | 'bugfix' | 'refactor'
  minutes?: number
  /** Open-book questions: a short Markdown card of the facts to look up (never the answer). Reading it is
   * not a hint, and the answer gets full credit. */
  reference?: string
}

export type WorkedExample = {
  problem: string
  /** subgoal: what the step is for, a label reused across examples (lessons before Oct 2026 have none). */
  steps: { subgoal?: string; step: string; why_prompt: string; why_answer: string }[]
  final_answer: string
}

/** One small skill: a short explanation, a worked example, and the ids of its check questions. */
export type LessonPart = { skill: string; explanation_md: string; worked_example: WorkedExample; item_ids?: number[] }

export type Lesson = {
  title: string
  hook: string
  /** Lessons come in parts; older ones are a single explanation with a faded example. */
  parts?: LessonPart[]
  explanation_md?: string
  worked_example?: WorkedExample
  faded_example?: { problem: string; partial_solution: string; solution: string }
  key_takeaways: string[]
  common_mistakes: string[]
  /** Theory subjects: the research the lesson rests on, and how well each finding holds up. */
  findings?: Finding[]
}

export type FindingStrength = 'established' | 'mixed' | 'contested' | 'failed_to_replicate'
export type Finding = { claim: string; source: string; strength: FindingStrength }

/** Steps done of about how many, and roughly how many minutes are left. */
export type Progress = {
  done: number
  total: number
  minutes_left: number
  /** Earlier steps you can go back to (answered questions and lesson parts). */
  past?: number
  /** Interview drills: questions done so far (lesson parts and their checks aren't counted). */
  questions?: number
  /** A custom session: the levels it set out to learn, and how many are still to go. */
  goal?: { total: number; left: number }
  /** A codebase's timed mock: its one timer (marks are held back until the debrief). */
  mock?: MockClock
  /** What the session has added up to so far, kept with it (so resuming carries on, catch-ups included). */
  tally?: SessionTally
  /** The level the step is on: about how many more right answers it needs (null where none apply). */
  level?: LevelProgress | null
  /** The rest of the session summed up, for the "what's next" line (not in drills, mocks or a diagnostic). */
  outlook?: OutlookBlock[]
}

export type SessionTally = { right: number; learned: number }

/** About how many more right answers a level needs to be learned (engine mastery.right_to_learn):
 * clean ones; shaky, slow or hinted answers count for less. `gate` is what else it needs
 * (engine/gates.py): a right answer on each of `concepts_left` key ideas, one that applies the idea,
 * a written one, one outside the lesson, or one on a later day (a hard level, or L4 and L5). */
export type LevelProgress =
  | { level: number; learned: true }
  | { level: number; learned?: undefined; needed: number; streak: number; concepts_left?: number; gate: LevelNeed | 'concepts' | null }

/** What a level needs a right answer of, besides its key concepts (engine mastery.Gate, award.rules). L5 needs
 * two (`two_right`), then another to a different question (`later_day`, or `another` once that day has come). */
export type LevelNeed = 'applied' | 'written' | 'practice' | 'later_day' | 'two_right' | 'another'

/** One stretch of what's left in a session (engine session.outlook). */
export type OutlookBlock = {
  kind: 'new' | 'check' | 'practice' | 'review' | 'retry' | 'coding' | 'leetcode' | 'build' | 'other'
  topic_id: string | null
  name: string | null
  level: number | null
  questions: number
  lesson: boolean
  minutes: number
}

/** A topic a goal points at (GET /api/goals), and how far you are from it. */
export type GoalTopic = { id: string; name: string; track: string; edge: number; target: number; to_go: number }

/** Every goal steering daily sessions: yours, and those an active codebase or application adds. */
export type Goals = {
  own: GoalTopic[]
  automatic: { kind: 'codebase' | 'application'; name: string; link: string; topics: GoalTopic[] }[]
}

export type MockClock = { minutes: number; deadline: string; started_at: string }

/** A timed mock's debrief (engine/codebase_mock.py): every question planned, answered or not. */
export type MockDebrief = {
  minutes: number
  took: number
  out_of_time: boolean
  score: number | null
  right: number
  dropped: string[]
  questions: {
    task: string
    item_id: number
    kind: string
    prompt: string
    score: number
    verdict: string | null
    feedback: string
    missing: string[]
    minutes: number
    budget: number | null
    reached: boolean
    tests: boolean | null
  }[]
}

/** An idea a question relies on ("New to me"). phrase: where it appears in the question. */
export type Concept = { name: string; what: string; phrase: string }

/** Where you are in a catch-up (the detour to learn what a question needed). */
export type CatchupInfo = {
  id: number
  gist: string
  /** What it comes back to: a question, or a lesson part. */
  from?: 'question' | 'lesson'
  index: number
  total: number
  covered: string[]
  concepts: string[]
}

export type CatchupPlan = {
  catchup_id: number
  gist: string
  minutes: number
  saved_for_later: boolean
  from?: 'question' | 'lesson'
  /** revisit: the lesson part it came from; waiting: the question you were on behind it. */
  steps: { kind: 'new' | 'topic' | 'retry' | 'revisit' | 'waiting'; topic_id: string; topic: string; track: string; level: number; practice: number }[]
}

export type Step =
  | { type: 'complete'; summary: SessionSummary }
  | {
      type: 'lesson'
      step: StepInfo
      topic: TopicRef
      lesson: Lesson
      lesson_id: number
      style: string
      progress: Progress
      catchup?: CatchupInfo | null
      /** Your notes on this topic up to this level, lowest level first. */
      my_notes?: LearnerNote[]
      /** One short video on the topic, to watch after the lesson. */
      video?: LessonVideo | null
      /** A LeetCode problem on this topic's pattern, once it's unlocked. */
      leetcode?: LeetCodeProblem | null
    }
  | { type: 'explain'; step: StepInfo; topic: TopicRef; prompt: string; progress: Progress }
  /** An idea missed twice running, explained again (engine/lesson_help.py reteach); re-tested from tomorrow.
   * `stopped`: three misses stopped its level for today, so easier questions follow. */
  | { type: 'reteach_card'; step: StepInfo & { stopped?: boolean }; topic: TopicRef; card: HelpCard; progress: Progress }
  /** A LeetCode problem in a daily session (engine/session.py leetcode_step): solved there, pasted back. */
  | { type: 'leetcode'; step: StepInfo; topic: TopicRef; problem: LeetCodeProblem; progress: Progress }
  | {
      type: 'item'
      step: StepInfo
      context: string
      topic: TopicRef
      item: ItemPayload
      progress: Progress
      solution_revealed: boolean
      /** The resource the question is about (questions on something you read or watched). */
      source?: { title: string; url: string; kind: string } | null
      catchup?: CatchupInfo | null
      /** Practice only: the lesson for this level can be reopened. */
      has_lesson?: boolean
      /** A build task: the recent topics it combines. */
      build_topics?: string[]
      /** Practice only: you have notes on this topic you can open (counts like a hint). */
      has_notes?: boolean
      /** Already answered (you left with its marks on screen): what you answered, and the marks. */
      answer?: { response: Record<string, unknown>; result: AnswerResult } | null
      /** An interview drill's question: its round, where it comes from, its format and the exchange so far. */
      interview?: InterviewInfo
    }

/** An earlier step of the session, as it was (GET /sessions/{id}/past/{index}): read-only. */
export type PastStep = { index: number; count: number } & (
  | {
      type: 'item'
      step: StepInfo
      context: string
      topic: TopicRef
      item: ItemPayload
      /** What you answered ({} for "I don't know"). */
      response: Record<string, unknown>
      result: Pick<AnswerResult, 'attempt_id' | 'score' | 'feedback' | 'your_note' | 'note_prompts'>
    }
  | { type: 'lesson'; step: StepInfo; topic: TopicRef; lesson: Lesson }
)

/** A query's result on an SQL question's tables (runner/sql_runner.py). */
export type SqlRun = { columns: string[]; rows: unknown[][]; error: string; truncated: boolean }

/** A hands-on lab (Practice -> Labs) and the topics it practises. */
export type Lab = {
  id: string
  name: string
  questions: number
  ready: boolean
  topics: { id: string; name: string; edge: number; target: number }[]
}

export type StepInfo = {
  type: string
  topic_id: string
  level: number
  item_id?: number
  answered?: boolean
  /** Which part of the lesson (lesson and check steps). */
  part?: number
  /** A lesson part back again after its catch-up ("New to me"). */
  revisit?: boolean
  /** A check that repeats the question asked before the lesson. */
  pretest?: boolean
  /** A LeetCode step: the problem, whether it's a re-solve, and its review once pasted back. */
  slug?: string
  resolve?: boolean
  review?: { score: number; feedback: string; verdict: string }
  next_resolve?: string
  submission_id?: number
  /** The coding block's stage. */
  stage?: 'predict' | 'modify' | 'make'
  /** A re-test or re-teach card: the answer it's about. */
  of?: number
  /** Why a re-test: a question you missed, or one you got right but weren't sure of. */
  reason?: 'mistake' | 'unsure'  /** A test-out question's number (1 or 2). */
  n?: number
  /** A change to make yourself, right after delegating to an agent. */
  after_delegate?: boolean
  /** In a codebase session, the codebase topic this step is on the way to (it's a prerequisite). */
  towards?: { id: string; name: string } | null
  /** Interview drills on the ladder (engine/ladder.py): the rung it was asked at, and whether it
   * closes its unit (false: more sections of the same question follow). */
  rung?: number
  unit_end?: boolean
  /** A design question coming back after "Break it down": your draft, and that it was broken down. */
  held_answer?: Record<string, unknown>
  broken_down?: boolean
}

export type SessionSummary = {
  questions: number
  correct: number
  topics: string[]
  minutes: number
  /** Levels learned (net of any lost) and confirmed by a spaced review during the session. */
  learned?: { topic_id: string; level: number }[]
  confirmed?: { topic_id: string; level: number }[]
  known?: string[]
  unknown?: string[]
  uncertain?: string[]
  known_fraction?: number
  mock?: MockDebrief
  /** A codebase session's codebase: its Keep going carries on with it (prep: interview prep on it). */
  repo?: { slug: string; name: string; prep: boolean }
  /** A custom session ("Study something specific"): its goal, and what's left of the picks' path. */
  custom?: CustomRecap
}

export type CustomStyle = 'mixed' | 'hands_on' | 'quick'

/** What a custom session is on (engine/custom.py): topics, and tracks standing for their topics. */
export type CustomChoice = { topics: string[]; tracks: string[] }

export type CustomRecap = {
  title: string
  picks: CustomChoice
  minutes: number
  style: CustomStyle
  goal_done: number
  goal_total: number
  dropped: { topic_id: string; level: number; why: 'resting' | 'stuck'; name: string }[]
  /** Levels still to learn on the whole path, and about how long they take. */
  path_left: number
  minutes_left: number
  next: { topic_id: string; name: string; level: number } | null
  /** A session on a lesson you built, and the code to go back to. */
  built?: { title: string; studied: boolean; back_to: { kind: 'milestone' | 'leetcode'; title: string }[] }
}

export type CustomPreview = {
  title: string
  picks: { id: string; name: string; edge: number; target: number }[]
  /** Every level still to learn, in order; `in_session`: what these minutes set out to do. */
  path: { topic_id: string; name: string; track: string; level: number; check: boolean; prereq: boolean; in_session: boolean }[]
  session_minutes: number
  total_minutes: number
}

export type CustomPick = CustomChoice & {
  name: string | null
  minutes: number
  style: CustomStyle
  title: string
  levels_left: number
  minutes_left: number
}

export type PromptCaseResult = { input: string; expected: string; output: string; passed: boolean; error?: string }

/** The repo's tests and a change task's hidden checks run on your change (not run: why, in error). */
export type ChangeRun = { ran: boolean; passed: boolean; returncode: number | null; timed_out: boolean; output: string; error: string; diff: string }

export type Feedback = {
  /** "New to me": the answer is held back until you've learned the new ideas. */
  unfamiliar?: boolean
  verdict?: string
  feedback?: string
  explanation?: string
  reference_answer?: string
  correct_choice?: number
  correct_reason?: number
  /** A contrast: the right idea for each situation, and what decides it. */
  correct_cases?: number[]
  case_why?: string[]
  /** Prompt problems: your prompt run on each hidden case. */
  prompt_results?: PromptCaseResult[]
  /** Delegate: the code the agent wrote from your spec. */
  agent_code?: string
  expected_output?: string
  /** Predict the output: why an answer with the right values isn't full marks. */
  output_note?: string
  correct_lines?: string[]
  /** Locate: the places that count as right. */
  accepted?: string[]
  /** A planted bug: the changed line (1-based within the code shown), and what it really says. */
  bug_line?: number
  original?: string
  tests?: { name: string; passed: boolean; message: string }[]
  passed?: number
  total?: number
  error?: string
  output?: string
  /** Code that passed most of its tests but not all: its mark stops short of right (engine grade.FAILED_TEST_CAP). */
  capped?: boolean
  missing?: string[]
  misconceptions?: string[]
  rubric_hits?: string[]
  /** A change task: the repo's tests run on your change, and the change as a diff. */
  repo_tests?: Omit<ChangeRun, 'diff'>
  diff?: string
  /** Shell questions: what your commands printed, what the check said, and the folder afterwards. */
  shell?: { stdout: string; stderr: string; check: string; files: string; error: string; repo?: string }
  /** A debugging question: the package's tests with your fix (the diff is in `diff`). */
  debug?: Omit<ChangeRun, 'diff'>
  /** A security question: whether your code still lets the attack through. */
  exploit?: 'open' | 'blocked'
  /** An SQL question: your query's result (or its error), and what's off about it. */
  sql?: SqlRun & { note: string }
  /** Written answers: each rubric point judged on its own; the score is worked out from these. */
  points?: InterviewPointMark[]
  /** An answer first marked just short of right was marked again: both marks. Its score is their average. */
  marks?: [number, number]
  /** Interview drills: the strictness stage it was marked at, time over budget, model answers to the follow-ups. */
  stage?: number
  over_time?: { minutes: number; budget: number } | null
  /** A coding answer asked for the plan only (the ladder's first coding rung): no tests were run. */
  plan_only?: boolean
  follow_up_answers?: { question: string; answer: string }[]
}

/** A marked point. Interview points also say what they're about, the tier (1 core, 2 solid, 3 the
 * role's bar), whether it counted at this strictness, and the follow-up it was asked under. */
export type InterviewPointMark = {
  point: string
  met: 'yes' | 'mostly' | 'partly' | 'no'
  /** False: the marker found the question never asked for this, so it isn't marked. */
  asked?: boolean
  note: string
  dimension?: string
  tier?: number
  counted?: boolean
  under?: number | null
}

export type AnswerResult = {
  attempt_id?: number
  /** A timed mock: recorded, its mark held back until the debrief. */
  held?: boolean
  item_id?: number
  /** null for a question before a lesson: its answer is held back until after it. */
  score: number | null
  feedback: Feedback
  high_confidence_error?: boolean
  /** Hints it took before answering (the Hint button, opened notes, help from the tutor; asking what something means is free). */
  tutor_help?: number
  /** So many hints that a right answer doesn't show what its level still needs to see. */
  led?: boolean
  mastery: { level: number; p: number; mastered: boolean } | null
  newly_mastered: boolean
  knocked_out: [string, number][]
  next_review?: string
  diagnostic?: { questions: number; known: string[]; unknown: string[]; uncertain: string[] }
  /** Your note shown after answering, and how it relates to the question. */
  your_note?: (LearnerNote & { match: 'question' | 'part' | 'idea' | 'latest' }) | null
  /** The question from before the lesson was dropped: you just got its idea right. */
  pretest_skipped?: boolean
  /** After a miss: what to put in your own words (the points you missed). */
  note_prompts?: string[]
  /** A lesson part's question missed: the kind of help on that part most likely to help. */
  help_nudge?: { part: number; kind: HelpKind } | null
  /** A first level missed three times: explained again (`card`), some easier `questions`, then left until tomorrow (`done`). */
  pause?: { card: boolean; questions: number; done?: undefined } | { done: true }
  /** Every check in a topic's first lesson went right first time: test out of it, up to this level, instead of practising. */
  testout_offer?: { level: number } | null

  /** A test-out answer: passed (all right), failed (a miss: learn it normally), or null (more to go).
   * `waits`: passed, but its top level is a hard one, learned once it's right again on a later day. */
  testout?: { passed: boolean | null; level: number; remaining?: number; waits?: boolean }
  /** Interview drills: the interviewer's next question (the exchange isn't marked until it ends). */
  followup?: { n: number; number: number; max: number; question: string }
  /** Interview drills: the round's strictness after this answer, and when the problem comes back. */
  interview?: { stage: number; raised: boolean; round: InterviewRound; next_resolve: string | null }
  /** Interview drills on the ladder: how the unit this answer closed went, and whether you moved rung. */
  ladder?: LadderResult
  /** Interview drills, after a miss: the lesson coming next, then a similar question. */
  teaching?: { topic_id: string; level: number; name: string }
  /** Interview drills: levels this answer learned, on any topic it touched. */
  learned?: { topic_id: string; level: number; name: string }[]
  /** The session's running count after this answer. */
  tally?: SessionTally
  /** The countdown and what's next, after this answer. */
  progress?: Progress
}

export type InterviewInfo = {
  round: InterviewRound
  round_name: string
  company: string
  provenance: 'reported' | 'style' | 'general' | 'cv' | 'debrief' | 'own' | 'codebase'
  source: { title?: string; url?: string; reported_on?: string }
  /** An exchange in a codebase's session: the codebase it's about. */
  codebase?: string | null
  /** The company of the past work this question is about (a past-work entry's question), else null. */
  experience?: string | null
  /** The time budget for this question, and for the round. */
  minutes: number
  round_minutes: number
  can_run_code: boolean
  /** An AI assistant is allowed (the company's coding rounds allow one, or an AI round). */
  ai_allowed: boolean
  /** An AI-allowed round's project: changed with the assistant, marked on how you used it. */
  ai_round?: AiRoundInfo | null
  has_examples: boolean
  /** How these questions are marked: shown the first time you do this round type. */
  primer: string | null
  /** Follow-ups asked so far. */
  follow_ups: { n: number; text: string }[]
  max_follow_ups: number
  /** A design set's stage (0-4) and its name. */
  stage: number | null
  stage_name: string | null
  /** A reported LeetCode problem, solved there. */
  linkout: { slug: string; title: string; url: string } | null
  /** 1 core points, 2 adds solid ones, 3 the role's real bar. */
  strictness: number
  /** A problem back to be re-solved from scratch. */
  resolve: boolean
  /** Design and coding questions climb the interview ladder; null for role knowledge. */
  ladder: LadderInfo | null
  /** A question you added to My questions: as you wrote it. */
  original?: string | null
  /** A key-term check (engine/key_terms.py): the term's card, shown above the question. */
  key_term?: KeyTerm | null
  /** A design question's key terms: their cards, and which you've got. */
  key_terms?: KeyTerm[]
  /** A small question from "Break it down": the section it helps with ('' for a whole question). */
  breakdown?: string | null
}

/** A building block of a design question, checked before you piece it together: one term in the
 * shared catalogue, so `got` (one of its checks marked right) holds in every drill. `note`: how this
 * profile's business uses it. */
export type KeyTerm = { id: string; name: string; card: string; note?: string; got: boolean }

// ---------------------------------------------------------------- the interview ladder (engine/ladder.py)

export type LadderKind = 'design' | 'coding'

/** The help beside a question on the lower rungs: what the section is for, an outline of a good
 * answer, a checklist and the usual mistakes (curriculum/interview/guides.yaml). */
export type LadderGuide = { name: string; goal: string; skeleton: string[]; checklist: string[]; pitfalls: string[] }

export type LadderInfo = {
  kind: LadderKind
  rung: number
  name: string
  /** The top rung: one sitting, on one clock, with no help (the interviewer still answers). */
  timed: boolean
  pausable: boolean
  /** Whether the tutor's hints are offered (not at the top rung). */
  tutor: boolean
  /** A question of your own asked whole ("Do it in full now"). */
  full: boolean
  help: 'guide' | 'checklist' | null
  guide: LadderGuide | null
  checklist: string[]
  /** Earlier sections of the same design question: model answers (given) or your own. */
  context: { name: string; text: string; yours: boolean }[]
  /** A one-section question: what's settled in the sections before it. */
  givens: string
  section: number | null
  section_name: string | null
  /** Coding: plan (no code), guided, full or timed. */
  mode: 'plan' | 'guided' | 'full' | 'timed' | null
  sitting: { started_at: string; minutes: number } | null
}

export type LadderResult = {
  kind: LadderKind
  /** The unit's mark: a section, a few sections, a whole question or a problem. */
  result: number
  moved: 'up' | 'down' | null
  rung: number
  name: string
}

/** GET /interviews/ladder: where you are on each ladder. */
export type LadderSummary = Record<
  LadderKind,
  {
    rung: number
    name: string
    good: number
    poor: number
    up_after: number
    down_after: number
    marks: number[]
    rungs: { rung: number; name: string }[]
    sections?: { name: string; score: number | null; good: boolean }[]
  }
> & { taught: string[] }

/** A note in your own words, checked by Claude for accuracy. `check` is null until it's done, and
 * `checking` says it's on its way: neither, and it never ran (no key or credits at the time). */
export type LearnerNote = {
  id: number
  topic_id: string
  level: number
  text: string
  part: string
  attempt_id: number | null
  item_id: number | null
  question: string
  check: { ok: boolean; comment: string; checked_at: string } | null
  checking: boolean
  archived: boolean
  created_at: string
  updated_at: string
}

export type HardLevel = { topic_id: string; name: string; level: number; track: string; reason: string; answers: number; lapses: number }

export type TopicProgressRow = {
  topic_id: string
  name: string
  track: string
  learned: number
  confirmed: number
  target: number
  right: number | null
  answers: number
  has_notes: boolean
  misses?: number
}

export type WeekNumbers = { minutes: number; days: number; right: number | null; questions: number; learned: number }

/** The share of some answers that were right (null: there are none). */
export type Right = { right: number | null; count: number }

export type ProgressData = {
  hero: {
    learned: number
    confirmed: number
    this_week: WeekNumbers
    last_week: WeekNumbers
    right_7d: number | null
    right_prev_7d: number | null
    answers_7d: number
  }
  growth: { day: string; learned: number; confirmed: number }[]
  /** History before this day was reconstructed from your answers. */
  estimated_until: string | null
  accuracy_weekly: { week: string; right: number | null; count: number }[]
  /** Whether levels last: how often each one's first written review was right, for levels learned before and since the
   * rules for learning one got stricter (`since`), the aim, and how many reviews it takes to judge by (stats.lasting). */
  lasting: { aim: number; enough: number; since: string; before: Right; after: Right; levels: { level: number; before: Right; after: Right }[] }
  daily_minutes: { day: string; minutes: number }[]
  best_week: WeekNumbers & { week: string }
  best: TopicProgressRow[]
  worst: TopicProgressRow[]
  /** Levels ramping more slowly (engine/hard.py): not settling after many answers, or forgotten at review again and again. */
  hard: HardLevel[]
  tracks: { track_id: string; name: string; subject_id?: string; done: number; total: number; depth_fraction: number; levels_left: number }[]
  /** When the targets are reached: at your recent pace, and at your weekly target (engine/forecast.py). */
  forecast: {
    levels_left: number
    per_week: number
    weeks_at_pace: number | null
    minutes_per_level: number | null
    weeks_at_target: number | null
    weekly_minutes: number
    minutes_today: number
    /** The track you've learned most in lately, else the soonest done. */
    default_track: string | null
    tracks: { track_id: string; levels_left: number; recent: number; per_week: number; weeks: number | null }[]
  }
  /** All-time numbers for fun (engine/stats.py _facts); best_hour waits for enough answers at one hour. */
  facts: {
    total_minutes: number
    study_days: number
    questions: number
    first_right: number | null
    longest_streak: number
    current_streak: number
    best_hour: { hour: number; right: number | null; answers: number } | null
  }
  /** First-go practice right lately, against the aim (engine/difficulty.py). */
  practice_accuracy: { recent: number | null; aim: number }
  milestones: { label: string; day: string }[]
  /** Last 30 days, slowest first. */
  time_by_kind: { kind: string; answers: number; median_minutes: number; right: number | null }[]
  correct_score: number
}

export type GraphTopic = {
  id: string
  name: string
  track_id: string
  edge: number
  target: number
  state: 'done' | 'frontier' | 'learning' | 'locked' | 'ready'
  order: number
  /** Added after the curriculum's own topics (research or a catch-up): the day (YYYY-MM-DD), and why. */
  added_on: string | null
  added_from: string | null
}

/** Days a topic counts as new on the Map after it's added. */
export const NEW_DAYS = 21

export function isNew(t: { added_on: string | null }, now = new Date()) {
  if (!t.added_on) return false
  return now.getTime() - new Date(t.added_on + 'T00:00:00').getTime() < NEW_DAYS * 86_400_000
}

export type GraphData = {
  tracks: { id: string; name: string; description: string; weight: number; order: number; subject_id?: string }[]
  topics: GraphTopic[]
  edges: { from: string; to: string; level: number }[]
}

export type Resource = {
  id: number
  topic_id: string
  topic_name?: string
  /** Its topic has answers in the last two weeks (Library shows these first). */
  current?: boolean
  url: string
  title: string
  kind: string
  why: string
  est_minutes: number | null
  level: string
  free: boolean
  author: string
  status: 'todo' | 'doing' | 'done' | 'skipped'
  rating: number | null
  validated: boolean
}

/** Short enough for one sitting: up to 15 minutes, and never a course or a book. */
export function isShortResource(r: Resource) {
  if (r.kind === 'course' || r.kind === 'book') return false
  return (r.est_minutes ?? (r.kind === 'video' ? 10 : 20)) <= 15
}

export type LeetCodeProblem = {
  slug: string
  title: string
  difficulty: 'Easy' | 'Medium' | 'Hard'
  pattern: string
  topic_id: string
  premium: boolean
  status: 'todo' | 'solved'
  url: string
  review: { score?: number; feedback?: string; verdict?: string }
  unlocked: boolean
  /** The level on its topic this problem's difficulty needs: Easy 1, Medium 2, Hard 3. */
  unlocks_at: number
  due: string | null
  solved_at: string | null
}

/** What opens a locked LeetCode pattern (GET /leetcode `locked`): its topic to L1, last, after
 * everything still in the way of it, most fundamental first. `done` of `total` counts the topics
 * it builds on, itself included, that are no longer in the way. */
export type LeetCodeLock = {
  topic_id: string
  done: number
  total: number
  steps: { id: string; name: string; track: string; edge: number; needed: number; ready: boolean; shelved: boolean }[]
}

/** One solution pasted back for review, kept with its review (GET /leetcode/{slug}/submissions). */
export type LeetCodeSubmission = {
  id: number
  code: string
  minutes: number | null
  used_help: boolean
  review: { score?: number; verdict?: string; feedback?: string; rubric_hits?: string[]; missing?: string[]; misconceptions?: string[]; lessons_checked?: boolean }
  submitted_at: string
}

export type TopicDetail = {
  id: string
  name: string
  summary: string
  track_id: string; maths?: boolean
  track: string
  /** Its place in its track, and the topics either side of it, in the Map's order. */
  in_track: { nth: number; of: number; previous: { id: string; name: string } | null; next: { id: string; name: string } | null }
  key_concepts: string[]
  /** The level being learned next: the key concepts right so far, of how many it asks for (`ideas`), and what else
   * it needs (null: its own rules). */
  next_level: { level: number; shown: string[]; ideas: number; needs: LevelNeed[] } | null
  target: number
  edge: number
  levels: {
    level: number
    description: string
    p: number | null
    /** unknown | learning | hard | confirming (right so far, right again on a later day confirms it) | mastered */
    status: string
    /** Why a hard level is flagged (engine/hard.py). */
    hard_reason: string | null
    inferred: boolean
    next_review: string | null
    /** Learned and has passed a spaced review (or been credited by later work). */
    confirmed: boolean
  }[]
  prereqs: { id: string; name: string; required: number; edge: number }[]
  unlocks: { id: string; name: string }[]
  attempts: { id: number; created_at: string; kind: string; level: number; score: number; context: string; prompt: string; verdict?: string }[]
  resources: Resource[]
  explanation: { text: string; score: number; feedback: string } | null
  leetcode: LeetCodeProblem[]
  obsidian_uri: string
  /** Path projects that use this topic in a milestone ("uses") or need it to open ("needs"). */
  projects: { key: string; title: string; role: 'uses' | 'needs' }[]
  /** At its target and below L5: it can be taken deeper (L4 Analyse, L5 Design), optionally. */
  can_go_deeper: boolean
  /** The level a test-out asks at: its target, up to L4 (null: known that far). */
  testout_level: number | null
  added_on: string | null
  added_from: string | null
  /** You're working toward it: daily sessions take the path to it first. */
  goal: boolean
  /** Answers on this topic marked as silly mistakes (engine/slip.py): erased, so not in `attempts`. */
  slips: number
  /** Everything still in the way, most fundamental first; `needed` is the depth the way needs. */
  path: { id: string; name: string; track: string; edge: number; needed: number; ready: boolean }[]
}

/** A topic added after the curriculum's own (Settings lists them). */
export type AddedTopic = {
  id: string
  name: string
  track_id: string
  added_on: string | null
  because: string
  /** Nothing of yours refers to it yet, so it can come back out. */
  removable: boolean
}

export type Milestone = {
  id: number
  title: string
  description: string
  acceptance: string[]
  status: 'todo' | 'doing' | 'done'
  review: {
    summary?: string
    strengths?: string[]
    issues?: { severity: string; location: string; explanation: string; hint: string }[]
    design_questions?: string[]
    acceptance_met?: boolean[]
    passed?: boolean
    writing?: string[]
    reviewed_at?: string
    /** It's been read for lessons worth building. */
    lessons_checked?: boolean
  }
  notes: string
  topics: { id: string; name: string }[]
}

/** A lesson worth building, found in a code review (GET /lesson-suggestions). `fit`: a topic to
 * add, a level still to learn, or a refresher on one you've passed. */
export type LessonSuggestion = {
  id: number
  title: string
  covers: string[]
  level: number
  status: 'suggested' | 'dismissed' | 'built' | 'studied'
  fit: 'new' | 'learn' | 'refresh'
  topic: { id: string; name: string; edge: number } | null
  new_topic: string | null
  track: string
  /** Built: how many topics its session checks before the lesson. */
  checks_first: number
  /** Built on already: the lessons that take it further are suggestions too. */
  extended: boolean
  /** A follow-on's earlier steps that aren't built yet. */
  best_after: string[]
  /** What showed it, oldest first (request: you asked for it; follow_on: it takes a built one further). old: that milestone has been reviewed again since. */
  sources: { kind: 'milestone' | 'leetcode' | 'request' | 'follow_on'; id: number; title: string; why: string; points: number[]; old?: boolean }[]
}

export type Project = {
  id: number
  title: string
  pitch: string
  status: 'proposed' | 'active' | 'done' | 'dropped'
  est_hours: number | null
  stack: string[]
  scale_challenges: string[]
  repo_path: string
  topics: { id: string; name: string }[]
  milestones: Milestone[]
  obsidian_uri: string
}

export type Stats = {
  calibration: { confidence: number; label: string; count: number; accuracy: number | null; expected: number }[]
  activity: { day: string; questions: number; correct: number; reviews: number }[]
  retention: { reviews_30d: number; review_success: number | null; units: number; avg_retrievability: number | null }
  tracks: { track_id: string; name: string; done: number; total: number; depth_fraction: number }[]
  weak_spots: { topic_id: string; name: string; weight: number }[]
  spend: { by_day: { day: string; usd: number }[]; by_purpose: Record<string, number>; month_total: number }
  budget: Budget
  streak: number
}

/** How many tracks a depth plan may take deep (curriculum/depth.py). */
export const MAX_DEEP_TRACKS = 4

export type DepthPlan = { deep_tracks: string[]; deep_level: number; breadth_level: number; deep_weight: number; wip_limit: number }

export type SettingsData = {
  settings: {
    models: Record<string, string>
    monthly_budget_usd: number
    weekly_target_minutes: number
    server_side_fallbacks: boolean
    /** subscription: answers come from Claude Code on your Claude account (the Mac only); api: API credits. */
    claude_backend: 'api' | 'subscription'
    /** When the subscription can't answer (usage limit, signed out), use API credits if there's a key. */
    subscription_fallback: boolean
    vault_git_autocommit: boolean
    auto_find_resources: boolean
    generation_concurrency: number
    overnight_batches: boolean
    onboarded: boolean
    /** "About you": background and goals, in your words; every prompt to Claude includes it. This
     * one and those marked "this subject's" belong to the subject you're in (each its own space). */
    learner_profile: string
    /** This subject's accent colour; null: its own (GET /subjects says which). */
    accent: Accent | null
    /** This subject's own monthly limit in USD, inside the overall budget; null: none. */
    subject_budget_usd: number | null
    /** Tracks you already have a strong background in: their lessons have you try first. */
    strong_tracks: string[]
    /** The T-shape (curriculum/depth.py): deep tracks and levels, and how many topics may be open. */
    depth_plan: DepthPlan | null
    /** Tracks frozen for now: no lessons, no reviews (engine/graph.py). */
    shelved_tracks: string[]
    /** When the daily calendar reminder goes off (HH:MM, your local time). */
    reminder_time: string
  }
  models_available: string[]
}

/** How much of a session (or the session Start would create) is written ahead of time. */
export type PrepStatus = {
  kind: 'planned' | 'daily' | 'focus' | 'diagnostic' | 'custom'
  queued: number
  running: number
  workers: number
  preparing: boolean
  last_error: string | null
  ready_steps: number
  total_steps: number
  /** Of a planned session: about how long it takes, and whether anything is due (what 15 minutes is for). */
  minutes?: number
  quick?: boolean
  next_ready: boolean
  batch_pending: boolean
  overnight: { items: number; lessons: number; collected_at: string } | null
}

/** The ember brain (GET /brain): every topic with its heat (depth x recall), for the brain behind
 * the Mac's pages. `cooling`: a review of a level it's lit by is due. */
export type BrainTopic = {
  id: string
  name: string
  track_id: string
  edge: number
  target: number
  state: GraphTopic['state']
  heat: number
  recall: number
  cooling: boolean
  /** When its next review falls due (null: nothing learned in it yet). */
  next_review: string | null
  added_on: string | null
}
export type BrainData = {
  tracks: { id: string; name: string; order: number; subject_id?: string; lit: number; total: number }[]
  topics: BrainTopic[]
  edges: GraphData['edges']
  summary: { lit: number; total: number; cooling: number }
}

/** The shared database's free reading allowance this billing month (db/meter.py), estimated. */
export type Egress = {
  used_bytes: number
  quota_bytes: number
  share: number
  /** From 80%: background reads that can wait, do. */
  saver: boolean
  /** From 95%. */
  urgent: boolean
  exceeded: boolean
  computer: number
  phone: number
  since: string
  /** Supabase's own figure, typed in Settings at `read_at`; counted on from there. */
  reading_bytes: number
  read_at: string | null
  cycle_day: number
  resets_on: string
}

export type StatusData = {
  api_key: boolean
  /** Claude can be asked: an API key, or your Claude subscription chosen in Settings. */
  claude_ready?: boolean
  vault_dir: string
  vault_name: string
  vault_exists: boolean
  /** Why the Obsidian vault couldn't be written, if it couldn't. */
  vault_error: string | null
  /** Why "Open in Obsidian" can't work yet: Obsidian hasn't opened the vault folder. */
  vault_obsidian?: string | null
  onboarded: boolean
  budget: Budget
  /** local: the app on your computer. cloud: the phone's deployment (reviews only). */
  mode?: 'local' | 'cloud'
  /** Whether shell questions can run here: false with no bash (Windows without Git Bash). */
  shell?: boolean
  capabilities?: Record<string, boolean>
  /** When the Mac last wrote the vault for changes made elsewhere (vault/catchup_sync.py). */
  vault_sync?: VaultSync
  /** null: your data is a file on this computer, so nothing is metered. */
  egress?: Egress | null
  /** Which build of these pages is being served now (build.ts). null: none here (the phone's are served elsewhere). */
  build?: string | null
  /** Pages only some subjects use (interviews, codebases, projects, leetcode, labs) that the
   * subjects you study have: the nav shows only those. */
  features?: string[]
}

/** A track a beginner can start a subject with (Welcome). */
/** `opens_after`: for a start that's locked at first, the topics that open it (only sent until the subject's welcome is done). */
export type SubjectStart = { id: string; name: string; description: string; opens_after?: string[] }

/** A subject you have (GET /subjects): what it is, whether you study it, its share of your time. */
/** The accent colours a subject can have (curriculum/subjects.py ACCENTS; index.css has their values). */
export const ACCENTS = ['orange', 'violet', 'blue', 'teal', 'magenta'] as const
export type Accent = (typeof ACCENTS)[number]

export type SubjectInfo = {
  id: string
  name: string
  description: string
  style: 'theory' | 'problems' | 'hands-on'
  builtin: boolean
  active: boolean
  topics: number
  /** Topics with a review due now: shown in the switcher, as they wait while you're elsewhere. */
  due: number
  /** Its accent colour (one of ACCENTS): how you tell at a glance which subject you're in. */
  accent: Accent
  /** Whether you've been through its welcome (the first visit to a subject asks about you for it). */
  onboarded: boolean
  features: string[]
  starts: SubjectStart[]
}

export type DraftState = 'writing' | 'ready' | 'failed'

export type SubjectsData = { subjects: SubjectInfo[]; drafts: { slug: string; state: DraftState; what: string }[] }

export type DraftDepth = 'light' | 'standard' | 'deep'

/** A subject Claude is drafting, or has drafted (llm/subject_builder.py), as the wizard shows it. */
export type SubjectDraft = {
  slug: string
  state: DraftState
  error: string
  problems: string[]
  request: { what: string; why: string; known: string; depth: DraftDepth }
  subject: { name: string; description: string; style: string; goal: string } | null
  tracks: { id: string; name: string; description: string; topics: { id: string; name: string; summary: string; target_level: number }[] }[]
  counts?: { topics: number; misconceptions: number; contrasts: number }
}

/** What drafting a subject roughly costs (nothing extra on your Claude subscription). */
export type DraftEstimate = { usd: number; high?: number; subscription: boolean }

/** Claude Code on this computer (GET /settings/claude-code), for "Use my Claude subscription". */
export type ClaudeCodeStatus = { installed: boolean; signed_in: boolean; method: string | null; limited_minutes: number }

export type VaultSync = { last_synced_at: string | null; answers_waiting: number; conflicts: string[] }

/** The phone's Today (GET /api/pocket/today). */
export type PocketToday = {
  due: number
  due_on_mac: number
  early_available: number
  next_due_at: string | null
  open_session: { id: number; done: number; total: number; minutes_left: number } | null
  lengths: number[]
  streak: number
  minutes_today: number
  minutes_this_week: number
  weekly_target_minutes: number
}

/** How your code gets harder (GET /api/progression, engine/progression.py). */
export type Progression = {
  coding: { topics: number; writable: number; answers: number; make_due: boolean; last_make: string | null }
  build: {
    gate: { id: string; name: string; level: number; have: number }
    open: boolean
    every: number
    since_last: number
    done: number
  }
  path: {
    key: string
    title: string
    state: 'done' | 'active' | 'available' | 'locked'
    missing: { id: string; name: string; level: number }[]
    after: string
    est_hours: number | null
    milestones: number
  }[]
}

// ---------------------------------------------------------------- interview prep

export type InterviewRound = 'coding' | 'design' | 'knowledge'

/** An AI-allowed round (engine/interview.py is_ai_round): the files to start from, the visible tests,
 * and how often you've run them so far. */
export type AiRoundInfo = { files: Record<string, string>; example_tests: string; runs: number }

export const ROUND_NAMES: Record<InterviewRound, string> = {
  coding: 'Coding',
  design: 'System design',
  knowledge: 'Role knowledge',
}

export type ApplicationSummary = {
  id: number
  slug: string | null
  company: string
  role: string
  status: 'active' | 'archived'
  /** imported: a profile file written outside the app; researched: the in-app web research. */
  source: 'imported' | 'researched' | 'manual'
  /** Its profile has been checked, so it can be drilled and steers daily learning. */
  reviewed: boolean
  /** Your own past work, not an application: its questions also come up in your applications' drills. */
  experience: boolean
  rounds: InterviewRound[]
  focus_count: number
  created_at: string | null
  archived_at: string | null
}

/** Something today's interviews don't ask, left out of interview questions. */
export type Exclusion = { label: string; topic_ids: string[]; unless: string }

export type InterviewsList = { applications: ApplicationSummary[]; has_cv: boolean; exclusions: Exclusion[] }

// ---------------------------------------------------------------- My questions (engine/own_questions.py)

/** A row of the review list: one question as you pasted it, its round, and what you know about it. */
export type OwnDraft = { original: string; round: InterviewRound; context: string; behavioural?: boolean }

/** A question still being prepared: by the app (writing), by Claude Code (saved), or one that couldn't be (failed). */
export type OwnPending = OwnDraft & { id: string; status: 'writing' | 'saved' | 'failed'; error: string; added: string; file?: string }

/** A question ready to drill (a design question once, by its first section). */
export type OwnQuestion = {
  item_id: number
  round: InterviewRound
  kind: string
  prompt: string
  original: string
  context: string
  /** A design question: how many sections it's written in (5); null otherwise. */
  sections: number | null
  answered: number
  last_score: number | null
  prepared_by: string
}

/** GET /interviews/own. */
export type OwnList = { application_id: number | null; questions: OwnQuestion[]; pending: OwnPending[]; open_session_id: number | null; due: number }

export type InterviewProfileRound = {
  type: InterviewRound
  count: number
  minutes: number
  format: { can_run_code: boolean; ai_allowed: boolean; editor: string }
  ml: boolean
  notes: string
}

export type ReportedQuestion = {
  round: InterviewRound
  title: string
  leetcode_slug: string
  url: string
  source_title: string
  source_url: string
  reported_on: string
  topic_ids: string[]
}

export type InterviewProfile = {
  summary?: string
  level?: string
  rounds?: InterviewProfileRound[]
  focus?: { topic_id: string; round: InterviewRound; why: string }[]
  bar?: Partial<Record<InterviewRound, string>>
  reported?: ReportedQuestion[]
  proposals?: { id: string; name: string; track_id: string; summary: string; status?: string; rationale?: string }[]
  exclusion_overrides?: string[]
  sources?: { title: string; url: string; accessed: string }[]
  experience?: boolean
}

export type ApplicationDetail = ApplicationSummary & {
  job_description: string
  profile: InterviewProfile
  focus: { topic_id: string; round: InterviewRound; why: string; name: string; track: string; edge: number; target: number }[]
  researched_at: string | null
  reviewed_at: string | null
  debriefs: { held_on: string; questions: { round: InterviewRound; text: string }[] }[]
  edited_in_app: boolean
  warnings?: string[]
  /** Per round: half your recent marks (at their strictness), half the focus topics' depth. */
  readiness: Partial<Record<InterviewRound, { score: number | null; drilled: number | null; depth: number | null; answers: number; stage: number; topics: number }>>
  history: { attempt_id: number; item_id: number; round: InterviewRound; prompt: string; score: number; at: string; provenance: string }[]
  due: { item_id: number; prompt: string; due: string | null; last_score: number | null }[]
  open_session_id: number | null
}

// ---------------------------------------------------------------- codebases

export type CodebaseMode = 'breakdown' | 'concepts' | 'mastery' | 'navigate' | 'review' | 'history' | 'authorship' | 'defend' | 'critique'

export type CodebaseModeInfo = { id: CodebaseMode; name: string; blurb: string; target: number | null }

/** A place in the code (checked at the analysed commit), or a commit or PR a reason rests on. */
export type CodeEvidence = { file?: string; start?: number; end?: number; symbol?: string; commit?: string; pr?: string; url?: string; note?: string }

export type CodebaseSummary = {
  id: number
  slug: string
  name: string
  source: 'path' | 'url'
  location: string
  commit: string
  scope: string
  owner: 'me' | 'others'
  /** Its code (and anything quoting it) stays on this Mac. */
  private: boolean
  status: 'active' | 'archived'
  modes: CodebaseMode[]
  /** How deep its own topics go with these modes; null: none of them study its topics. */
  target: number | null
  headline: string
  progress: { topics: { total: number; done: number }; concepts: { total: number; done: number } }
  /** The curriculum track it's folded into (this app's own code), else null. */
  folded_into?: string | null
  /** The interview past-work entry it's linked to. */
  application_id?: number | null
  imported_at: string | null
  created_at: string | null
}

export type CodebaseCommands = { add: string; update: string; top_up: string }

export type ReadingChapter = {
  id: string
  title: string
  author: string
  folder: string
  weeks: number
  why: string
  topics: { id: string; name: string }[]
  command: string | null
  status: 'next' | 'reading' | 'done' | 'waiting' | 'later'
  slug: string | null
}

export type ReadingPath = { book: string; url: string; chapters: ReadingChapter[] }

export type CodebasesList = {
  codebases: CodebaseSummary[]
  modes: CodebaseModeInfo[]
  folder: string
  commands: CodebaseCommands
  reading_path?: ReadingPath
}

export type Snippet = { file: string; start: number; end: number; text: string; lang: string }

export type CodebaseModule = {
  id: string
  name: string
  role: string
  paths: string[]
  depends_on: string[]
  key_files: (CodeEvidence & { why: string })[]
  deep_dive: string
  snippets: Snippet[]
}

export type Provenance = 'documented' | 'history' | 'inferred'

export type CodebaseBreakdown = {
  overview: {
    one_line: string
    what_it_does: string
    stack: { name: string; why: string; evidence: CodeEvidence[] }[]
    glossary: { term: string; meaning: string }[]
  } | null
  architecture: {
    summary: string
    diagram: string
    modules: CodebaseModule[]
    reading_order: { module?: string; file?: string; start?: number; end?: number; why: string }[]
  } | null
  flows: { id: string; name: string; trigger: string; steps: (CodeEvidence & { what: string })[]; diagram: string }[] | null
  decisions: {
    id: string
    title: string
    decision: string
    why: string
    provenance: Provenance
    evidence: CodeEvidence[]
    alternatives: string[]
    tradeoffs: string[]
  }[] | null
  risks: { title: string; severity: 'low' | 'medium' | 'high'; why: string; what_to_check: string; where: CodeEvidence[] }[] | null
  review_checklist: string[] | null
  history: CodebaseHistory | null
}

/** Every commit up to the analysed one, grouped into eras. Sha, date, subject and files come from git. */
export type CodebaseCommit = {
  sha: string
  date: string
  subject: string
  files: string[]
  what: string
  why: string
  provenance: Provenance
  pr?: string
}
export type CodebaseHistory = {
  summary: string
  covered: number
  total: number
  eras: { id: string; name: string; summary: string; decisions: string[]; commits: CodebaseCommit[] }[]
}

export type CodebaseTopic = {
  id: string
  name: string
  summary: string
  edge: number
  target: number
  state: string
  kind?: string | null
  module?: string | null
  needs: { topic_id: string; name: string; level: number }[]
}

/** Whether change tasks can run its tests: named in its profile, and prepared at its commit. */
export type CodebaseTests = { configured: boolean; prepared: boolean; stale: boolean; command: string; setup: string; prepared_at: string | null }

export type CodebaseTaskType = 'feature' | 'bugfix' | 'refactor' | 'review' | 'defend' | 'authorship' | 'history' | 'navigate'

/** How you're doing on a set of codebase questions: a question you haven't answered counts as 0. */
export type CodebaseTally = { questions: number; answered: number; right: number; score: number | null }

/** Interview prep (engine/codebase_prep.py): the task types you picked, how ready you are for
 * each, and how much of the codebase you've covered. */
export type CodebasePrep = {
  tasks: CodebaseTaskType[]
  skeptical: boolean
  set: boolean
  task_types: ({ id: CodebaseTaskType; name: string; blurb: string; mode: CodebaseMode } & CodebaseTally)[]
  coverage: ({ kind: 'module' | 'flow' | 'decision' | 'era'; id: string; name: string; topics: { id: string; name: string }[]; edge: number; target: number } & CodebaseTally)[]
  lengths: number[]
  mock_lengths: number[]
}

export type CodebasePath = {
  towards: { id: string; name: string }
  steps: { id: string; name: string; edge: number; need: number }[]
  levels_left: number
}

export type CodebaseDetail = CodebaseSummary & {
  breakdown: CodebaseBreakdown
  tests: CodebaseTests
  prep: CodebasePrep
  past_work: { id: number; company: string; role: string }[]
  questions_by_mode: Partial<Record<CodebaseMode, number>>
  proposals: { id: string; name: string; summary: string; status?: string; rationale?: string }[]
  topics: CodebaseTopic[]
  concepts: (CodebaseTopic & { why: string; where: CodeEvidence[] })[]
  /** What its sessions teach before its next own topic opens: curriculum topics in neither list,
   * most fundamental first (null while that topic is open). */
  on_the_way: CodebasePath | null
  stock: { topic_id: string; level: number; questions: number; unseen: number; lesson: boolean; needs_topup: boolean }[]
  modes_available: CodebaseModeInfo[]
  commands: CodebaseCommands
  studies_topics: boolean
}

/** What you can change about a codebase (PATCH /codebases/<slug>). */
export type CodebasePatch = Partial<Pick<CodebaseDetail, 'status' | 'modes' | 'private' | 'application_id'>> & {
  prep_tasks?: CodebaseTaskType[]
  skeptical?: boolean
}

/** What each long job is (engine/jobs.py; what the app says of each: jobs.ts). */
export type JobKind = 'curriculum_research' | 'interview_research' | 'lesson_build' | 'milestone_review' | 'project_ideas' | 'subject_draft'

/** A long job you can leave running (GET /jobs lists the last one about each thing). */
export type Job<R = unknown> = {
  id: string
  kind: JobKind
  /** The id of what it's about; the subject's, for one about all of it. */
  about: string
  subject: string | null
  title: string
  started: string
  finished: string | null
  /** What it gave is kept nowhere else, until it's used. */
  keep: boolean
  /** `stopped`: the app was closed before it finished. */
  state: 'running' | 'done' | 'failed' | 'stopped'
  seen: boolean
  error: string
  code: string
  /** From the last run that gave one. */
  result: R | null
}

/** Topics started and not finished, and those parked (GET /open-topics). */
export type OpenTopic = { topic_id: string; name: string; track: string; edge: number; target: number }
export type OpenTopics = { open: OpenTopic[]; parked: OpenTopic[]; counted: number; limit: number | null }
