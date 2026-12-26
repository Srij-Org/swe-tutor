import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeft, Ban, Bot, CheckCircle2, Coffee, Flag, Keyboard, MoreHorizontal, SkipForward, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { duration, goalText } from '../customSession'
import { useTitle } from '../title'
import { api, ApiError, type AnswerResult, type PastStep, type SessionSummary, type Step, type StepInfo } from '../api'
import { InterviewStep } from '../components/session/InterviewStep'
import { ItemStep } from '../components/session/ItemStep'
import { WaitingForStep } from '../components/Preparation'
import { CatchupBanner } from '../components/session/Catchup'
import { LookingBackBar, PastStepView } from '../components/session/PastStep'
import { StepPaused } from '../components/session/paused'
import { BootLine } from '../components/session/BootLine'
import { useFocusMode } from '../components/session/useFocusMode'
import { SessionLight, signal } from '../components/SessionLight'
import { CompleteView, ExplainStep, LessonStep, type MasteredLevel } from '../components/session/LessonStep'
import { ReteachStep } from '../components/session/LessonHelp'
import { LeetCodeStep } from '../components/session/LeetCodeStep'
import { ShortcutsOverlay } from '../components/session/ShortcutsOverlay'
import { SessionOutlook } from '../components/session/SessionOutlook'
import { MathsNotation } from '../components/math/notation'
import { MoreMenu } from '../components/session/MoreMenu'
import { TutorPanel, useTutor } from '../components/Tutor'
import type { KeepTarget } from '../components/session/Clarifications'
import { ARMED, ArmedNote, Button, ErrorBox, ProgressBar, Spinner, Tip, useTwoStep } from '../components/ui'
import { island } from '../components/Island'
import { CLOUD } from '../mode'
import { acting, typing, useDismiss, usePageKeys } from '../focus'
import { altChord } from '../platform'
import { clearDrafts, itemDraftKey, moveDraft, parkedKey, sessionScope, stepScope } from '../drafts'
import { MockClock } from '../components/session/Mock'
import { useStudyClock } from '../components/session/useStudyClock'
import { plural } from '../text'
import { timed } from '../waits'

// A short quiet rest after a stretch of study helps it consolidate (Dewar et al., 2012), and two
// shorter stretches beat one long one.
const BREAK_AFTER_MS = 40 * 60 * 1000
// The next step is nearly always written already: only a wait longer than this says it's a wait.
const WAIT_SAYS_SO_MS = 300
// Wide enough for the tutor beside the question (Tailwind's lg).
const WIDE = '(min-width: 1024px)'
const isWide = () => window.matchMedia(WIDE).matches

// Whether you left the tutor open beside your questions, remembered in this browser. Only your opening and closing
// it count: it never opens itself, except to show a hint you asked for, and then for that step only.
const TUTOR_KEY = 'tutor.beside'

function tutorLeftOpen(): boolean {
  try {
    return localStorage.getItem(TUTOR_KEY) === '1'
  } catch {
    return false
  }
}

function leaveTutor(open: boolean) {
  try {
    localStorage.setItem(TUTOR_KEY, open ? '1' : '0')
  } catch {
    // applies for this visit only
  }
}

/** Questions you work at (code, a design, a review, a prompt) get a wide workspace. Everything else is read: lessons,
 * explanations and short answers sit in a narrow column at reading size. */
const WORKSPACE = new Set(['code', 'modify', 'fix', 'shell', 'sql', 'debug', 'design', 'argue', 'review_diff', 'prompt', 'delegate'])
export function stepLayout(step: Step | undefined): 'workspace' | 'reading' {
  if (step?.type !== 'item') return 'reading'
  // Interview code, link-outs and system design (with its diagram) are worked at too.
  if (step.interview && (step.item.kind === 'linkout' || step.interview.round !== 'knowledge')) return 'workspace'
  return WORKSPACE.has(step.item.kind) ? 'workspace' : 'reading'
}

/** A drill's step (an interview question, or a lesson after a miss): drills are open-ended. */
function inDrill(step: Step | undefined): boolean {
  return (step?.type === 'item' && !!step.interview) || (step?.type === 'lesson' && !!(step.step as { interview?: number }).interview)
}

/** True once `on` has lasted this long. */
function useLasting(on: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false)
  useEffect(() => {
    if (!on) return
    const t = window.setTimeout(() => setLasted(true), ms)
    return () => {
      window.clearTimeout(t)
      setLasted(false)
    }
  }, [on, ms])
  return on && lasted
}

