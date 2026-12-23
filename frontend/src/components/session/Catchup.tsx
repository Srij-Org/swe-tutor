// "New to me": pick the ideas in a question (or a lesson part) you've never met, get a short
// catch-up on them, then answer the question for real (or read the part again).

import { useMutation, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowRight, BookOpen, Check, ListChecks, Puzzle, RotateCcw, Sparkles } from 'lucide-react'
import { useContext, useEffect, useState } from 'react'
import { api, type CatchupInfo, type CatchupPlan, type Concept } from '../../api'
import { acting, typing, usePageKeys } from '../../focus'
import { timed } from '../../waits'
import { Button, ErrorBox, ProgressBar } from '../ui'
import { Waiting } from '../Waiting'
import { StepPaused } from './paused'

/** What the catch-up comes back to: a question you answered, or one part of a lesson (part
 * null: a lesson written before lessons came in parts). */
export type NewToMeSource =
  | { kind: 'item'; itemId: number; attemptId: number }
  | { kind: 'lesson'; lessonId: number; part: number | null }

/** "So you can answer …" for a question, "So you can follow …" for a lesson part. */
export const soYouCan = (c: { from?: 'question' | 'lesson'; gist: string }) =>
  `So you can ${c.from === 'lesson' ? 'follow' : 'answer'} “${c.gist}”`

