import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CheckCircle2, Coffee, Flag, Keyboard, MoreHorizontal, SkipForward, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, ApiError, CORRECT_SCORE, type AnswerResult, type SessionSummary, type Step } from '../api'
import { ItemStep } from '../components/session/ItemStep'
import { WaitingForStep } from '../components/Preparation'
import { CatchupBanner } from '../components/session/Catchup'
import { SessionLight, signal } from '../components/SessionLight'
import { CompleteView, ExplainStep, LessonStep, type MasteredLevel } from '../components/session/LessonStep'
import { ShortcutsOverlay } from '../components/session/ShortcutsOverlay'
import { MathsNotation } from '../components/math/notation'
import { TutorPanel, useTutor } from '../components/Tutor'
import { ARMED, Button, ErrorBox, ProgressBar, Spinner, useTwoStep } from '../components/ui'
import { CLOUD } from '../mode'

// A short quiet rest after a stretch of study helps it consolidate (Dewar et al., 2012), and two
// shorter stretches beat one long one.
const BREAK_AFTER_MS = 40 * 60 * 1000
// Wide enough for the tutor beside the question (Tailwind's lg).
const WIDE = '(min-width: 1024px)'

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
    <div className="mb-5 flex flex-wrap items-center gap-3 rounded-lg border border-accent/30 bg-accent-soft/40 p-4 text-sm">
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
  return (
    <span
      className="inline-flex animate-pop items-center gap-2 rounded-full border border-accent/30 bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent"
      title="Since you opened this session"
    >
      <span className="inline-flex items-center gap-1">
        <CheckCircle2 className="h-3.5 w-3.5" />
        <span key={right} className="inline-block animate-bump tabular-nums">
          {right}
        </span>{' '}
        right
      </span>
      {learned > 0 && (
        <span className="inline-flex items-center gap-1 text-good">
          <Sparkles className="h-3.5 w-3.5" />
          <span key={learned} className="inline-block animate-bump tabular-nums">
            {learned}
          </span>{' '}
          {learned === 1 ? 'level' : 'levels'} learned
        </span>
      )}
    </span>
  )
}

function isTyping(e: KeyboardEvent) {
  const el = e.target
  if (!(el instanceof HTMLElement)) return false
  return el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable || !!el.closest('.monaco-editor')
}

/** The phone's session header, clear of the Dynamic Island: leave, how far you are, and a menu for
 * skipping a question or ending the session (each a second tap to confirm). */
