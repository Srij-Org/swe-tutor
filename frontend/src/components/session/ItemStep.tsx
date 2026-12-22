import clsx from 'clsx'
import { AlertTriangle, BookMarked, BookOpen, CheckCircle2, CircleHelp, Lightbulb, MessageSquareWarning, NotebookPen, Puzzle, Sparkles, Target, XCircle } from 'lucide-react'
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { modKey } from '../../platform'
import { signalAnswer } from '../SessionLight'
import { api, CORRECT_SCORE, PARTLY_SCORE, SLIP_STEPS, type AnswerResult, type CatchupPlan, type Concept, type InterviewPointMark, type LearnerNote, type SqlRun, type Step } from '../../api'
import { Markdown } from '../Markdown'
import type { TutorThread } from '../Tutor'
import { ARMED, Badge, Button, ErrorBox, LEAVE_ANSWER, LEVEL_NAMES, MARKING, Tip, useCountUp, useWaitSeconds, useTwoStep, waitingText } from '../ui'
import { island } from '../Island'
import { plural } from '../../text'
import { NoteCard, NoteComposer, NotesByLevel } from '../notes/Notes'
import { CatchupPlanCard, NewToMePanel } from './Catchup'
import { LessonPanel } from './LessonStep'
import { CONTEXT_LABEL } from './labels'
import { WhyLink, whyFor } from '../WhyLink'
import { helpLabel } from '../../labels'

import { LevelCountdown } from './LevelCountdown'
import { SnippetLinks } from '../codebase/CodeViewer'
import { StepPaused } from './paused'
import { useActiveTime } from './useActiveTime'
import { CLOUD } from '../../mode'
import { acting, typing } from '../../focus'
import { useKeyboardInset } from '../phone/useKeyboardInset'
import { isBlank, itemDraftKey, parkedKey, useDraft } from '../../drafts'
import { ChangeResult } from './ChangeTaskInput'
import { HeldAnswer } from './Mock'
import { answeredDraft, draftText, expectedSql, hasAnswer, initialDraft, ItemInput, markedFor, PromptCases, ShellOutput, SqlTable, TestList, toResponse, type Draft } from './ItemInputs'

type ItemStepData = Extract<Step, { type: 'item' }>

const CONFIDENCE = [
  { value: 1, label: 'Guessing' },
  { value: 2, label: 'Unsure' },
  { value: 3, label: 'Fairly sure' },
  { value: 4, label: 'Certain' },
]

// What an armed (pressed once) answer button will do.
const ARMED_LABEL: Record<string, string> = {
  ...Object.fromEntries(CONFIDENCE.map((c) => [`c${c.value}`, `Submit as “${c.label}”`])),
  dk: '“I don\'t know”',
  new: '“New to me”',
  reveal: 'Show the model answer (this answer then counts as assisted and comes back sooner)',
}

const MAX_HINTS = 4
/** After a miss, Continue (and Enter) waits this long: a moment to see what went wrong before a
 * stray Enter moves on. A right answer moves on at once. */
export const MISS_HOLD_MS = 1500
const isMiss = (r: AnswerResult) => {
  const v = r.feedback.verdict
  return v === 'incorrect' || v === 'partially_correct' || (!v && (r.score ?? 0) < CORRECT_SCORE)
}

// Answered by typing: their box keeps the keys, so ⌘↵ is how you get to the confidence buttons.
const TYPED_KINDS = new Set(['short', 'scenario', 'design', 'critique', 'argue', 'numeric', 'predict_output', 'code', 'modify', 'fix', 'shell', 'sql', 'debug',
  'prompt', 'delegate', 'review_diff', 'locate', 'impact', 'planted_bug'])


/** What passing a test-out did. A hard top level isn't learned by it yet: it's asked again on a later day. */
function testedOut(level: number, waits = false) {
  const known = waits ? level - 1 : level
  return [
    known > 0 && `Tested out: ${known > 1 ? `levels 1–${known} count` : 'level 1 counts'} as known, and reviews will bring ${known > 1 ? 'them' : 'it'} back like anything you've learned.`,
    waits && `Level ${level} hadn't been settling, so it needs one more right answer on a later day.`,
  ].filter(Boolean).join(' ')
}