/** Which ideas in the question (or lesson part) are new to you. A question above highlights them too. */
export function NewToMePanel({
  sessionId,
  source,
  diagnostic,
  selected,
  setSelected,
  onConcepts,
  onPlanned,
  onShowAnswer,
  onCancel,
}: {
  sessionId: number
  source: NewToMeSource
  diagnostic: boolean
  selected: Set<string>
  setSelected: (s: Set<string>) => void
  onConcepts?: (c: Concept[]) => void
  onPlanned: (plan: CatchupPlan) => void
  /** A question's answer, shown instead of a catch-up. */
  onShowAnswer?: () => Promise<void>
  /** A lesson part's: close the panel. */
  onCancel?: () => void
}) {
  const lesson = source.kind === 'lesson'
  const breakdown = useQuery({
    queryKey: lesson ? ['lesson-breakdown', source.lessonId, source.part] : ['breakdown', source.itemId],
    queryFn: () =>
      timed('breakdown', () => api.get<{ concepts: Concept[] }>(
        lesson
          ? `/lesson-breakdown/${source.lessonId}${source.part === null ? '' : `?part=${source.part}`}`
          : `/items/${source.itemId}/breakdown`,
      )),
    staleTime: Infinity,
  })
  const concepts = breakdown.data?.concepts ?? []
  const [extra, setExtra] = useState('')
  const [building, setBuilding] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const count = selected.size + (extra.trim() ? 1 : 0)

  useEffect(() => {
    if (breakdown.data) onConcepts?.(breakdown.data.concepts)
  }, [breakdown.data, onConcepts])

  const toggle = (name: string) => {
    const next = new Set(selected)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    setSelected(next)
  }

  const build = async () => {
    if (!count || building) return
    setBuilding(true)
    setError(null)
    try {
      onPlanned(
        await timed('catchup', () => api.post<CatchupPlan>(`/sessions/${sessionId}/catchup`, {
          ...(lesson ? { lesson_id: source.lessonId, part: source.part } : { attempt_id: source.attemptId }),
          unknown: [...selected],
          extra,
        })),
      )
    } catch (e) {
      setError(e)
    } finally {
      setBuilding(false)
    }
  }

  const show = useMutation({ meta: { inline: true }, mutationFn: async () => onShowAnswer?.() })

  const paused = useContext(StepPaused)
  // Keyboard: 1-6 tick an idea, Enter builds the catch-up (on a button, Enter is that button's own).
  usePageKeys((e) => {
    if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return
    const n = Number(e.key)
    if (n >= 1 && n <= concepts.length) {
      e.preventDefault()
      toggle(concepts[n - 1].name)
    } else if (e.key === 'Enter' && !acting(e.target)) {
      e.preventDefault()
      build()
    }
  }, !paused)

  return (
    <div className="space-y-4 rounded-xl border border-accent/30 bg-accent-soft/40 p-5">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg">
          <Puzzle className="h-5 w-5" />
        </span>
        <div>
          <h3 className="font-semibold">Which parts are new to you?</h3>
          <p className="text-sm text-muted">
            {lesson
              ? "Tick anything this part takes for granted that you haven't met before. The tutor teaches those first, then brings this part back."
              : `Tick anything you haven't met before, or tap it in the question. The tutor teaches those first, then brings this question back${diagnostic ? ' at the start of your next session' : ''}.`}
          </p>
        </div>
      </div>

      {breakdown.isLoading && (
        <div className="grid gap-2 sm:grid-cols-2" aria-label={`Breaking the ${lesson ? 'part' : 'question'} into its ideas`}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="shimmer h-16" />
          ))}
          <Waiting kind="breakdown" say={{ now: `Breaking the ${lesson ? 'part' : 'question'} into its ideas` }} className="text-xs text-muted sm:col-span-2" />
        </div>
      )}
      {breakdown.error != null && <ErrorBox error={breakdown.error} onRetry={() => breakdown.refetch()} />}

      {concepts.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {concepts.map((c, i) => {
            const on = selected.has(c.name)
            return (
              <button
                key={c.name}
                type="button"
                aria-pressed={on}
                onMouseDown={(e) => e.preventDefault()} // a click ticks it and leaves the keyboard be: Enter still builds
                onClick={() => toggle(c.name)}
                className={clsx(
                  'group flex items-start gap-3 rounded-lg border p-3 text-left transition-colors',
                  on ? 'border-accent bg-accent-soft' : 'border-border bg-surface hover:border-accent/50',
                )}
              >
                <span
                  className={clsx(
                    'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-micro',
                    on ? 'border-accent bg-accent text-accent-fg' : 'border-border text-muted',
                  )}
                >
                  {on ? <Check className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block font-medium">{c.name}</span>
                  <span className="block text-sm text-muted">{c.what}</span>
                </span>
                {on && <span className="ml-auto shrink-0 text-xs font-medium text-accent">New to me</span>}
              </button>
            )
          })}
        </div>
      )}

      {!breakdown.isLoading && (
        <input
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.repeat && build()}
          aria-label="Something else that’s new to you"
          placeholder="Something else? e.g. what “argmin” means"
          className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
        />
      )}

      {(error ?? show.error) != null && <ErrorBox error={error ?? show.error} />}

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={build} disabled={!count} loading={building}>
          Build my catch-up{count ? ` (${count})` : ''} <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
        </Button>
        {onShowAnswer && (
          <Button variant="ghost" size="sm" onClick={() => show.mutate()} disabled={building} loading={show.isPending}>
            Just show me the answer
          </Button>
        )}
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={building}>
            Never mind
          </Button>
        )}
      </div>
      {building && <Waiting kind="catchup" say={{ now: 'Planning your catch-up' }} />}
    </div>
  )
}

const STEP_ICON = { new: Sparkles, topic: BookOpen, retry: RotateCcw, revisit: RotateCcw, waiting: ListChecks }