function BreakNudge() {
  const [since, setSince] = useState(() => Date.now())
  const [due, setDue] = useState(false)
  useEffect(() => {
    const timer = window.setInterval(() => setDue(Date.now() - since >= BREAK_AFTER_MS), 30_000)
    return () => window.clearInterval(timer)
  }, [since])
  if (!due) return null
  const restart = () => {
    setSince(Date.now())
    setDue(false)
  }
  return (
    <div className="mb-5 flex flex-wrap items-center gap-3 border border-accent/30 bg-accent-soft/40 p-4 text-sm">
      <Coffee className="h-5 w-5 shrink-0 text-accent" />
      <p className="min-w-0 flex-1">
        <span className="font-medium">40 minutes in: time for a 5-minute break.</span>{' '}
        <span className="text-muted">Away from the screen (a walk, or just sit). A short rest helps what you've learned settle.</span>
      </p>
      <Button size="sm" onClick={restart}>
        Back from my break
      </Button>
      <Button size="sm" variant="ghost" onClick={restart}>
        Not now
      </Button>
    </div>
  )
}

/** What this sitting has added up to: right answers and levels learned. It only ever counts up:
 * a run that resets on a miss rewards avoiding misses, and with them hints and an honest "I don't
 * know", when about one answer in six being wrong is where learning is fastest (Wilson et al., 2019). */
function Tally({ right, learned }: { right: number; learned: number }) {
  if (right < 1 && learned < 1) return null
  // Quiet: a readout that changes when you answer, and nothing that moves.
  return (
    <Tip className="items-center gap-3 font-mono text-xs text-muted tabular-nums" text="This session so far, catch-ups included">
      <span className="inline-flex items-center gap-1.5">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span className="text-text">{right}</span> right
      </span>
      {learned > 0 && (
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-heat-5" />
          <span className="text-heat-5">{learned}</span> {learned === 1 ? 'level' : 'levels'} learned
        </span>
      )}
    </Tip>
  )
}


/** The phone's session header, clear of the Dynamic Island: leave, how far you are, and a menu for
 * skipping a question or ending the session (each a second tap to confirm). */