function PhoneHeader({
  progress,
  onExit,
  onSkip,
  onEnd,
}: {
  progress: { done: number; total: number; minutes_left: number } | null
  onExit: () => void
  onSkip?: () => void
  onEnd?: () => void
}) {
  const [menu, setMenu] = useState(false)
  const confirm = useTwoStep()
  return (
    <header className="glass-dense pt-safe sticky top-0 z-30 border-b">
      <div className="mx-auto flex max-w-xl items-center gap-2 px-2 pb-2">
        <button onClick={onExit} className="grid h-11 w-11 place-items-center text-muted" aria-label="Leave (it's saved)">
          <X className="h-6 w-6" />
        </button>
        <div className="min-w-0 flex-1">
          {progress && (
            <>
              <ProgressBar value={progress.total ? progress.done / progress.total : 0} />
              <p className="mt-1 text-xs text-muted tabular-nums">
                {Math.min(progress.done + 1, progress.total)} of {progress.total}
                {progress.minutes_left > 0 && ` · ~${progress.minutes_left} min`}
              </p>
            </>
          )}
        </div>
        {(onSkip || onEnd) && (
          <div className="relative">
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
              <div className="absolute top-12 right-0 w-60 overflow-hidden surface rounded-xl border border-border shadow-lg">
                {onSkip && (
                  <button
                    className={'flex h-12 w-full items-center gap-2 px-4 text-left ' + (confirm.armed === 'skip' ? 'bg-accent-soft text-accent' : '')}
                    onClick={() => confirm.press('skip', () => (setMenu(false), onSkip()))}
                  >
                    <SkipForward className="h-4 w-4" /> {confirm.armed === 'skip' ? 'Tap again to skip' : 'Skip this question'}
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
  const current = useQuery({ queryKey: key, queryFn: () => api.get<Step>(`/sessions/${sessionId}/current`), retry: false })
  const [advancing, setAdvancing] = useState(false)
  const [ending, setEnding] = useState(false)
  const [advanceError, setAdvanceError] = useState<unknown>(null)
  const [draft, setDraft] = useState({ text: '', hintLevel: 0 })
  const [answered, setAnswered] = useState(false)
  const [loadedOnce, setLoadedOnce] = useState(false)
  const skipConfirm = useTwoStep() // skipping a question takes two clicks
  const endConfirm = useTwoStep() // and so does ending the session
  // Kept in the page only, so a reload mid-session starts them again.
  const [right, setRight] = useState(0)
  const [mastered, setMastered] = useState<MasteredLevel[]>([])
  const [showKeys, setShowKeys] = useState(false)
  const closeKeys = useCallback(() => setShowKeys(false), [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '?' && !isTyping(e)) {
        e.preventDefault()
        setShowKeys(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const step = current.data
  if (step && !loadedOnce) setLoadedOnce(true) // remembered across the gaps while the next step loads
  const thread =
    step?.type === 'item' ? `item:${step.item.id}` : step && step.type !== 'complete' ? `topic:${step.topic.id}` : null
  // The tutor sits beside the question on a wide window and slides over it on a narrow one (say,
  // beside Obsidian), so it starts open only where it fits.
  const tutor = useTutor(CLOUD ? null : thread, !CLOUD && window.matchMedia(WIDE).matches) // no tutor on the phone
  const { setOpen: setTutorOpen } = tutor
  useEffect(() => {
    // Narrowing the window (to put Obsidian beside it, say) folds the tutor away rather than
    // leaving it over the question.
    const mq = window.matchMedia(WIDE)
    const onChange = (e: MediaQueryListEvent) => !e.matches && setTutorOpen(false)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [setTutorOpen])

  const go = async (path: 'next' | 'skip') => {
    setAdvancing(true)
    setAdvanceError(null)
    qc.setQueryData(key, undefined)
    try {
      const next = await api.post<Step>(`/sessions/${sessionId}/${path}`)
      qc.setQueryData(key, next)
      setDraft({ text: '', hintLevel: 0 })
      setAnswered(false)
      window.scrollTo({ top: 0 })
    } catch (e) {
      setAdvanceError(e)
    } finally {
      setAdvancing(false)
      qc.invalidateQueries({ queryKey: ['today'] })
      qc.invalidateQueries({ queryKey: ['prepare'] })
      qc.invalidateQueries({ queryKey: ['progress'] })
    }
  }

  // Leaving pauses the session; it can be resumed from Today.
  const exit = () => navigate('/')

  // Ending stops here: answers so far count, the rest of the queue is dropped, and the day's
  // study log, dashboard and mistakes in Obsidian are updated.
  const endSession = async () => {
    setEnding(true)
    setAdvancing(true)
    setAdvanceError(null)
    try {
      const r = await api.post<{ summary: SessionSummary }>(`/sessions/${sessionId}/end`)
      qc.setQueryData(key, { type: 'complete', summary: r.summary })
    } catch (e) {
      setAdvanceError(e)
    } finally {
      setEnding(false)
      setAdvancing(false)
      qc.invalidateQueries({ queryKey: ['today'] })
    }
  }

  const onAnswered = (r: AnswerResult) => {
    setAnswered(true)
    qc.invalidateQueries({ queryKey: ['status'] })
    const verdict = r.feedback.verdict
    if (r.score !== null && r.score >= CORRECT_SCORE && verdict !== 'pretest') setRight((n) => n + 1)
    if (r.newly_mastered && r.mastery && step?.type === 'item') {
      setTimeout(() => signal('learned'), 600) // after the right answer's own glow has begun
      const level = { topic: step.topic.name, topicId: step.topic.id, level: r.mastery.level }
      setMastered((m) => (m.some((x) => x.topicId === level.topicId && x.level === level.level) ? m : [...m, level]))
    }
  }

  const error = current.error ?? advanceError
  const loading = current.isLoading || advancing
  const progress = step && step.type !== 'complete' ? step.progress : null
  const stepKey =
    step?.type === 'item'
      ? `item:${step.item.id}`
      : step?.type === 'lesson'
        ? `lesson:${step.topic.id}:${step.step.level}:${step.step.part ?? 0}`
        : step?.type === 'explain'
          ? `explain:${step.topic.id}`
          : 'complete'

  const canSkip = step?.type === 'item' && !step.step.answered && !answered && !loading
  const canEnd = !!step && step.type !== 'complete' && !ending

  return (
    <MathsNotation.Provider value={!!step && step.type !== 'complete' && step.topic.track_id === 'maths'}>
    <div className={CLOUD ? 'page-backdrop min-h-dvh' : 'flex h-full'}>
      <SessionLight />
      <div className={CLOUD ? '' : 'page-backdrop flex min-w-0 flex-1 flex-col'}>
        {CLOUD ? (
          <PhoneHeader
            progress={progress}
            onExit={exit}
            onSkip={canSkip ? () => go('skip') : undefined}
            onEnd={canEnd ? endSession : undefined}
          />
        ) : (
        <header className="glass-dense flex items-center gap-4 border-b px-6 py-3 shadow-card">
          <button onClick={exit} className="text-muted hover:text-text" aria-label="Leave session" title="Pause and leave">
            <X className="h-5 w-5" />
          </button>
          <div className="flex-1">
            {progress && (
              <>
                <ProgressBar value={progress.total ? progress.done / progress.total : 0} />
                <p className="mt-1 text-xs text-muted">
                  Step {Math.min(progress.done + 1, progress.total)} of ~{progress.total}
                  {progress.minutes_left > 0 && ` · about ${progress.minutes_left} min left`}
                </p>
              </>
            )}
          </div>
          {step?.type !== 'complete' && <Tally right={right} learned={mastered.length} />}
          {/* Not once it's answered, nor while the next step loads (it would skip one you haven't seen). */}
          {step?.type === 'item' && !step.step.answered && !answered && !loading && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => skipConfirm.press('skip', () => go('skip'))}
              title="Skip a broken or unclear question (click twice)"
              className={skipConfirm.armed ? ARMED : undefined}
              aria-pressed={skipConfirm.armed === 'skip'}
            >
              <SkipForward className="h-4 w-4" /> {skipConfirm.armed ? 'Click again to skip' : 'Skip'}
            </Button>
          )}
          {step && step.type !== 'complete' && !ending && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => endConfirm.press('end', endSession)}
              title="Finish now: your answers so far are saved, the remaining steps are dropped (click twice)"
              className={endConfirm.armed ? ARMED : undefined}
              aria-pressed={endConfirm.armed === 'end'}
            >
              <Flag className="h-4 w-4" /> {endConfirm.armed ? 'Click again to end' : 'End session'}
            </Button>
          )}
          {!tutor.open && step && step.type !== 'complete' && (
            <Button variant="ghost" size="sm" onClick={() => tutor.setOpen(true)}>
              <Bot className="h-4 w-4" /> Tutor
            </Button>
          )}
          {step && step.type !== 'complete' && (
            <Button variant="ghost" size="sm" onClick={() => setShowKeys(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
              <Keyboard className="h-4 w-4" />
            </Button>
          )}
        </header>
        )}
        {showKeys && <ShortcutsOverlay onClose={closeKeys} />}
        <div className={CLOUD ? '' : 'flex-1 overflow-y-auto'}>
          <div className={CLOUD ? 'mx-auto max-w-xl px-4 pt-4 pb-8' : 'mx-auto max-w-3xl px-6 py-8'}>
            {step?.type !== 'complete' && <BreakNudge />}
            {loading && ending && (
              <div className="flex h-48 items-center justify-center">
                <Spinner label="Ending the session and saving your progress…" />
              </div>
            )}
            {loading && !ending && <WaitingForStep sessionId={sessionId} first={!loadedOnce} />}
            {!loading && error != null && (
              <div className="space-y-3">
                <ErrorBox
                  error={error}
                  onRetry={error instanceof ApiError && error.status === 404 ? undefined : () => (advanceError ? go('next') : current.refetch())}
                />
                <p className="text-sm">
                  <Link to="/" className="text-accent underline">
                    Back to Today
                  </Link>
                </p>
                {error instanceof ApiError && error.code === 'billing' && (
                  <p className="text-sm">
                    <a href="https://console.anthropic.com/settings/billing" target="_blank" rel="noreferrer" className="text-accent underline">
                      Open Anthropic billing
                    </a>
                  </p>
                )}
                {error instanceof ApiError && error.code === 'no_api_key' && !CLOUD && (
                  <p className="text-sm">
                    <Link to="/settings" className="text-accent underline">
                      Add your API key in Settings
                    </Link>
                  </p>
                )}
              </div>
            )}
            {!loading && !error && step && (
              <div key={stepKey} className="animate-step-in">
                {(step.type === 'item' || step.type === 'lesson') && step.catchup && (
                  <div className="mb-5">
                    <CatchupBanner info={step.catchup} retry={step.type === 'item' && step.context === 'retry'} />
                  </div>
                )}
                {step.type === 'item' && (
                  <ItemStep
                    key={step.item.id}
                    data={step}
                    sessionId={sessionId}
                    tutor={tutor}
                    onAnswered={onAnswered}
                    onContinue={() => go('next')}
                    onDraftChange={(text, hintLevel) => setDraft({ text, hintLevel })}
                  />
                )}
                {step.type === 'lesson' && (
                  <LessonStep
                    key={`${step.topic.id}:${step.step.level}:${step.step.part ?? 0}`}
                    data={step}
                    onContinue={() => go('next')}
                  />
                )}
                {step.type === 'explain' && (
                  <ExplainStep key={step.topic.id} data={step} sessionId={sessionId} onContinue={() => go('next')} />
                )}
                {step.type === 'complete' && <CompleteView summary={step.summary} mastered={mastered} />}
              </div>
            )}
          </div>
        </div>
      </div>
      {!CLOUD && tutor.open && step && step.type !== 'complete' && (
        <aside
          className={
            'w-96 shrink-0 border-l border-border bg-surface ' +
            'max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-full max-lg:max-w-md max-lg:shadow-2xl'
          }
        >
          <TutorPanel
            tutor={tutor}
            draft={draft.text}
            hintLevel={draft.hintLevel}
            onClose={() => tutor.setOpen(false)}
            topic={step.topic}
            note={
              step.type !== 'item' || answered || step.step.answered
                ? undefined
                : step.context === 'diagnostic'
                  ? "The diagnostic finds what you already know, so asking about this question counts it as \"I don't know\"."
                  : 'Asking before you answer counts like a hint: a little less credit for this answer.'
            }
          />
        </aside>
      )}
    </div>
    </MathsNotation.Provider>
  )
}