export function ItemStep({
  data,
  sessionId,
  tutor,
  onAnswered,
  onContinue,
  onDraftChange,
  onLessonShown,
  onHelpOpen,
  onMarking,
  onSlipped,
}: {
  data: ItemStepData
  sessionId: number
  tutor: TutorThread
  /** The marks are in; `response` is what was sent (none when a disputed answer is marked again). */
  onAnswered: (result: AnswerResult, response?: Record<string, unknown>) => void
  onContinue: () => void
  /** "Silly mistake": the answer was erased; the page moves on to the next step. */
  onSlipped?: () => void
  onDraftChange: (text: string, hintLevel: number) => void
  /** True while the answer is out being marked: the page holds skipping and going back meanwhile. */
  onMarking?: (busy: boolean) => void
  /** The lesson reopened above this question (null once closed): the tutor can keep a reply in it. */
  onLessonShown?: (shown: { lessonId: number; level: number; parts: string[] } | null) => void
  /** Help on a part of that lesson is open in its side sheet: the page makes room for it. */
  onHelpOpen?: (open: boolean) => void
}) {
  const { item } = data
  const [marked, setResult] = useState<AnswerResult | null>(null)
  // Answered before you left and came back: the same marks again, with your answer in the box.
  const before = marked ? null : data.answer
  const result = marked ?? before?.result ?? null
  const kept = !data.step.answered || !!marked
  // Kept if you click away before submitting (another step, page or tab, a reload): drafts.ts.
  const [typed, setDraftState, clearKept] = useDraft<Draft>(
    !kept ? null : itemDraftKey(sessionId, data),
    () => initialDraft(item),
    parkedKey(item.id),
  )
  const draft = before ? answeredDraft(item, before.response) : typed
  // A restored draft: the tutor sees it as context, like one typed now.
  useEffect(() => {
    if (!isBlank(draft, initialDraft(item))) onDraftChange(draftText(item, draft), 0)
  }, [])
  // Hints taken are kept with the draft: leaving and coming back (a reload) doesn't wipe them.
  const [hints, setHints, clearHints] = useDraft<number>(!kept ? null : `${itemDraftKey(sessionId, data)}:hints`, () => 0)
  const [revealed, setRevealed] = useState<{ reference_answer: string; explanation: string } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (!held) return
    const t = setTimeout(() => setHeld(false), MISS_HOLD_MS)
    return () => clearTimeout(t)
  }, [held])
  // The answer being marked, kept so "Try again" can send the very same one (the server marks it
  // once however often it arrives: api/learn.py answer).
  const sending = useRef<{ body: Record<string, unknown>; confidence: number | null; dontKnow: boolean; unfamiliar: boolean; ctl?: AbortController } | null>(null)
  const [tries, setTries] = useState(0)
  const waited = useWaitSeconds(submitting, tries)
  useEffect(() => {
    onMarking?.(submitting)
    return () => onMarking?.(false)
  }, [submitting])
  /** The button that sent the answer being marked (`c3`, `dk`, `new`): only it shows the spinner. */
  const [sentWith, setSentWith] = useState<string | null>(null)
  // Submitting takes two presses of the same button (or key): a stray click only highlights it.
  const twoStep = useTwoStep()
  const [error, setError] = useState<unknown>(null)
  const activeMs = useActiveTime()
  const isDiagnostic = data.context === 'diagnostic'
  // No hints or notes while it measures you: a diagnostic, or a timed mock (engine/codebase_mock.py).
  const noHelp = isDiagnostic || !!data.progress.mock
  const paused = useContext(StepPaused)
  // Reviews check recall: the key idea in a couple of minutes, not an essay.
  const quick = ['review', 'recall', 'retest'].includes(data.context)
  const [longAnswer, setLongAnswer] = useState(false)
  useEffect(() => {
    if (!quick) return
    const timer = window.setInterval(() => setLongAnswer(activeMs.current > 5 * 60_000), 15_000)
    return () => window.clearInterval(timer)
  }, [quick])
  const [showLesson, setShowLesson] = useState(false)
  // The nudge after a missed lesson question, once taken: help on that part, in the lesson above.
  const [startHelp, setStartHelp] = useState<AnswerResult['help_nudge']>(null)

  const [myNotes, setMyNotes] = useState<LearnerNote[] | null>(null)
  const openNotes = async () => {
    if (myNotes) return setMyNotes(null)
    setMyNotes(await api.post<LearnerNote[]>(`/sessions/${sessionId}/notes-opened`))
  }
  // "New to me": pick the unfamiliar ideas, then a catch-up plan.
  const [newToMe, setNewToMe] = useState(() => !!data.answer?.result.feedback.unfamiliar)
  const [concepts, setConcepts] = useState<Concept[]>([])
  const [unknown, setUnknown] = useState<Set<string>>(new Set())
  const [plan, setPlan] = useState<CatchupPlan | null>(null)
  // "New to me" on a part of the lesson reopened above: its panel and plan have the keys.
  const [lessonCatchup, setLessonCatchup] = useState(false)
  const onConcepts = useCallback((c: Concept[]) => setConcepts(c), [])
  const toggleUnknown = (name: string) => {
    const next = new Set(unknown)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    setUnknown(next)
  }
  const marks =
    newToMe && !plan
      ? concepts.filter((c) => c.phrase).map((c) => ({ text: c.phrase, key: c.name, active: unknown.has(c.name) }))
      : undefined

  // Two-tier: letter keys pick the answer, then (once one is picked) the reason; Esc goes back.
  const [pickingReason, setPickingReason] = useState(() => item.kind === 'two_tier' && draft.choice !== undefined)
  // ⌘↵ in an answer box leaves it, so the confidence keys work: their row is highlighted.
  const [leftBox, setLeftBox] = useState(false)
  useEffect(() => {
    const onLeave = () => setLeftBox(true)
    window.addEventListener(LEAVE_ANSWER, onLeave)
    return () => window.removeEventListener(LEAVE_ANSWER, onLeave)
  }, [])

  const setDraft = (d: Draft) => {
    twoStep.reset() // changing the answer cancels a half-made submit
    setLeftBox(false)
    if (item.kind === 'two_tier' && d.choice !== undefined && d.choice !== draft.choice) setPickingReason(true)
    setDraftState(d)
    onDraftChange(draftText(item, d), hints)
  }

  const submit = async (confidence: number | null, dontKnow = false, unfamiliar = false) => {
    if (submitting || result) return
    if (!dontKnow && !unfamiliar && !hasAnswer(item, draft)) return
    setSubmitting(true)
    setSentWith(dontKnow ? 'dk' : unfamiliar ? 'new' : `c${confidence}`)
    setError(null)
    sending.current = {
      body: {
        response: dontKnow || unfamiliar ? {} : toResponse(item, draft),
        confidence: dontKnow || unfamiliar ? null : confidence,
        duration_ms: Math.max(activeMs.current, 1000),
        dont_know: dontKnow,
        unfamiliar,
        hints_used: hints,
      },
      confidence,
      dontKnow,
      unfamiliar,
    }
    await send()
  }

  /** Send the kept answer, giving up on any earlier send still waiting. */
  const send = async () => {
    const s = sending.current
    if (!s) return
    s.ctl?.abort()
    const ctl = new AbortController()
    s.ctl = ctl
    const { confidence, dontKnow, unfamiliar } = s
    try {
      const r = await api.post<AnswerResult>(`/sessions/${sessionId}/answer`, s.body, ctl.signal)
      sending.current = null
      setResult(r)
      setHeld(isMiss(r))
      clearKept()
      clearHints()
      if (unfamiliar) setNewToMe(true)
      onAnswered(r, s.body.response as Record<string, unknown>)
      if (r.feedback.verdict !== 'pretest') signalAnswer(r.score, dontKnow || unfamiliar ? null : confidence)
    } catch (e) {
      if (ctl.signal.aborted) return // given up for a send again: that one carries on
      sending.current = null
      setError(e)
    }
    setSubmitting(false)
  }

  const tryAgain = () => {
    setTries((t) => t + 1)
    void send()
  }

  const hint = () => {
    if (hints >= MAX_HINTS || result || noHelp) return
    const next = hints + 1
    // Asked first: a hint the tutor didn't take (it's still replying) isn't counted against the answer.
    const taken = tutor.send(next === MAX_HINTS ? 'Give me the biggest hint you can without the full solution.' : 'Give me a hint.', {
      draft: draftText(item, draft),
      hintLevel: next,
      // A hint that never arrived (the reply failed) isn't counted against the answer.
      onDone: (ok) => {
        if (!ok) {
          setHints(next - 1)
          onDraftChange(draftText(item, draft), next - 1)
        }
      },
    })
    if (!taken) return
    twoStep.reset() // a hint taken instead of a half-made "I don't know" (or submit) cancels it
    setHints(next)
    onDraftChange(draftText(item, draft), next)
  }

  // "Just show me the answer": back to the plain "I don't know" view, with the answer.
  const showAnswer = async () => {
    if (!result?.attempt_id) return
    const answer = await api.post<Partial<AnswerResult['feedback']>>(`/attempts/${result.attempt_id}/reveal`)
    setResult({ ...result, feedback: { ...result.feedback, ...answer } })
    setNewToMe(false)
  }

  const reveal = async () => setRevealed(await api.post(`/sessions/${sessionId}/reveal`))

  // Keyboard: A-E choose, 1-4 submit with confidence, 0 = I don't know, N = new to me, H = hint,
  // Enter = continue. In an answer box those are just typing: ⌘↵ leaves the box (⌘1-4 would
  // switch browser tabs, which the page can't stop).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      if (paused) return // looking back at an earlier step
      if (newToMe || plan || lessonCatchup) return // the panel and the plan have their own keys
      if (result) {
        if (held) return // a moment on a miss first
        // Not on a button, link or disclosure: there Enter is that control's own (Save note, Dispute grade).
        if (e.key === 'Enter' && (!acting(e.target) || (mod && typing(e.target)))) {
          e.preventDefault()
          onContinue()
        }
        return
      }
      if (typing(e.target)) {
        if (mod && e.key === 'Enter') {
          e.preventDefault()
          ;(e.target as HTMLElement).blur()
          setLeftBox(true)
        }
        return
      }
      if (e.key === 'Escape' && pickingReason) {
        setPickingReason(false)
      } else if (/^[1-4]$/.test(e.key) && !mod) {
        e.preventDefault()
        if (hasAnswer(item, draft)) twoStep.press(`c${e.key}`, () => submit(Number(e.key)))
      } else if (e.key === '0' && !mod) {
        twoStep.press('dk', () => submit(null, true))
      } else if (!mod && (e.key === 'n' || e.key === 'N')) {
        twoStep.press('new', () => submit(null, false, true))
      } else if (!mod && (e.key === 'h' || e.key === 'H')) {
        hint()
      } else if (!mod && (item.kind === 'mcq' || item.kind === 'two_tier')) {
        const idx = 'abcde'.indexOf(e.key.toLowerCase())
        if (item.kind === 'two_tier' && pickingReason) {
          if (idx >= 0 && idx < (item.reasons?.length ?? 0)) setDraft({ ...draft, reason: idx })
        } else if (idx >= 0 && idx < (item.choices?.length ?? 0)) setDraft({ ...draft, choice: idx })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const inputs = (
    <ItemInput
      item={item}
      draft={draft}
      setDraft={setDraft}
      disabled={!!result || submitting}
      correctChoice={result?.feedback.correct_choice}
      correctReason={result?.feedback.correct_reason}
      correctCases={result?.feedback.correct_cases}
      caseWhy={result?.feedback.case_why}
      topic={data.topic}
      pickingReason={pickingReason}
      onPickAnswer={() => setPickingReason(false)}
    />
  )

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={data.context === 'review' ? 'muted' : data.context === 'diagnostic' ? 'warn' : 'accent'}>
          {CONTEXT_LABEL[data.context] ?? data.context}
        </Badge>
        <Badge>
          L{item.level} · {LEVEL_NAMES[item.level]}
        </Badge>
        {item.reference && (
          <Badge>
            <BookMarked className="h-3 w-3" /> Open book
          </Badge>
        )}
        <span className="text-sm text-muted">{data.topic.name}</span>
        <LevelCountdown progress={data.progress.level} />
        <WhyLink id={whyFor(item.kind, data.context, data.topic.maths)} />
        {data.has_lesson && !CLOUD && (
          <Tip text="Reopen the lesson for this level" focusable={false} className="ml-auto">
            <button
              type="button"
              onClick={() => setShowLesson((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted hover:border-accent hover:text-accent"
            >
              <BookOpen className="h-3.5 w-3.5" /> {showLesson ? 'Hide lesson' : 'Lesson'}
            </button>
          </Tip>
        )}
        {data.has_notes && !result && !CLOUD && !noHelp && (
          <Tip text="Your notes on this topic. Looking before you answer counts like a hint." focusable={false} className={clsx(!data.has_lesson && 'ml-auto')}>
            <button
              type="button"
              onClick={openNotes}
              className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted hover:border-accent hover:text-accent"
            >
              <NotebookPen className="h-3.5 w-3.5" /> {myNotes ? 'Hide notes' : 'My notes'}
            </button>
          </Tip>
        )}
      </div>

      {showLesson && (
        <LessonPanel
          topic={data.topic}
          level={item.level}
          onClose={() => setShowLesson(false)}
          newToMe={{ sessionId, onStart: onContinue, onOpenChange: setLessonCatchup }}
          onShown={onLessonShown}
          startHelp={startHelp}
          onHelpOpen={onHelpOpen}
        />
      )}

      {myNotes && !result && (
        <section className="space-y-2 rounded-xl border border-accent/30 p-4">
          <p className="text-xs text-muted">Your notes, lower levels first. Looking counts like a hint for this answer.</p>
          <NotesByLevel notes={myNotes} topic={data.topic} editable={false} />
        </section>
      )}

      {data.source && (
        <p className="text-sm text-muted">
          A question on{' '}
          <a href={data.source.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
            {data.source.title}
          </a>
          , which you finished. Answer from memory: recalling it is what makes it stick.
        </p>
      )}

      {data.context === 'pretest' && !result && (
        <div className="rounded-lg border border-accent/30 bg-accent-soft p-3 text-sm">
          <strong>Before the lesson.</strong> Have a go even if you don't know: trying first makes what the lesson says
          about it stick. The answer comes with the lesson, and so does this question again.
        </div>
      )}
      {data.step.pretest && !result && (
        <div className="rounded-lg border border-accent/30 bg-accent-soft p-3 text-sm">
          The question from before the lesson. Try it again now.
        </div>
      )}
      {data.context === 'retest' && !result && (
        <div className="rounded-lg border border-accent/30 bg-accent-soft p-3 text-sm">
          {data.step.reason === 'unsure'
            ? "You got a question on this right but weren't sure. Here's a new one on the same idea: checking it now makes it stick."
            : 'You missed a question on this earlier. Here is a new one on the same idea, to make sure it has clicked.'}
        </div>
      )}
      {data.context === 'coding' && !result && (
        <div className="rounded-lg border border-accent/30 bg-accent-soft p-3 text-sm">
          {data.step.after_delegate
            ? "Now change it yourself. You just had an agent write code; making a change by hand on the same idea is what keeps the skill yours (people who only delegate while learning keep much less of it)."
            : data.step.stage === 'predict'
            ? 'Coding · predict. Read it and work out what it does before anything runs: tracing code is what writing it is built on.'
            : data.step.stage === 'modify'
              ? 'Coding · change it. Start from working code and make it do what is asked. Run the tests as often as you like.'
              : 'Coding · make. Write it yourself, using what you just traced and changed.'}
        </div>
      )}
      {data.context === 'testout' && !result && (
        <div className="rounded-lg border border-accent/30 bg-accent-soft p-3 text-sm">
          <strong>Test out · question {data.step.n ?? 1} of 2.</strong> A harder question at L{data.step.level}. Get both
          right and you skip this topic's lessons; a miss just means learning it the usual way, straight after.
        </div>
      )}
      {data.context === 'build' && !result && (
        <div className="rounded-lg border border-accent/30 bg-accent-soft p-3 text-sm">
          <strong>Put it together.</strong> A small program that uses what you've learned recently
          {data.build_topics?.length ? `: ${data.build_topics.join(', ')}` : ''}. Take your time, and run it against
          the tests as often as you like.
        </div>
      )}
      {data.context === 'try_first' && !result && (
        <div className="rounded-lg border border-accent/30 bg-accent-soft p-3 text-sm">
          <strong>Try first.</strong> Have a go before the lesson. It's fine not to know: attempting first makes the
          explanation that follows stick much better.
        </div>
      )}
      {isDiagnostic && !result && (
        <div className="rounded-lg border border-warn/30 bg-warn-soft p-3 text-sm">
          Mapping what you already know. If you don't know, say so (<kbd>0</kbd>): an honest "I don't know" is more
          useful than a guess.
        </div>
      )}

      <Markdown marks={marks} onMarkClick={toggleUnknown}>
        {item.prompt}
      </Markdown>
      {item.repo && (item.snippets ?? []).length > 0 && <SnippetLinks repo={item.repo} snippets={item.snippets!} />}

      {quick && !result && (!CLOUD || longAnswer) && (
        <p className={clsx('text-xs', longAnswer ? 'rounded-lg bg-warn-soft p-2 text-warn' : 'text-muted')}>
          {longAnswer
            ? "Taking a while? For a review the key idea in a sentence or two is enough. If it won't come, take a hint or say I don't know: the feedback reminds you, and that's how reviews work."
            : CLOUD
              ? 'A sentence or two is enough: the key idea.'
              : 'Aim for about 2 minutes: the key idea is enough.'}
        </p>
      )}

      {!result && (!!item.marked_on?.length || markedFor(item.kind, data.topic.maths)) && (
        <p className="flex items-start gap-1.5 text-xs text-muted">
          <Target className="mt-px h-3.5 w-3.5 shrink-0" />
          {item.marked_on?.length ? `Marked on: ${item.marked_on.join(' · ')}` : markedFor(item.kind, data.topic.maths)}
        </p>
      )}

      {item.reference ? (
        // Wide: the card beside the answer, staying in view. Narrow: above it, and it can be folded away.
        <div className="space-y-5 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(14rem,18rem)] lg:items-start lg:gap-5 lg:space-y-0">
          <ReferencePanel reference={item.reference} />
          <div className="min-w-0 lg:order-first">{inputs}</div>
        </div>
      ) : (
        inputs
      )}

      {revealed && !result && (
        <div className="rounded-lg border border-warn/40 bg-warn-soft p-4">
          <p className="mb-2 text-sm font-medium text-warn">Model answer (this attempt counts as assisted)</p>
          <Markdown>{revealed.reference_answer || revealed.explanation}</Markdown>
        </div>
      )}

      {error != null && <ErrorBox error={error} />}

      {!result && CLOUD ? (
        <PhoneAnswerBar
          armed={twoStep.armed}
          canAnswer={hasAnswer(item, draft)}
          submitting={submitting}
          sentWith={sentWith}
          waited={waited}
          onConfidence={(value) => twoStep.press(`c${value}`, () => submit(value))}
          onDontKnow={() => twoStep.press('dk', () => submit(null, true))}
        />
      ) : !result ? (
        <div className="space-y-3 border-t border-border pt-4">
          <p className="text-sm text-muted" aria-live="polite">
            {submitting ? (
              <span className="font-medium text-text">
                {waitingText(waited, MARKING)}
                {/* After a minute, send it again: the server marks it once, so this can't count it twice.
                    (Not on the phone, whose server instances don't share the lock that waits for the first.) */}
                {waited >= 60 && !CLOUD && (
                  <Button size="sm" variant="ghost" className="ml-2 align-middle" onClick={tryAgain}>
                    Try again
                  </Button>
                )}
              </span>
            ) : twoStep.armed ? (
              <span className="font-medium text-accent">
                {ARMED_LABEL[twoStep.armed] ?? 'Press it again'}: press it again to confirm,{' '}
                {/* Trying with a hint keeps you working out the answer; none taken yet, so offer one. */}
                {twoStep.armed === 'dk' && hints === 0 && !noHelp ? 'or H for a hint first.' : 'or choose another.'}
              </span>
            ) : leftBox ? (
              <span className="font-medium text-accent">How sure are you? Press 1–4, then the same key again to submit.</span>
            ) : (
              <>
                How sure are you? Choose, then press again to submit. <WhyLink id="confidence" />
                {TYPED_KINDS.has(item.kind) && (
                  <span className="text-xs">
                    {' '}
                    In the answer box, <kbd>{modKey()}</kbd>
                    <kbd>↵</kbd> takes you here.
                  </span>
                )}
              </>
            )}
          </p>
          <div className={clsx('flex flex-wrap gap-2 rounded-lg', leftBox && !twoStep.armed && ARMED)}>
            {CONFIDENCE.map((c) => (
              <Button
                key={c.value}
                onClick={() => twoStep.press(`c${c.value}`, () => submit(c.value))}
                disabled={!hasAnswer(item, draft) || submitting}
                loading={submitting && sentWith === `c${c.value}`}
                variant={c.value >= 3 ? 'primary' : 'secondary'}
                className={clsx(twoStep.armed === `c${c.value}` && ARMED)}
                aria-pressed={twoStep.armed === `c${c.value}`}
              >
                <kbd className="border-current/30 bg-transparent text-current">{c.value}</kbd> {c.label}
              </Button>
            ))}
            <Button
              variant="ghost"
              onClick={() => twoStep.press('dk', () => submit(null, true))}
              disabled={submitting}
              className={clsx(twoStep.armed === 'dk' && ARMED)}
              aria-pressed={twoStep.armed === 'dk'}
            >
              <kbd>0</kbd> I don't know
            </Button>
            <Button
              variant="ghost"
              onClick={() => twoStep.press('new', () => submit(null, false, true))}
              disabled={submitting}
              className={clsx(twoStep.armed === 'new' && ARMED)}
              aria-pressed={twoStep.armed === 'new'}
              tip="Some ideas in this question are new to you: learn them first, then come back to it"
            >
              <Puzzle className="h-4 w-4" /> New to me <kbd>N</kbd>
            </Button>
          </div>
          {!noHelp && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Button variant="ghost" size="sm" onClick={hint} disabled={hints >= MAX_HINTS || tutor.busy}>
                <Lightbulb className="h-4 w-4" /> Hint {hints > 0 && `(${hints}/${MAX_HINTS})`} <kbd>H</kbd>
              </Button>
              {hints >= MAX_HINTS && !revealed && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => twoStep.press('reveal', reveal)}
                  className={clsx(twoStep.armed === 'reveal' && ARMED)}
                  aria-pressed={twoStep.armed === 'reveal'}
                >
                  {twoStep.armed === 'reveal' ? 'Click again to show it' : 'Show solution'}
                </Button>
              )}
              {hints > 0 && <span className="text-xs text-muted">A right answer counts for a little less with a hint.</span>}
            </div>
          )}
        </div>
      ) : result.held ? (
        <HeldAnswer onContinue={onContinue} />
      ) : plan ? (
        <CatchupPlanCard plan={plan} onStart={onContinue} />
      ) : newToMe && result.attempt_id ? (
        <NewToMePanel
          sessionId={sessionId}
          source={{ kind: 'item', itemId: item.id, attemptId: result.attempt_id }}
          diagnostic={isDiagnostic}
          selected={unknown}
          setSelected={setUnknown}
          onConcepts={onConcepts}
          onPlanned={setPlan}
          onShowAnswer={showAnswer}
        />
      ) : (
        <>
        {result.help_nudge && !CLOUD && (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 px-3 py-1.5 text-sm text-accent hover:bg-accent-soft"
            onClick={() => {
              setShowLesson(true)
              setStartHelp(result.help_nudge)
              window.scrollTo?.({ top: 0 })
            }}
          >
            <Lightbulb className="h-4 w-4" /> Missed it? {helpLabel(result.help_nudge.kind)} on part {result.help_nudge.part + 1} of the lesson
          </button>
        )}
        <FeedbackView
          result={result}
          kind={item.kind}

          language={item.language}
          level={item.level}
          topic={data.topic}
          onContinue={onContinue}
          held={held}
          diagnostic={isDiagnostic}
          onNewToMe={() => setNewToMe(true)}
          context={data.context}
          onSlipped={onSlipped}
          onRegraded={(d) => {
            // The answer on screen counts at its new mark (`reply`); an earlier one only shows it.
            setResult(d.reply ?? { ...result, score: d.score, feedback: d.feedback })
            if (d.reply) onAnswered(d.reply)
          }}
        />
        </>
      )}
    </div>
  )
}