function PhoneHeader({
  progress,
  onExit,
  onBack,
  onSkip,
  onLater,
  onEnd,
}: {
  progress: { done: number; total: number; minutes_left: number } | null
  onExit: () => void
  onBack?: () => void
  onSkip?: () => void
  onLater?: () => void
  onEnd?: () => void
}) {
  const [menu, setMenu] = useState(false)
  const confirm = useTwoStep()
  const box = useRef<HTMLDivElement>(null)
  useDismiss(box, menu, () => {
    setMenu(false)
    confirm.reset()
  })
  return (
    <header data-tip-ceiling className="glass-dense focus-dim pt-safe sticky top-0 z-30 border-b">
      <div className="mx-auto flex max-w-xl items-center gap-2 px-2 pb-2">
        <button onClick={onExit} className="grid h-11 w-11 place-items-center text-muted" aria-label="Leave (it's saved)">
          <X className="h-6 w-6" />
        </button>
        <div className="min-w-0 flex-1">
          {progress && (
            <>
              <ProgressBar value={progress.total ? progress.done / progress.total : 0} label="Session progress" />
              <p className="mt-1 text-xs text-muted tabular-nums">
                {Math.min(progress.done + 1, progress.total)} of {progress.total}
                {progress.minutes_left > 0 && ` · ~${progress.minutes_left} min`}
              </p>
            </>
          )}
        </div>
        {(onBack || onSkip || onEnd) && (
          <div ref={box} className="relative">
            <button
              onClick={() => {
                setMenu((m) => !m)
                confirm.reset()
              }}
              className="grid h-11 w-11 place-items-center text-muted"
              aria-label="More"
              aria-expanded={menu}
            >
              <MoreHorizontal className="h-6 w-6" />
            </button>
            {menu && (
              <div className="absolute top-12 right-0 w-72 overflow-hidden surface rounded-xl border border-border shadow-lg">
                {onBack && (
                  <button className="flex h-12 w-full items-center gap-2 border-b border-border px-4 text-left" onClick={() => (setMenu(false), onBack())}>
                    <ArrowLeft className="h-4 w-4" /> Go back a step
                  </button>
                )}
                {onLater && (
                  <button className="flex h-12 w-full items-center gap-2 border-b border-border px-4 text-left" onClick={() => (setMenu(false), onLater())}>
                    <SkipForward className="h-4 w-4" /> Not now (ask it another time)
                  </button>
                )}
                {onSkip && (
                  <button
                    className={'flex h-12 w-full items-center gap-2 px-4 text-left ' + (confirm.armed === 'skip' ? 'bg-accent-soft text-accent' : '')}
                    onClick={() => confirm.press('skip', () => (setMenu(false), onSkip()))}
                  >
                    <Ban className="h-4 w-4" /> {confirm.armed === 'skip' ? 'Tap again to remove it' : 'Bad question (remove it)'}
                  </button>
                )}
                {onEnd && (
                  <button
                    className={'flex h-12 w-full items-center gap-2 border-t border-border px-4 text-left ' + (confirm.armed === 'end' ? 'bg-accent-soft text-accent' : '')}
                    onClick={() => confirm.press('end', () => (setMenu(false), onEnd()))}
                  >
                    <Flag className="h-4 w-4" /> {confirm.armed === 'end' ? 'Tap again to end' : 'End the session'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </header>
  )
}

export function SessionPage() {
  const { id } = useParams()
  const sessionId = Number(id)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const key = ['session', sessionId]
  const current = useQuery({ queryKey: key, queryFn: () => timed('next-step', () => api.get<Step>(`/sessions/${sessionId}/current`)), retry: false })
  const [advancing, setAdvancing] = useState(false)
  const [ending, setEnding] = useState(false)
  const [advanceError, setAdvanceError] = useState<unknown>(null)
  /** What was being done when `advanceError` happened, so Try again does that (not always "next"). */
  const [failed, setFailed] = useState<'next' | 'skip' | 'later' | 'testout' | 'end' | null>(null)
  const [draft, setDraft] = useState({ text: '', hintLevel: 0 })
  const [answered, setAnswered] = useState(false)
  /** An answer is out being marked: no skipping or going back until it's in. */
  const [marking, setMarking] = useState(false)
  const [loadedOnce, setLoadedOnce] = useState(false)
  // How many steps you've moved through since the page opened. Each is drawn afresh, even one that asks
  // the same question again; past the first, the boot line has had its moment.
  const [turn, setTurn] = useState(0)
  const skipConfirm = useTwoStep() // skipping a question takes two clicks
  const endConfirm = useTwoStep() // and so does ending the session
  // Levels learned since the page opened, by name, for the end screen when its summary has none.
  // The running count beside the progress bar comes from the session itself (`progress.tally`).
  const [mastered, setMastered] = useState<MasteredLevel[]>([])
  const [showKeys, setShowKeys] = useState(false)
  const closeKeys = useCallback(() => setShowKeys(false), [])
  // An earlier step you went back to (an index into the session's past steps); null: the step you're on.
  const [viewing, setViewing] = useState<number | null>(null)
  const past = useQuery({
    queryKey: ['session-past', sessionId, viewing],
    queryFn: () => api.get<PastStep>(`/sessions/${sessionId}/past/${viewing}`),
    enabled: viewing !== null,
  })
  usePageKeys((e) => {
    if (e.key !== '?' || typing(e.target)) return
    e.preventDefault()
    setShowKeys(true)
  })

  const step = current.data
  // In a codebase session, a prerequisite step names the codebase topic it's for.
  const towards = step && 'step' in step ? (step.step as StepInfo | undefined)?.towards : undefined
  useTitle(step && step.type !== 'complete' ? `${step.topic.name}: session` : 'Session')
  if (step && !loadedOnce) setLoadedOnce(true) // remembered across the gaps while the next step loads
  // A finished session has nothing left to answer: any drafts it left (drafts.ts) go.
  const complete = step?.type === 'complete'
  // Study time: the time you're here and in use, not a tab left open (useStudyClock.ts).
  const reportStudyTime = useStudyClock(sessionId, !complete)
  useEffect(() => {
    if (complete) clearDrafts(sessionScope(sessionId))
  }, [complete, sessionId])
  const pastCount = (step && step.type !== 'complete' && step.progress.past) || 0
  // An earlier step opens at its top; coming back puts you where you were on the step you're on.
  const scroller = useRef<HTMLDivElement>(null)
  const scrolledTo = useRef(0)
  const wasViewing = useRef<number | null>(null)
  const scrollEl = () => (CLOUD ? document.scrollingElement : scroller.current)
  const back = useCallback(() => {
    if (pastCount < 1) return
    if (viewing === null) scrolledTo.current = scrollEl()?.scrollTop ?? 0 // before the step is hidden
    setViewing(viewing === null ? pastCount - 1 : Math.max(0, viewing - 1))
  }, [pastCount, viewing])
  const later = useCallback(() => setViewing((v) => (v === null || v + 1 >= pastCount ? null : v + 1)), [pastCount])
  const toCurrent = useCallback(() => setViewing(null), [])
  useLayoutEffect(() => {
    const el = scrollEl()
    if (el && viewing !== wasViewing.current) el.scrollTop = viewing === null ? scrolledTo.current : 0
    wasViewing.current = viewing
  }, [viewing])
  const looked = viewing !== null ? past.data : undefined
  // The tutor talks about what's on screen: asking about an answered question costs nothing.
  const thread =
    looked?.type === 'item'
      ? `item:${looked.item.id}`
      : looked
        ? `topic:${looked.topic.id}`
        : step?.type === 'item'
          ? `item:${step.item.id}`
          : step && step.type !== 'complete'
            ? `topic:${step.topic.id}`
            : null
  const tutor = useTutor(CLOUD ? null : thread) // no tutor on the phone
  const { setOpen: setTutorOpen } = tutor
  // A lesson reopened above the question on screen, so a tutor reply can be kept in it.
  const [reopened, setReopened] = useState<{ lessonId: number; level: number; parts: string[] } | null>(null)
  // "Add to the lesson": on a lesson part (or a lesson reopened above a question), each tutor reply
  // can be kept under a part of it.
  const keep: KeepTarget | undefined =
    viewing !== null || !step
      ? undefined
      : step.type === 'lesson'
        ? {
            topicId: step.topic.id,
            level: step.step.level,
            lessonId: step.lesson_id,
            parts: (step.lesson.parts ?? []).map((p) => p.skill),
            partIndex: step.lesson.parts?.length ? (step.step.part ?? 0) : null,
          }
        : step.type === 'item' && reopened
          ? { topicId: step.topic.id, level: reopened.level, lessonId: reopened.lessonId, parts: reopened.parts, partIndex: null }
          : undefined
  // Whether you opened the tutor on this step (its input then takes the keyboard), or it was open already.
  const [tutorByHand, setTutorByHand] = useState(false)
  // An earlier step you look back at is read.
  const layout = viewing !== null ? 'reading' : stepLayout(step)
  // A lesson part's help is open in its side sheet (the right half of a wide window): the step moves
  // into the left half, and the tutor slides over instead of sitting beside it.
  const [helpOpen, setHelpOpen] = useState(false)
  const helpSheet = helpOpen && viewing === null

  const stepId = step && step.type !== 'complete' ? (step.type === 'item' ? `item:${step.item.id}` : `${step.type}:${step.topic.id}`) : null
  // Each step has the tutor as you left it. In a narrow window (say, beside Obsidian) it would be over the question
  // rather than beside it, so there it waits to be asked for.
  useLayoutEffect(() => {
    setTutorOpen(isWide() && tutorLeftOpen())
    setTutorByHand(false)
  }, [stepId, setTutorOpen])

  // The step takes the keyboard: its answer box if it has one (so you can type straight away), otherwise
  // the step itself, so Tab starts there.
  const stepBox = useRef<HTMLDivElement>(null)
  const focusStep = useCallback(() => {
    const field = stepBox.current?.querySelector<HTMLElement>('textarea:not([disabled]):not(.inputarea), input[type="text"]:not([disabled])')
    field?.focus({ preventScroll: true })
    // (A field that didn't take it is hidden: you're looking back at an earlier step.)
    if (!field || document.activeElement !== field) stepBox.current?.focus({ preventScroll: true })
  }, [])
  // A new step does, unless it focused something of its own.
  useEffect(() => {
    const box = stepBox.current
    if (CLOUD || !stepId || !box) return // on the phone a focused box would bring the keyboard up
    const id = requestAnimationFrame(() => {
      if (document.activeElement !== box && box.contains(document.activeElement)) return
      focusStep()
    })
    return () => cancelAnimationFrame(id)
  }, [stepId, turn, focusStep])
  useEffect(() => {
    // Narrowing the window folds the tutor away rather than leaving it over the question; widening it again
    // brings back one you'd left open.
    const mq = window.matchMedia(WIDE)
    const onChange = (e: MediaQueryListEvent) => setTutorOpen(e.matches && tutorLeftOpen())
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [setTutorOpen])

  // "Break it down" (InterviewStep): the server already moved on, to the small questions.
  const replaced = (next: Step) => {
    qc.setQueryData(key, next)
    setDraft({ text: '', hintLevel: 0 })
    const scrolls = scrollEl()
    if (scrolls) scrolls.scrollTop = 0
    qc.invalidateQueries({ queryKey: ['prepare'] })
  }

  // A question put off ("Not now", or ending here) keeps its half-written answer for when it's next asked.
  const park = () => {
    if (step?.type === 'item' && !step.step.answered) moveDraft(itemDraftKey(sessionId, step), parkedKey(step.item.id))
  }

  const moving = useRef(false) // one press moves on once, however fast the next one comes
  const go = async (path: 'next' | 'skip' | 'later' | 'testout') => {
    if (moving.current) return
    moving.current = true
    // A skipped step doesn't come back in this session: its half-written answer goes with it, unless
    // it's put off ('later' keeps the question for another time; 'skip' takes a bad one out of the bank).
    const skipped = (path === 'skip' || path === 'later') && step && step.type !== 'complete' ? stepScope(sessionId, step.progress) : null
    setViewing(null)
    setAdvancing(true)
    setAdvanceError(null)
    setFailed(null)
    try {
      const url = path === 'later' ? `/sessions/${sessionId}/skip?retire=false` : `/sessions/${sessionId}/${path}`
      const next = await timed('next-step', () => api.post<Step>(url))
      if (path === 'later') park()
      if (skipped) clearDrafts(skipped)
      qc.setQueryData(key, next)
      setTurn((t) => t + 1)
      setDraft({ text: '', hintLevel: 0 })
      setAnswered(false)
      const scrolls = scrollEl() // the new step opens at its top (the page scrolls inside this, not the window)
      if (scrolls) scrolls.scrollTop = 0
    } catch (e) {
      setAdvanceError(e)
      setFailed(path)
    } finally {
      moving.current = false
      setAdvancing(false)
      qc.invalidateQueries({ queryKey: ['today'] })
      qc.invalidateQueries({ queryKey: ['prepare'] })
      qc.invalidateQueries({ queryKey: ['progress'] })
    }
  }

  // Leaving pauses the session; it can be resumed from Today.
  const exit = () => {
    navigate('/')
    if (step && step.type !== 'complete') island('Session saved: pick it up from Today', 'saved')
  }

  // Ending stops here: answers so far count, the rest of the queue is dropped, and the day's
  // study log, dashboard and mistakes in Obsidian are updated.
  const endSession = async () => {
    setEnding(true)
    setAdvancing(true)
    setAdvanceError(null)
    setFailed(null)
    try {
      await reportStudyTime() // so the summary's minutes include the last one
      const r = await api.post<{ summary: SessionSummary }>(`/sessions/${sessionId}/end`)
      park()
      qc.setQueryData(key, { type: 'complete', summary: r.summary })
    } catch (e) {
      setAdvanceError(e)
      setFailed('end')
    } finally {
      setEnding(false)
      setAdvancing(false)
      qc.invalidateQueries({ queryKey: ['today'] })
    }
  }

  const onAnswered = (r: AnswerResult, response?: Record<string, unknown>) => {
    setAnswered(true)
    qc.invalidateQueries({ queryKey: ['status'] })
    qc.invalidateQueries({ queryKey: ['brain'] }) // its new heat, once a page shows it again
    qc.invalidateQueries({ queryKey: ['brain-history'] })
    // Kept with the step, so leaving now and coming back shows these marks, not a blank question.
    qc.setQueryData<Step>(key, (s) =>
      s?.type === 'item' && s.item.id === r.item_id
        ? { ...s, step: { ...s.step, answered: true }, answer: { response: response ?? s.answer?.response ?? {}, result: r } }
        : s,
    )
    const tally = r.tally
    // The countdown and what's next, recounted after this answer (not the step count: that moves on Continue).
    const after = r.progress ? { level: r.progress.level, outlook: r.progress.outlook } : {}
    if (tally || r.progress) qc.setQueryData<Step>(key, (s) => (s && s.type !== 'complete' ? { ...s, progress: { ...s.progress, ...(tally ? { tally } : {}), ...after } } : s))
    if (r.newly_mastered && r.mastery && step?.type === 'item') {
      setTimeout(() => signal('learned'), 650) // after the right answer's own flare has gone
      const level = { topic: step.topic.name, topicId: step.topic.id, level: r.mastery.level }
      setMastered((m) => (m.some((x) => x.topicId === level.topicId && x.level === level.level) ? m : [...m, level]))
      setTimeout(() => island(`${level.topic}: level ${level.level} learned`, 'learned'), 700)
    }
  }

  const error = current.error ?? advanceError
  const loading = current.isLoading || advancing
  // The step you're leaving stays up (out of reach) until the next is here or it's clearly a wait: going
  // straight to the waiting screen made it flash between questions.
  const waiting = useLasting(loading && !ending, WAIT_SAYS_SO_MS)
  const stepShown = !!step && !waiting && !(loading && ending) && !error
  const progress = step && step.type !== 'complete' ? step.progress : null
  const stepKey =
    step?.type === 'item'
      ? `item:${step.item.id}`
      : step?.type === 'lesson'
        ? `lesson:${step.topic.id}:${step.step.level}:${step.step.part ?? 0}`
        : step?.type === 'explain'
          ? `explain:${step.topic.id}`
          : step?.type === 'leetcode'
            ? `leetcode:${step.problem.slug}`
            : step?.type === 'reteach_card'
              ? `reteach:${step.step.of}`
              : 'complete'

  const canAnswer = step?.type === 'item' && !step.step.answered && !answered && viewing === null
  const canSkip = canAnswer && !marking && !loading
  // The interview ladder's top rung is one sitting with no help: no tutor until it's answered.
  // No tutor in a timed mock until its debrief (as in the room); none on a ladder rung that forbids it.
  const inMock = !!step && step.type !== 'complete' && !!step.progress.mock
  const noTutor = inMock || (step?.type === 'item' && step.interview?.ladder?.tutor === false && !step.step.answered && !answered)
  const canEnd = !!step && step.type !== 'complete' && !ending
  const canBack = pastCount > 0 && !marking && !loading && !error && step?.type !== 'complete'
  // Focus mode: a few quiet seconds on an unanswered question and what's around it fades.
  const focus = useFocusMode(canAnswer && !loading && !showKeys)
  const boot =
    step && step.type !== 'complete' && turn === 0 && step.progress.done === 0 && step.step.type !== 'diagnostic'
      ? step.progress.mock
        ? `> mock interview ${sessionId} · ${step.progress.mock.minutes} min · ready`
        : inDrill(step)
        ? `> interview drill ${sessionId} · open-ended · ready`
        : `> session ${sessionId} · ${step.progress.goal ? plural(step.progress.goal.total, 'level') : plural(step.progress.total, 'step')}${step.progress.minutes_left ? ` · ~${duration(step.progress.minutes_left)}` : ''} · ready`
      : null
  const backLabel = step?.type === 'item' ? 'Back to current question' : step?.type === 'lesson' ? 'Back to the lesson' : 'Back to where you were'

  // ⌥← goes back a step (a plain arrow moves between a question's options). Looking back, ← and → go
  // through the earlier steps, and Esc (or ↵) returns to the step you're on.
  usePageKeys((e) => {
    if (typing(e.target) || e.metaKey || e.ctrlKey) return
    const looking = viewing !== null
    if (e.key === 'ArrowLeft' && (looking || e.altKey)) {
      e.preventDefault()
      back()
    } else if (!looking) {
      return
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      later()
    } else if (e.key === 'Escape' || (e.key === 'Enter' && !acting(e.target))) {
      e.preventDefault()
      toCurrent()
    }
  }, canBack)

  return (
    <MathsNotation.Provider value={!!step && step.type !== 'complete' && !!step.topic.maths}>
    <div className={CLOUD ? 'page-backdrop min-h-dvh' : clsx('flex h-full', helpSheet && 'lg:pr-[50vw]')} data-focus={focus || undefined}>
      <SessionLight />
      <div className="focus-vignette" aria-hidden />
      <div className={CLOUD ? undefined : 'page-backdrop flex min-w-0 flex-1 flex-col'}>
        {CLOUD ? (
          <PhoneHeader
            progress={progress}
            onExit={exit}
            onBack={canBack ? back : undefined}
            onSkip={canSkip ? () => go('skip') : undefined}
            onLater={canSkip ? () => go('later') : undefined}
            onEnd={canEnd ? endSession : undefined}
          />
        ) : (
        <header className="focus-dim relative z-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-bg px-6 py-3">
          <Tip text="Pause and leave" focusable={false}>
            <button onClick={exit} className="grid h-8 w-8 place-items-center text-muted hover:text-text" aria-label="Pause and leave the session">
              <X className="h-5 w-5" />
            </button>
          </Tip>
          <div className="min-w-48 flex-1">
            {progress?.mock ? (
              <>
                <ProgressBar value={progress.total ? progress.done / progress.total : 0} label="Mock interview progress" />
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <MockClock mock={progress.mock} />
                  <span className="text-xs text-muted">
                    Question {Math.min(progress.done + 1, progress.total)} of {progress.total}
                  </span>
                </div>
              </>
            ) : progress && inDrill(step) ? (
              <p className="text-xs text-muted">
                Interview drill · question {(progress.questions ?? progress.done) + 1} · end it whenever you like
              </p>
            ) : progress?.goal ? (
              // A custom session plans as you learn, so it counts its goal's levels, not its steps.
              <>
                <ProgressBar value={progress.goal.total ? (progress.goal.total - progress.goal.left) / progress.goal.total : 0} label="Goal progress" />
                <p className="mt-1 text-xs text-muted">
                  {goalText(progress.goal)}{progress.minutes_left > 0 && ` · about ${duration(progress.minutes_left)} left`}
                </p>
                {step?.type !== 'complete' && <SessionOutlook outlook={progress.outlook} custom />}
              </>
            ) : progress && (
              <>
                <ProgressBar value={progress.total ? progress.done / progress.total : 0} label="Session progress" />
                {/* Time left, not "step 7 of ~40": the total moves as a miss queues a retry. */}
                <p className="mt-1 text-xs text-muted">
                  {progress.minutes_left > 0 ? `About ${progress.minutes_left} min left` : 'Nearly done'}
                  {towards && <> · on the way to <span className="text-text">{towards.name}</span></>}
                </p>
                {step?.type !== 'complete' && <SessionOutlook outlook={progress.outlook} />}
              </>
            )}
          </div>
          {step?.type !== 'complete' && <Tally right={progress?.tally?.right ?? 0} learned={progress?.tally?.learned ?? 0} />}
          <ArmedNote armed={skipConfirm.armed ?? endConfirm.armed}>
            {skipConfirm.armed ? 'Press Bad question again to remove it from your questions, or Esc to cancel.' : 'Press End session again to end it, or Esc to cancel.'}
          </ArmedNote>
          {canBack && (
            <Button variant="ghost" size="sm" onClick={back} tip={`Go back a step to read it again (${altChord('←')})`}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
          )}
          {step && step.type !== 'complete' && !ending && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => endConfirm.press('end', endSession)}
              tip="Finish now: your answers so far are saved, the remaining steps are dropped (click twice)"
              className={endConfirm.armed ? ARMED : undefined}
              aria-pressed={endConfirm.armed === 'end'}
            >
              <Flag className="h-4 w-4" /> {endConfirm.armed ? 'Click again to end' : 'End session'}
            </Button>
          )}
          {!tutor.open && step && step.type !== 'complete' && !noTutor && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setTutorByHand(true)
                leaveTutor(true)
                tutor.setOpen(true)
              }}
            >
              <Bot className="h-4 w-4" /> Tutor
            </Button>
          )}
          {step && step.type !== 'complete' && (
            <MoreMenu
              onOpen={() => skipConfirm.reset()}
              items={[
                // Not once it's answered, nor while the next step loads (it would skip one you haven't seen).
                ...(canSkip
                  ? [
                      { key: 'later', icon: SkipForward, label: 'Not now', note: 'Move on. The question, and anything you typed, waits for another time.', onSelect: () => go('later') },
                      {
                        key: 'skip',
                        icon: Ban,
                        label: skipConfirm.armed === 'skip' ? 'Press again to remove it' : 'Bad question',
                        note: 'Broken or unclear: take it out of your questions (two presses).',
                        armed: skipConfirm.armed === 'skip',
                        keepOpen: skipConfirm.armed !== 'skip',
                        onSelect: () => skipConfirm.press('skip', () => go('skip')),
                      },
                    ]
                  : []),
                { key: 'keys', icon: Keyboard, label: 'Keyboard shortcuts', note: 'Every key this screen answers to (or press ?).', onSelect: () => setShowKeys(true) },
              ]}
            />
          )}
        </header>
        )}
        {showKeys && <ShortcutsOverlay onClose={closeKeys} />}
        <div ref={scroller} className={CLOUD ? '' : 'flex-1 overflow-y-auto'}>
          <div
            ref={stepBox}
            tabIndex={-1}
            data-layout={layout}
            className={clsx('outline-none', CLOUD ? 'mx-auto max-w-xl px-4 pt-4 pb-8' : clsx('mx-auto px-6 py-8', layout === 'workspace' ? 'max-w-5xl' : 'reading max-w-[44rem]'))}

          >
            {step?.type !== 'complete' && (
              <div className="focus-dim">
                <BreakNudge />
              </div>
            )}
            {boot && stepShown && viewing === null && <BootLine text={boot} />}
            {loading && ending && (
              <div className="flex h-48 items-center justify-center">
                <Spinner label="Ending the session and saving your progress…" />
              </div>
            )}
            {waiting && <WaitingForStep sessionId={sessionId} first={!loadedOnce} />}
            {!loading && error != null && (
              <div className="space-y-3">
                <ErrorBox
                  error={error}
                  onRetry={
                    error instanceof ApiError && error.status === 404
                      ? undefined
                      : () => (failed === 'end' ? endSession() : failed ? go(failed) : current.refetch())
                  }
                />
                <p className="text-sm">
                  <Link to="/" className="text-accent underline">
                    Back to Today
                  </Link>
                </p>
              </div>
            )}
            {viewing !== null && !loading && !error && (
              <div key={`past:${viewing}`} className="animate-step-in">
                <LookingBackBar
                  index={viewing}
                  count={pastCount}
                  backLabel={backLabel}
                  onEarlier={back}
                  onLater={later}
                  onCurrent={toCurrent}
                />
                {past.error != null ? (
                  <ErrorBox error={past.error} onRetry={() => past.refetch()} />
                ) : looked ? (
                  <PastStepView data={looked} backLabel={backLabel} onCurrent={toCurrent} />
                ) : (
                  <div className="flex h-48 items-center justify-center">
                    <Spinner label="Fetching that step…" />
                  </div>
                )}
              </div>
            )}
            {/* The step you're on stays mounted while you look back, so a half-written answer survives. */}
            {stepShown && (
              <StepPaused.Provider value={viewing !== null || advancing}>
              <div key={`${turn}:${stepKey}`} className="animate-step-in" hidden={viewing !== null} inert={advancing}>
                {(step.type === 'item' || step.type === 'lesson') && step.catchup && (
                  <div className="mb-5">
                    <CatchupBanner
                      info={step.catchup}
                      retry={step.type === 'item' && step.context === 'retry'}
                      revisit={step.type === 'lesson' && !!step.step.revisit}
                    />
                  </div>
                )}
                {step.type === 'item' && step.interview && (
                  <InterviewStep
                    key={step.item.id}
                    data={step}
                    sessionId={sessionId}
                    tutor={tutor}
                    onAnswered={onAnswered}
                    onContinue={() => go('next')}
                    onDraftChange={(text, hintLevel) => setDraft({ text, hintLevel })}
                    onReplaced={replaced}
                  />
                )}
                {step.type === 'item' && !step.interview && (
                  <ItemStep
                    key={step.item.id}
                    data={step}
                    sessionId={sessionId}
                    tutor={tutor}
                    onAnswered={onAnswered}
                    onContinue={() => go('next')}
                    onDraftChange={(text, hintLevel) => setDraft({ text, hintLevel })}
                    onLessonShown={setReopened}
                    onHelpOpen={setHelpOpen}
                    onMarking={setMarking}
                    onSlipped={() => go('next')}
                    onTestout={() => go('testout')}
                  />
                )}
                {step.type === 'lesson' && (
                  <LessonStep
                    key={`${step.topic.id}:${step.step.level}:${step.step.part ?? 0}:${step.step.revisit ? 'again' : ''}`}
                    data={step}
                    sessionId={sessionId}
                    onContinue={() => go('next')}
                    onWide={setHelpOpen}
                    onAsk={CLOUD ? undefined : (message) => tutor.send(message, { lessonId: step.lesson_id, part: step.step.part ?? null })}
                  />
                )}
                {step.type === 'explain' && (

                  <ExplainStep key={step.topic.id} data={step} sessionId={sessionId} onContinue={() => go('next')} />
                )}
                {step.type === 'reteach_card' && (
                  <ReteachStep key={step.step.of} data={step} sessionId={sessionId} onContinue={() => go('next')} />
                )}
                {step.type === 'leetcode' && (
                  <LeetCodeStep
                    key={step.problem.slug}
                    data={step}
                    sessionId={sessionId}
                    onContinue={() => go('next')}
                    onSkip={() => go('skip')}
                  />
                )}
                {step.type === 'complete' && <CompleteView summary={step.summary} mastered={mastered} />}
              </div>
              </StepPaused.Provider>
            )}
          </div>
        </div>
      </div>
      {!CLOUD && tutor.open && step && step.type !== 'complete' && !noTutor && (
        <aside
          aria-label="Tutor"
          className={clsx(
            'focus-dim border-l border-border bg-surface',
            helpSheet
              ? 'fixed inset-y-0 right-0 z-40 w-full max-w-md shadow-2xl xl:max-w-sm'
              : 'w-96 shrink-0 max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-full max-lg:max-w-md max-lg:shadow-2xl',
          )}
        >
          <TutorPanel
            tutor={tutor}
            draft={draft.text}
            hintLevel={draft.hintLevel}
            onClose={() => {
              leaveTutor(false)
              tutor.setOpen(false)
              focusStep()
            }}
            takeFocus={tutorByHand}
            hints={canAnswer && step.type === 'item' && step.context !== 'diagnostic' && !step.interview?.ai_round}
            keep={keep}
            topic={looked?.topic ?? step.topic}
            note={
              looked || step.type !== 'item' || answered || step.step.answered
                ? undefined
                : step.context === 'diagnostic'
                  ? "The diagnostic finds what you already know, so asking about this question counts it as \"I don't know\"."
                  : 'Asking what the question or a word means is free. Help with the answer counts as a hint: a right answer then counts for a little less.'
            }
          />
        </aside>
      )}
    </div>
    </MathsNotation.Provider>
  )
}