/** The plan: what you'll learn, in order, then the question again. */
export function CatchupPlanCard({ plan, onStart }: { plan: CatchupPlan; onStart: () => void }) {
  const paused = useContext(StepPaused)
  usePageKeys((e) => {
    if (e.key !== 'Enter' || acting(e.target)) return
    e.preventDefault()
    onStart()
  }, !paused)
  return (
    <div className="space-y-4 rounded-xl border border-accent/30 bg-accent-soft/40 p-5">
      <div>
        <h3 className="flex items-center gap-2 font-semibold">
          <Puzzle className="h-5 w-5 text-accent" /> Your catch-up · ~{plan.minutes} min
        </h3>
        <p className="text-sm text-muted">{soYouCan(plan)}.</p>
      </div>
      <ol className="relative space-y-3 border-l border-accent/30 pl-6">
        {plan.steps.map((st, i) => {
          const Icon = STEP_ICON[st.kind]
          return (
            <li key={i} className="relative">
              <span
                className={clsx(
                  'absolute -left-[37px] flex h-6 w-6 items-center justify-center rounded-full border bg-surface',
                  st.kind === 'new' ? 'border-accent text-accent' : 'border-border text-muted',
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </span>
              {st.kind === 'retry' ? (
                <p className="font-medium">Back to this question</p>
              ) : st.kind === 'revisit' ? (
                <p className="font-medium">Back to this part, to read it again</p>
              ) : st.kind === 'waiting' ? (
                <p className="font-medium">Then the question you were on</p>
              ) : (
                <>
                  <p className="font-medium">
                    {st.topic}
                    {st.kind === 'new' && (
                      <span className="ml-2 rounded-md bg-accent px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide text-accent-fg">
                        new topic
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted">
                    {st.kind === 'new' ? `Added to ${st.track}` : st.track} · lesson + {st.practice} question
                    {st.practice === 1 ? '' : 's'}
                  </p>
                </>
              )}
            </li>
          )
        })}
      </ol>
      {plan.saved_for_later ? (
        <div className="space-y-3">
          <p className="text-sm">Saved: it starts your next session, so this diagnostic can carry on.</p>
          <Button variant="primary" onClick={onStart}>
            Continue the diagnostic <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      ) : (
        <Button variant="primary" onClick={onStart} autoFocus>
          Start catch-up <ArrowRight className="h-4 w-4" />
          <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
        </Button>
      )}
    </div>
  )
}

/** A thin strip on every catch-up step, and a welcome back on the retry (or the lesson part, read again). */
export function CatchupBanner({ info, retry, revisit = false }: { info: CatchupInfo; retry: boolean; revisit?: boolean }) {
  if (revisit)
    return (
      <div className="flex items-start gap-3 rounded-lg border border-good/30 bg-good-soft p-3 text-sm">
        <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-good" />
        <span>
          <strong>Back to the part that was new to you.</strong> You've now covered {info.covered.join(', ')}. Read it
          again: it should follow on from what you just learned.
        </span>
      </div>
    )
  if (retry)
    return (
      <div className="flex items-start gap-3 rounded-lg border border-good/30 bg-good-soft p-3 text-sm">
        <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-good" />
        <span>
          <strong>Back to the question you couldn't start.</strong> You've now covered {info.covered.join(', ')}. Have
          another go: answering from memory now is what makes it stick.
        </span>
      </div>
    )
  return (
    <div className="space-y-1.5 rounded-lg border border-accent/20 bg-accent-soft/40 px-3 py-2 text-xs">
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-accent">
          <Puzzle className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">
            Catch-up {info.index}/{info.total} · {soYouCan(info).replace('So', 'so')}
          </span>
        </span>
      </div>
      <ProgressBar value={(info.index - 1) / Math.max(1, info.total)} label="Catch-up progress" />
    </div>
  )
}

/** "Some of this was new to me" under a lesson part: the button, then the same panel and plan
 * as a question's. `open` is the caller's, so it can hold its own keys while the panel is up. */
export function LessonNewToMe({
  sessionId,
  lessonId,
  part,
  open,
  setOpen,
  onStart,
  shortcut = false,
}: {
  sessionId: number
  lessonId: number
  part: number | null
  open: boolean
  setOpen: (open: boolean) => void
  onStart: () => void
  /** N opens it (the lesson step; not a lesson reopened above a question, where N is the question's). */
  shortcut?: boolean
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [plan, setPlan] = useState<CatchupPlan | null>(null)
  const paused = useContext(StepPaused)
  usePageKeys((e) => {
    if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey || (e.key !== 'n' && e.key !== 'N')) return
    e.preventDefault()
    setOpen(true)
  }, !!shortcut && !open && !paused)

  if (plan) return <CatchupPlanCard plan={plan} onStart={onStart} />
  if (open)
    return (
      <NewToMePanel
        sessionId={sessionId}
        source={{ kind: 'lesson', lessonId, part }}
        diagnostic={false}
        selected={selected}
        setSelected={setSelected}
        onPlanned={setPlan}
        onCancel={() => setOpen(false)}
      />
    )
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted hover:border-accent hover:text-accent"
    >
      <Puzzle className="h-3.5 w-3.5" /> Some of this was new to me
      {shortcut && <kbd>N</kbd>}
    </button>
  )
}