// Tailwind's lg, as Session's WIDE: where the card sits beside the answer.
const WIDE = '(min-width: 1024px)'

function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const mq = window.matchMedia(WIDE)
    const onChange = () => setWide(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return wide
}

/** An open-book question's reference card: the facts you'd look up at work (flags, signatures,
 * constants), never the answer. Open from the start; reading it is not a hint. On a narrow screen it
 * sits above the answer and can be folded away; on a wide one it stays beside it. */
function ReferencePanel({ reference }: { reference: string }) {
  const wide = useWide()
  const [open, setOpen] = useState(true)
  const shown = wide || open
  return (
    <section aria-label="Reference" className="rounded-xl border border-border bg-surface-2/40 p-4 lg:sticky lg:top-6">
      <div className="flex items-center gap-2">
        <BookMarked className="h-4 w-4 shrink-0 text-accent" />
        <h2 className="text-sm font-medium">Reference</h2>
        {!wide && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="reference-card"
            className="ml-auto rounded-md px-2 py-1 text-xs text-muted hover:text-accent"
          >
            {open ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {shown && (
        <div id="reference-card" className="mt-3">
          <p className="mb-2 text-xs text-muted">Look things up as you would at work: using this doesn't count as a hint.</p>
          <Markdown className="prose-sm!">{reference}</Markdown>
        </div>
      )}
    </section>
  )
}

/** The phone's answer controls, pinned to the bottom (and above the keyboard): how sure you are, as
 * four big buttons, then the same one again to submit; or "I don't know". */
function PhoneAnswerBar({
  armed,
  canAnswer,
  submitting,
  sentWith,
  waited,
  onConfidence,
  onDontKnow,
}: {
  armed: string | null
  canAnswer: boolean
  submitting: boolean
  /** The button that sent the answer being marked: it shows the spinner (`armed` is cleared on sending). */
  sentWith: string | null
  /** Seconds the answer has been out being marked. */
  waited: number
  onConfidence: (value: number) => void
  onDontKnow: () => void
}) {
  const keyboard = useKeyboardInset()
  return (
    <>
    <div className="h-52" aria-hidden />
    <PinnedToBottom>
    <div
      className="glass-dense pb-safe fixed inset-x-0 bottom-0 z-20 border-t pt-3"
      style={keyboard ? { bottom: keyboard } : undefined}
    >
      <div className="mx-auto max-w-xl space-y-2 px-4">
      <p className="text-center text-sm text-muted" aria-live="polite">
        {submitting ? (
          waitingText(waited, MARKING)
        ) : armed ? (
          <span className="font-medium text-accent">{ARMED_LABEL[armed] ?? 'Tap it again'}: tap again to confirm.</span>
        ) : canAnswer ? (
          'How sure are you? Tap one, then tap it again.'
        ) : (
          'Answer, then say how sure you are.'
        )}
      </p>
      <div className="grid grid-cols-2 gap-2">
        {CONFIDENCE.map((c) => (
          <Button
            key={c.value}
            onClick={() => onConfidence(c.value)}
            disabled={!canAnswer || submitting}
            loading={submitting && sentWith === `c${c.value}`}
            variant={c.value >= 3 ? 'primary' : 'secondary'}
            className={clsx('h-12', armed === `c${c.value}` && ARMED)}
            aria-pressed={armed === `c${c.value}`}
          >
            {c.label}
          </Button>
        ))}
      </div>
      <Button
        variant="ghost"
        onClick={onDontKnow}
        disabled={submitting}
        loading={submitting && sentWith === 'dk'}
        className={clsx('h-11 w-full', armed === 'dk' && ARMED)}
        aria-pressed={armed === 'dk'}
      >
        I don't know
      </Button>
      </div>
    </div>
    </PinnedToBottom>
    </>
  )
}

/** On the phone, bars pinned to the bottom of the screen are drawn at the top of the page (a
 * portal): inside an animated step they'd be pinned to the step instead (a transform makes its
 * own frame for position: fixed). Outside the step, hiding it doesn't hide them: they go while
 * you look back at an earlier step. */
function PinnedToBottom({ children }: { children: ReactNode }) {
  const paused = useContext(StepPaused)
  return paused ? null : createPortal(children, document.body)
}

/** The score as a percentage, counting up from zero. */
const POINT_MARK: Record<InterviewPointMark['met'], { label: string; glyph: string }> = {
  yes: { label: 'Met', glyph: '✓' },
  mostly: { label: 'Mostly met', glyph: '✓' },
  partly: { label: 'Partly met', glyph: '½' },
  no: { label: 'Missed', glyph: '✗' },
}

function Score({ value }: { value: number }) {
  const shown = useCountUp(Math.round(value * 100), 700, 150)
  return <span className="text-sm font-semibold tabular-nums opacity-80">{Math.round(shown)}%</span>
}

/** A disputed answer marked again (api/learn.py dispute). reply: the answer on screen, replayed at its
 * new mark (what it now counts for); null for an earlier answer, whose mark is only corrected. */
type Regraded = { score: number; previous: number; feedback: AnswerResult['feedback']; reply: AnswerResult | null }

/** Why the mark isn't either marker's own: a near miss is marked twice and averaged (engine grade.second_mark). */
function MarkedTwice({ marks }: { marks: [number, number] }) {
  const [first, second] = marks.map((m) => Math.round(m * 100))
  return (
    <p className="text-sm text-muted">
      Close to right, so it was marked twice: {first === second ? `${first}% both times.` : `${first}% and ${second}%. Your mark is the average.`}
    </p>
  )
}

/** How an answer went: the verdict, feedback, explanation, your note and the note box. past: an
 * earlier answer you went back to, so nothing on it starts anything new (no "new to me" catch-up). */
export function FeedbackView({
  result,
  kind,
  level,
  topic,
  onContinue,
  diagnostic,
  onNewToMe,
  past = false,
  held = false,
  continueLabel = 'Continue',
  language = 'python',
  context,
  onSlipped,
  onRegraded,
}: {
  result: AnswerResult
  kind: string
  /** The language a code answer is in, for the model answer's highlighting. */
  language?: string
  level: number
  topic: { id: string; track_id: string }
  onContinue: () => void
  diagnostic: boolean
  onNewToMe?: () => void
  past?: boolean
  /** Continue waits (a moment after a miss). */
  held?: boolean
  continueLabel?: string
  /** Why the question was asked (its step type): only some steps' misses can be erased. */
  context?: string
  /** Offers "Silly mistake" on a miss still on screen; called once it's erased, to move on. */
  onSlipped?: () => void
  /** A disputed grade came back: the new mark, to show in place of this one. */
  onRegraded?: (dispute: Regraded) => void
}) {
  const f = result.feedback
  const score = result.score ?? 0
  const verdict = f.verdict ?? (score >= CORRECT_SCORE ? 'correct' : score >= PARTLY_SCORE ? 'partially_correct' : 'incorrect')
  const [disputing, setDisputing] = useState(false)
  const [reason, setReason] = useState('')
  const [sendingDispute, setSendingDispute] = useState(false)
  const [disputeError, setDisputeError] = useState<unknown>(null)
  const [disputeResult, setDisputeResult] = useState<{ score: number; previous: number } | null>(null)
  const claudeGraded = ['short', 'scenario', 'design', 'review_diff', 'critique', 'argue'].includes(kind)
  const [slipping, setSlipping] = useState(false)
  const [slipError, setSlipError] = useState<unknown>(null)
  // A miss you misread, still on screen: erased, and the session moves on (engine/slip.py).
  const canSlip = !!onSlipped && !past && !diagnostic && !!result.attempt_id && score < CORRECT_SCORE
    && verdict !== 'dont_know' && (SLIP_STEPS as readonly string[]).includes(context ?? '')

  const tone =
    verdict === 'correct'
      ? 'good'
      : verdict === 'partially_correct'
        ? 'warn'
        : verdict === 'dont_know' || verdict === 'pretest'
          ? 'muted'
          : 'bad'
  const Icon =
    verdict === 'correct'
      ? CheckCircle2
      : verdict === 'dont_know' || verdict === 'pretest'
        ? CircleHelp
        : verdict === 'partially_correct'
          ? AlertTriangle
          : XCircle
  const title = {
    correct: 'Correct',
    partially_correct: 'Partly right',
    incorrect: 'Not quite',
    dont_know: "That's fine: here's the answer",
    pretest: 'Answer saved: the lesson is next',
  }[verdict]

  // The feedback opens at its verdict: if that landed low on the screen (a long question above it),
  // bring it up, rather than opening at the Continue button below the explanation.
  const top = useRef<HTMLDivElement>(null)
  // Focus goes to the verdict (a screen reader reads it out; Enter still continues from there), not
  // to Continue below the explanation.
  const verdictBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = top.current
    if (el && !past && el.getBoundingClientRect().top > window.innerHeight * 0.6) el.scrollIntoView({ block: 'start' })
    if (!past) verdictBox.current?.focus({ preventScroll: true })
  }, [])

  if (verdict === 'pretest')
    return (
      <div className="space-y-4 border-t border-border pt-4">
        <div className="flex items-center gap-3 rounded-lg bg-surface-2 p-3">
          <Icon className="h-5 w-5 shrink-0" />
          <span className="font-medium">{title}</span>
        </div>
        <p className="text-sm text-muted">
          Keep this question in mind while you read: the lesson answers it, and you'll get it again right after.
        </p>
        <Button variant="primary" onClick={onContinue} autoFocus>
          {continueLabel} <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
        </Button>
      </div>
    )

  const markSlip = async () => {
    if (!result.attempt_id || !onSlipped || slipping) return
    setSlipping(true)
    setSlipError(null)
    try {
      const { slips } = await api.post<{ slips: number }>(`/attempts/${result.attempt_id}/slip`)
      island(slips > 1 ? `Erased: ${plural(slips, 'silly mistake')} marked on this topic` : 'Erased as a silly mistake', 'saved')
      onSlipped()
    } catch (e) {
      setSlipError(e) // beside the button
      setSlipping(false)
    }
  }

  const dispute = async () => {
    if (!result.attempt_id || !reason.trim() || sendingDispute) return
    setSendingDispute(true)
    setDisputeError(null)
    try {
      const r = await api.post<Regraded>(`/attempts/${result.attempt_id}/dispute`, { reason })
      setDisputeResult(r)
      setDisputing(false)
      onRegraded?.(r)
    } catch (e) {
      setDisputeError(e) // beside the button; what you wrote stays
    } finally {
      setSendingDispute(false)
    }
  }

  return (
    <div ref={top} className="animate-step-in scroll-mt-24 space-y-4 border-t border-border pt-4">
      <div
        ref={verdictBox}
        tabIndex={-1}
        className={clsx(
          'flex flex-wrap items-center gap-3 rounded-lg border p-3 outline-none',
          tone === 'good' && 'animate-pop border-good/30 bg-good-soft text-good',
          tone === 'warn' && 'animate-pop border-warn/30 bg-warn-soft text-warn',
          tone === 'bad' && 'animate-step-in border-bad/30 bg-bad-soft text-bad',
          tone === 'muted' && 'animate-pop border-transparent bg-surface-2 text-text',
        )}
      >
        <Icon className={clsx('h-5 w-5 shrink-0', tone === 'good' && 'animate-pop [animation-delay:80ms]')} />
        <span className="font-medium">{title}</span>
        {verdict !== 'dont_know' && verdict !== 'pretest' && <Score value={score} />}
        {!past && result.newly_mastered && result.mastery && (
          <span className="ml-auto animate-pop-big [animation-delay:250ms]">
            <span className="shimmer-good flex items-center gap-1.5 rounded-full border border-good/40 px-3 py-1 text-sm font-semibold text-good">
              <Sparkles className="h-4 w-4 animate-flicker" /> Level {result.mastery.level} mastered
            </span>
          </span>
        )}
      </div>

      {result.testout && result.testout.passed !== null && (
        <div
          className={clsx(
            'rounded-lg border p-3 text-sm',
            result.testout.passed ? 'border-good/40 bg-good-soft text-good' : 'border-border bg-surface-2',
          )}
        >
          {result.testout.passed
            ? testedOut(result.testout.level, result.testout.waits)
            : "Not this time, and that's useful to know. Its lesson and practice come next, so you learn it the usual way."}
        </div>
      )}

      {result.high_confidence_error && (
        <div className="flex gap-2 rounded-lg border border-warn/40 p-3 text-sm">
          <MessageSquareWarning className="h-4 w-4 shrink-0 text-warn" />
          <span>
            You were sure of this one. Read where it went wrong below: it comes back soon, so you can check it has
            stuck. <WhyLink id="confidence" />
          </span>
        </div>
      )}

      {!!result.tutor_help && (score ?? 0) >= CORRECT_SCORE && (
        <p className="text-sm text-muted">
          Right, and counted for a little less: it took {plural(result.tutor_help, 'hint')}.
          {result.led && ' That’s too many for it to show this level’s ideas on its own, so another question will check them.'}
        </p>
      )}

      {f.marks && <MarkedTwice marks={f.marks} />}
      {f.feedback && <Markdown>{f.feedback}</Markdown>}

      {!!f.points?.length && (
        <ul className="stagger space-y-1.5 text-sm">
          {f.points.map((p, i) => (
            <li key={p.point} className="flex gap-2" style={{ '--i': i + 2 } as React.CSSProperties}>
              <span
                className={clsx(
                  'mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                  p.asked === false && 'bg-surface-2 text-muted',
                  p.asked !== false && p.met === 'yes' && 'bg-good-soft text-good',
                  // Counts as met; the outline says a detail is still worth adding (see its note).
                  p.asked !== false && p.met === 'mostly' && 'border border-good/40 text-good',
                  p.asked !== false && p.met === 'partly' && 'bg-warn-soft text-warn',
                  p.asked !== false && p.met === 'no' && 'bg-bad-soft text-bad',
                )}
                aria-label={p.asked === false ? 'Not marked' : POINT_MARK[p.met].label}
              >
                {p.asked === false ? '+' : POINT_MARK[p.met].glyph}
              </span>
              <span>
                <Markdown className="prose-sm! inline [&_p]:inline [&_p]:my-0">{p.point}</Markdown>
                {p.asked === false && <span className="text-muted"> · The question didn’t ask for this, so it isn’t marked.</span>}
                {p.note && <span className="text-muted"> · {p.note}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {f.shell && <ShellOutput run={f.shell} check={f.shell.error || f.shell.check} />}
      {f.sql && <SqlFeedback run={f.sql} expected={f.expected_output} />}
      {f.repo_tests && <ChangeResult run={f.repo_tests} diff={f.diff} />}
      {f.exploit && (
        <p className="text-sm">
          <Badge tone={f.exploit === 'blocked' ? 'good' : 'bad'}>{f.exploit === 'blocked' ? 'Attack blocked' : 'The attack still works'}</Badge>
        </p>
      )}
      {f.debug && <ChangeResult run={f.debug} diff={f.diff} />}
      {f.expected_output !== undefined && kind !== 'sql' && (
        <div>
          {f.output_note && <p className="mb-2 text-sm">{f.output_note}</p>}
          <p className="mb-1 text-sm font-medium text-muted">{kind === 'numeric' ? 'The answer' : 'Actual output'}</p>
          <pre className="rounded-lg bg-[var(--code-bg)] p-3 font-mono text-sm text-[var(--code-text)]">{f.expected_output || '(nothing)'}</pre>
        </div>
      )}
      {f.bug_line !== undefined && f.original !== undefined && (
        <div>
          <p className="mb-1 text-sm font-medium text-muted">The changed line ({f.bug_line} of the code shown) really says</p>
          <pre className="rounded-lg bg-[var(--code-bg)] p-3 font-mono text-sm text-[var(--code-text)]">{f.original}</pre>
        </div>
      )}
      {f.accepted && f.accepted.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-medium text-muted">Where it is</p>
          <pre className="rounded-lg bg-[var(--code-bg)] p-3 font-mono text-sm text-[var(--code-text)]">{f.accepted.join('\n')}</pre>
        </div>
      )}
      {f.correct_lines && (
        <div>
          <p className="mb-1 text-sm font-medium text-muted">Correct order</p>
          <pre className="rounded-lg bg-[var(--code-bg)] p-3 font-mono text-sm text-[var(--code-text)]">{f.correct_lines.join('\n')}</pre>
        </div>
      )}
      {f.prompt_results && (
        <div>
          <p className="mb-1 text-sm font-medium text-muted">
            Your prompt on the hidden cases: {f.passed ?? 0} of {f.total ?? 0} right
          </p>
          <PromptCases cases={f.prompt_results} />
        </div>
      )}
      {f.agent_code && (
        <details className="text-sm" open={(f.passed ?? 0) < (f.total ?? 0)}>
          <summary className="cursor-pointer font-medium text-muted">The code the agent wrote from your spec</summary>
          <pre className="mt-2 max-h-96 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{f.agent_code}</pre>
        </details>
      )}
      {f.tests && <TestList passed={f.passed ?? 0} total={f.total ?? 0} error={f.error} tests={f.tests} />}
      {f.capped && <p className="text-sm text-muted">A failing test means it isn’t right yet, so the mark stops at {Math.round(score * 100)}%.</p>}

      {!!f.misconceptions?.length && (
        <div className="text-sm">
          <p className="font-medium">Misconceptions spotted</p>
          <ul className="stagger mt-1 list-disc pl-5 text-muted">
            {f.misconceptions.map((m, i) => (
              <li key={m} style={{ '--i': i + 2 } as React.CSSProperties}>
                {m}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(f.explanation || (f.reference_answer && verdict !== 'correct')) && (
        <details className="rounded-lg border border-border p-3" open={verdict !== 'correct'}>
          <summary className="cursor-pointer text-sm font-medium">
            Explanation{f.reference_answer && kind !== 'mcq' ? ' and model answer' : ''}
          </summary>
          <div className="mt-3 space-y-3">
            {f.explanation && <Markdown>{f.explanation}</Markdown>}
            {f.reference_answer && kind !== 'mcq' && (
              <>
                <p className="text-sm font-medium text-muted">Model answer</p>
                <Markdown>{kind === 'code' ? '```' + language + '\n' + f.reference_answer + '\n```' : f.reference_answer}</Markdown>
              </>
            )}
          </div>
        </details>
      )}

      {result.pretest_skipped && (
        <p className="text-sm text-muted">
          That was the idea of the question from before the lesson too, so it won't be asked again now.
        </p>
      )}

      {result.your_note && (
        <section className="space-y-2">
          <p className="inline-flex items-center gap-1.5 text-sm font-medium">
            <NotebookPen className="h-4 w-4 text-accent" />{' '}
            {result.your_note.match === 'latest' ? `Your latest L${result.your_note.level} note on this topic` : 'Your note on this'}
          </p>
          <NoteCard note={result.your_note} topic={topic} />
        </section>
      )}
      {!diagnostic && result.attempt_id && !CLOUD && (
        <NoteComposer topic={topic} level={level} attemptId={result.attempt_id} prompts={result.note_prompts ?? []}
          {...(verdict === 'correct' && { title: 'Add a note', tip: 'Something worth remembering, in your own words' })} />
      )}

      {disputeResult && (
        <p className="text-sm text-muted">
          Re-graded: {Math.round(disputeResult.previous * 100)}% → {Math.round(disputeResult.score * 100)}%
        </p>
      )}
      {disputing && (
        <div className="space-y-2">
          <p className="text-sm text-muted">
            Point to where your answer already makes the point. It’s marked again exactly as you wrote it, so anything new here can’t earn marks.
          </p>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            aria-label="Why you think the grade is wrong"
            placeholder="Where does your answer say it? For example: “my second sentence covers that”"
            className="w-full rounded-lg border border-border bg-surface p-3 text-sm outline-none focus:border-accent"
          />
          <Button size="sm" onClick={dispute} disabled={!reason.trim()} loading={sendingDispute}>
            Ask for a re-grade
          </Button>
          {disputeError != null && <ErrorBox error={disputeError} />}
        </div>
      )}

      {CLOUD && <div className="h-24" aria-hidden />}
      {CLOUD && (
        <PinnedToBottom>
          <div className="glass-dense pb-safe fixed inset-x-0 bottom-0 z-20 border-t px-4 pt-3">
            <Button variant="primary" onClick={onContinue} disabled={held} autoFocus={past} size="lg" className="mx-auto flex h-14 w-full max-w-xl text-lg">
              {continueLabel}
            </Button>
          </div>
        </PinnedToBottom>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {!CLOUD && (
        <Button variant="primary" onClick={onContinue} disabled={held} autoFocus={past}>
          {continueLabel} <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
        </Button>
        )}
        {verdict !== 'correct' && result.attempt_id && !CLOUD && onNewToMe && !past && (
          <Button variant="ghost" size="sm" onClick={onNewToMe} tip="Learn the ideas you were missing, then try it again">
            <Puzzle className="h-4 w-4" /> Some of this was new to me
          </Button>
        )}
        {claudeGraded && !disputing && !disputeResult && !diagnostic && verdict !== 'correct' && (
          <Button variant="ghost" size="sm" onClick={() => setDisputing(true)}>
            Dispute grade
          </Button>
        )}
        {canSlip && (
          <Tip text="Misread it, though you know this? Erase this answer and move on, as if it was never asked.">
            <Button variant="ghost" size="sm" onClick={markSlip} loading={slipping}>
              Silly mistake
            </Button>
          </Tip>
        )}
        {canSlip && <WhyLink id="silly-mistakes" />}
      </div>
      {slipError != null && <ErrorBox error={slipError} />}
    </div>
  )
}

/** An SQL answer marked: what's off, then your result beside the expected one. */
function SqlFeedback({ run, expected }: { run: SqlRun & { note: string }; expected?: string }) {
  const want = expected ? expectedSql(expected) : null
  return (
    <div className="space-y-3">
      {run.note && !run.error && <p className="text-sm">{run.note}</p>}
      <div className="grid gap-3 md:grid-cols-2">
        <SqlTable run={run} label="Your result" />
        {want && <SqlTable run={want.run} label={want.ordered ? 'Expected, in this order' : 'Expected (in any order)'} />}
      </div>
    </div>
  )
}
