// "Help me get this" on a lesson part (engine/lesson_help.py): when a part hasn't clicked, pick the
// kind of help you want (a picture, another example, more depth...) and get one card of it beside
// the part, without a full catch-up. Select some of the part first to ask about just that bit. Cards
// are matched by the part's skill, so a rewritten lesson keeps them; they last 30 days unless kept.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookmarkCheck, BookmarkPlus, HelpCircle, ListChecks, Loader2, Maximize2, Minimize2, PenLine, RotateCcw, Send, Trash2, X } from 'lucide-react'
import { lazy, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, CORRECT_SCORE, errorText, PARTLY_SCORE, type AnswerResult, type HelpCard, type HelpKind, type Step } from '../../api'

import { acting, typing, usePageKeys } from '../../focus'
import { HELP_KINDS, helpLabel } from '../../labels'
import { CLOUD } from '../../mode'
import { plural } from '../../text'
import { timed } from '../../waits'

import { Markdown } from '../Markdown'
import { OnDemand } from '../OnDemand'
import { ARMED, ArmedNote, Button, useTwoStep } from '../ui'
import { MARKING, Waiting } from '../Waiting'
import { WhyLink } from '../WhyLink'
import { TraceStepper } from './HelpVisuals'
import { CONTEXT_LABEL } from './labels'
import { hasAnswer, initialDraft, ItemInput, toResponse, type Draft } from './ItemInputs'


import { ModelAnswer, onlyLines } from './ModelAnswer'
import { StepPaused } from './paused'

const HelpChart = lazy(() => import('./HelpChart'))

const keyOf = (topicId: string, level: number) => ['lesson-help', topicId, level]
const MAX_ROUNDS = 2 // "Still not clear" rewrites of one card (lesson_help.MAX_ROUNDS)
const MAX_FOCUS = 600
// The sheet across the whole window rather than its right half, remembered in this browser.
const FULL_KEY = 'tutor.helpFull'

function fullSaved(): boolean {
  try {
    return localStorage.getItem(FULL_KEY) === '1'
  } catch {
    return false
  }
}

function saveFull(on: boolean) {
  try {
    localStorage.setItem(FULL_KEY, on ? '1' : '0')
  } catch {
    // applies for this visit only
  }
}

export function useLessonHelp(topicId: string, level: number) {
  return useQuery({
    queryKey: keyOf(topicId, level),
    queryFn: () => api.get<HelpCard[]>(`/topics/${encodeURIComponent(topicId)}/help?level=${level}`),
    staleTime: Infinity,
    enabled: !CLOUD,
  })
}

/** The words you've selected inside `root`, if any. */
function selectedIn(root: HTMLElement | null): string {
  const sel = window.getSelection()
  if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) return ''
  if (!root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return ''
  return sel.toString().trim().replace(/\s+/g, ' ').slice(0, MAX_FOCUS)
}

/** A lesson part (`children`) with its help: the button under it, and once open the help sheet,
 * fixed to the right of the window (half of a wide one, all of a narrow one; the page makes room). */
export function PartHelp({
  lessonId,
  topicId,
  level,
  part,
  skill,
  open: openProp,
  shortcut = false,
  onOpenChange,
  onAsk,
  onCatchUp,
  sessionId,
  start,
  children,
}: {


  lessonId: number
  topicId: string
  level: number
  /** The part's index; null: a lesson written before lessons came in parts. */
  part: number | null
  skill: string
  /** Whether its help is open, when the parent keeps one part's open at a time (else its own). */
  open?: boolean
  /** H opens and closes it, and the number keys pick a kind (the lesson step, not a lesson reopened above a question). */
  shortcut?: boolean
  onOpenChange?: (open: boolean) => void
  /** Ask the tutor, with the card in the message. */
  onAsk?: (message: string) => void
  /** After the last rewrite: the catch-up on the ideas underneath ("New to me"). */
  onCatchUp?: () => void
  /** The session it's in, recorded with a check question's answer. */
  sessionId?: number
  /** Open with this kind of help written straight away (the nudge after a missed question). */
  start?: HelpKind
  children: ReactNode


}) {
  const qc = useQueryClient()
  const cards = (useLessonHelp(topicId, level).data ?? []).filter((c) => c.part === skill)
  const [ownOpen, setOwnOpen] = useState(false)
  const open = openProp ?? ownOpen
  const [full, setFull] = useState(fullSaved)
  const [focus, setFocus] = useState('')
  const [shown, setShown] = useState<number | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const paused = useContext(StepPaused)

  const write = useMutation({
    meta: { inline: true },
    mutationFn: (body: { kind: HelpKind; unclear?: string; previous?: HelpCard }) =>
      timed(`help:${body.kind}`, () => api.post<HelpCard>(`/lessons/${lessonId}/help`, {
        part,
        kind: body.kind,
        focus: body.previous ? body.previous.focus : focus.trim(),
        unclear: body.unclear ?? '',
        previous_id: body.previous?.id ?? null,
      })),
    onSuccess: (card) => {
      qc.setQueryData<HelpCard[]>(keyOf(topicId, level), (now) => [...(now ?? []), card])
      setShown(card.id)
    },
  })

  const show = (o: boolean) => {
    if (o) {
      const picked = selectedIn(root.current)
      if (picked) setFocus(picked)
    }
    setOwnOpen(o)
    onOpenChange?.(o)
  }
  // The nudge after a missed question: open on this part with that kind of help, once.
  const started = useRef<HelpKind | null>(null)
  useEffect(() => {
    if (!start || started.current === start || CLOUD) return
    started.current = start
    show(true)
    write.mutate({ kind: start })
    root.current?.scrollIntoView?.({ block: 'start' })
  })
  // Whoever is told the panel is open is told it's gone when the part goes.

  useEffect(() => () => onOpenChange?.(false), [onOpenChange])

  usePageKeys((e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (open && e.key === 'Escape') {
      e.preventDefault()
      show(false)
      return
    }
    if (typing(e.target)) return
    if (e.key === 'h' || e.key === 'H') {
      e.preventDefault()
      show(!open)
    } else if (open && !write.isPending && /^[1-9]$/.test(e.key) && HELP_KINDS[Number(e.key) - 1]) {
      e.preventDefault()
      write.mutate({ kind: HELP_KINDS[Number(e.key) - 1].kind })
    }
  }, shortcut && !paused)

  if (CLOUD) return <>{children}</>
  const current = cards.find((c) => c.id === shown) ?? cards[cards.length - 1]
  return (
    <div>
      {/* The margin keeps the part's heading, just above it, in view when the nudge scrolls here. */}
      <div ref={root} className="min-w-0 scroll-mt-16 space-y-6">
        {children}
        {part !== null && cards.some((c) => c.rewrite_offer) && (
          <RewriteOffer lessonId={lessonId} topicId={topicId} level={level} part={part}
            asked={Math.max(...cards.map((c) => c.part_requests))} />
        )}
        {!open && (

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onMouseDown={(e) => e.preventDefault()} onClick={() => show(true)}>
              <HelpCircle className="h-4 w-4" /> Help me get this{cards.length ? ` (${cards.length})` : ''}
              {shortcut && <kbd>H</kbd>}
            </Button>
            <span className="text-xs text-muted">Select a bit of the part first to ask about just that.</span>
          </div>
        )}
      </div>
      {open && (
        <aside
          aria-label="Help with this part"
          className={clsx(
            'help-sheet fixed inset-y-0 right-0 z-30 w-full overflow-y-auto border-l border-accent/30 bg-surface shadow-2xl',
            !full && 'lg:w-1/2',
          )}
        >
          <div className={clsx('mx-auto space-y-4 p-6', full ? 'max-w-6xl' : 'max-w-4xl')}>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">Help with this part</h2>
            <button
              type="button"
              aria-label="Help on the whole window"
              aria-pressed={full}
              onClick={() => {
                setFull(!full)
                saveFull(!full)
              }}
              className="ml-auto hidden rounded p-1 text-muted hover:text-accent lg:block"
            >
              {full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
            <button
              type="button"
              aria-label="Close help"
              onClick={() => show(false)}
              className="rounded p-1 text-muted hover:text-accent max-lg:ml-auto"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <label className="block">
            <span className="text-label text-muted">Focus on (optional): the bit you're stuck on</span>
            <textarea
              value={focus}
              onChange={(e) => setFocus(e.target.value.slice(0, MAX_FOCUS))}
              rows={2}
              placeholder="The whole part"
              className="mt-1 w-full rounded-md border border-border bg-surface p-2 text-sm outline-none focus:border-accent"
            />
          </label>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-4">
            {HELP_KINDS.map((k, i) => (
              <button
                key={k.kind}
                type="button"
                disabled={write.isPending}
                onClick={() => write.mutate({ kind: k.kind })}
                className="rounded-lg border border-border p-2 text-left text-sm hover:border-accent disabled:opacity-50"
              >
                <span className="flex items-center gap-1.5 font-medium">
                  {shortcut && <kbd>{i + 1}</kbd>}
                  {k.label}
                </span>
                {cards.length === 0 && <span className="mt-0.5 block text-xs text-muted">{k.blurb}</span>}

              </button>
            ))}
          </div>
          {write.isPending && (
            <div className="flex items-center gap-2 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              <Waiting
                className=""
                kind={`help:${write.variables.kind}`}
                say={{
                  now: HELP_KINDS.find((k) => k.kind === write.variables.kind)?.doing ?? 'Writing it',
                  slow: 'Still writing: a worked example or diagram takes a little while.',
                  long: 'Still writing. It can take a minute or two when Claude is busy; the lesson stays here.',
                }}
              />
            </div>
          )}
          {write.error != null && <p className="text-xs text-bad">{errorText(write.error)}</p>}
          {cards.length > 0 && (
            <div role="tablist" aria-label="Your help on this part" className="flex flex-wrap gap-1.5">
              {cards.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={c.id === current?.id}
                  onClick={() => setShown(c.id)}
                  className={clsx(
                    'rounded-md border px-2 py-1 text-xs',
                    c.id === current?.id ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:text-accent',
                  )}
                >
                  {helpLabel(c.kind)}
                  {c.round ? ` · take ${c.round + 1}` : ''}
                </button>
              ))}
            </div>
          )}
          {current && (
            <CardView
              key={current.id}
              card={current}
              writing={write.isPending}
              onAgain={(unclear) => write.mutate({ kind: current.kind, unclear, previous: current })}
              onWrite={(kind) => write.mutate({ kind })}
              onAsk={onAsk && ((q) => onAsk(askMessage(current, skill, q)))}
              onCatchUp={onCatchUp}
              sessionId={sessionId}
            />

          )}
          </div>
        </aside>
      )}
    </div>
  )
}

/** What the tutor is sent: the card it's about, then your question. */
export function askMessage(card: HelpCard, skill: string, question: string) {
  return (
    `About the help card "${card.title}" (${helpLabel(card.kind)}) on "${skill}":\n\n${card.body_md}` +
    (card.trace ? `\n\nIts trace (${card.trace.columns.join(', ')}):\n${card.trace.steps.map((s) => `- ${s.label}: ${card.trace!.columns.map((c) => `${c}=${s.state[c] ?? ''}`).join('; ')}`).join('\n')}` : '') +
    (card.chart ? `\n\nIts chart: ${card.chart.y_label} against ${card.chart.x_label}. ${card.chart.notice}` : '') +

    (card.focus ? `\n\n(It was about: ${card.focus})` : '') +
    `\n\n${question.trim()}`
  )
}

function CardBody({ card }: { card: HelpCard }) {
  return (
    <>
      <h3 className="font-semibold">{card.title}</h3>
      {card.focus && <p className="border-l-2 border-accent/40 pl-2 text-xs text-muted">On: {card.focus}</p>}
      <Markdown>{card.body_md}</Markdown>
      {card.trace && card.trace.steps.length > 0 && <TraceStepper trace={card.trace} />}
      {card.chart && card.chart.series.length > 0 && (
        <OnDemand waiting={<div className="h-64" />}>
          <HelpChart chart={card.chart} />
        </OnDemand>
      )}
    </>
  )
}

/** A session's re-teach card: an idea missed twice running, explained again with a quick check on it.
 * The check counts for nothing: the idea is re-tested from tomorrow. */
export function ReteachStep({ data, sessionId, onContinue }: {
  data: Extract<Step, { type: 'reteach_card' }>
  sessionId: number
  onContinue: () => void
}) {
  const { card } = data
  const paused = useContext(StepPaused)
  usePageKeys((e) => {
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.shiftKey || acting(e.target)) return
    e.preventDefault()
    onContinue()
  }, !paused)
  return (
    <section aria-labelledby="reteach-title" className="space-y-4">
      <div>
        <h2 id="reteach-title" className="flex items-center gap-2 text-lg font-semibold">
          {CONTEXT_LABEL.reteach_card} <WhyLink id="retests" />
        </h2>
        <p className="text-sm text-muted">
          {data.step.stopped
            ? "This hasn't clicked yet, so here it is another way. About 2 minutes; then some easier questions, and it's left until tomorrow."
            : "This idea has gone wrong twice running, so here it is another way. About 2 minutes; it's asked again from tomorrow."}
        </p>
      </div>
      <article className="space-y-3">
        <CardBody card={card} />
        {card.fits && card.check && <CheckQuestion card={card} item={card.check} sessionId={sessionId} />}
      </article>
      <Button variant="primary" onClick={onContinue}>
        Continue <kbd>↵</kbd>
      </Button>
    </section>
  )
}

function CardView({
  card,
  writing,
  onAgain,
  onWrite,
  onAsk,
  onCatchUp,
  sessionId,
}: {
  card: HelpCard
  sessionId?: number
  writing: boolean

  onAgain: (unclear: string) => void
  onWrite: (kind: HelpKind) => void
  onAsk?: (question: string) => void
  onCatchUp?: () => void
}) {
  const qc = useQueryClient()
  const removal = useTwoStep() // nothing brings a removed one back
  const [again, setAgain] = useState(false)
  const [unclear, setUnclear] = useState('')
  const [question, setQuestion] = useState('')
  const save = useMutation({
    meta: { inline: true },
    mutationFn: (body: { kept?: boolean; archived?: boolean }) => api.patch<HelpCard>(`/lesson-help/${card.id}`, body),
    onSuccess: (saved, body) =>
      qc.setQueryData<HelpCard[]>(keyOf(card.topic_id, card.level), (now) =>
        body.archived ? (now ?? []).filter((c) => c.id !== card.id) : (now ?? []).map((c) => (c.id === card.id ? { ...c, ...saved } : c)),
      ),
  })
  const better = HELP_KINDS.find((k) => k.kind === card.better_kind)
  const lastRound = card.round >= MAX_ROUNDS

  return (
    <article className="space-y-3 border-t border-border pt-3">
      <CardBody card={card} />

      {!card.fits && better && (
        <Button size="sm" disabled={writing} onClick={() => onWrite(better.kind)}>
          Try {better.label.toLowerCase()} instead
        </Button>
      )}
      {card.fits && card.check && <CheckQuestion card={card} item={card.check} sessionId={sessionId} />}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        {card.kept ? (
          <button type="button" className="inline-flex items-center gap-1 text-good" onClick={() => save.mutate({ kept: false })}>
            <BookmarkCheck className="h-3.5 w-3.5" /> Kept under this part
          </button>
        ) : (
          <button type="button" className="inline-flex items-center gap-1 hover:text-accent" onClick={() => save.mutate({ kept: true })}>
            <BookmarkPlus className="h-3.5 w-3.5" /> Keep (otherwise it goes after 30 days)
          </button>
        )}
        {card.fits &&
          (lastRound ? (
            onCatchUp && (
              <button type="button" className="inline-flex items-center gap-1 hover:text-accent" onClick={onCatchUp}>
                <RotateCcw className="h-3.5 w-3.5" /> Try a catch-up instead
              </button>
            )
          ) : (
            <button type="button" className="inline-flex items-center gap-1 hover:text-accent" onClick={() => setAgain(!again)}>
              <RotateCcw className="h-3.5 w-3.5" /> Still not clear
            </button>
          ))}
        <button type="button" className={clsx('inline-flex items-center gap-1 rounded-sm hover:text-accent', removal.armed && ARMED)}
          onClick={() => removal.press('remove', () => save.mutate({ archived: true }))}>
          <Trash2 className="h-3.5 w-3.5" /> {removal.armed ? 'Press again to remove it' : 'Remove'}
        </button>
        <ArmedNote armed={removal.armed} />
      </div>
      {save.error != null && <p className="text-xs text-bad">{errorText(save.error)}</p>}
      {again && !lastRound && (
        <div className="space-y-2 rounded-lg bg-surface-2 p-3">
          <label className="block">
            <span className="text-label text-muted">What's still unclear? (optional)</span>
            <textarea
              value={unclear}
              onChange={(e) => setUnclear(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-md border border-border bg-surface p-2 text-sm outline-none focus:border-accent"
            />
          </label>
          <Button size="sm" variant="primary" loading={writing} onClick={() => onAgain(unclear.trim())}>
            Explain it another way
          </Button>
        </div>
      )}
      {onAsk && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!question.trim()) return
            onAsk(question)
            setQuestion('')
          }}
        >
          <label className="min-w-0 flex-1">
            <span className="text-label text-muted">Ask the tutor about this</span>
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm outline-none focus:border-accent"
            />
          </label>
          <Button size="sm" type="submit" disabled={!question.trim()}>
            <Send className="h-3.5 w-3.5" /> Ask
          </Button>
        </form>
      )}
    </article>
  )
}

/** After several requests for help on a part: write the part again with that help built in. Never
 * automatic. The lesson then shows the new part (its questions stay the same). */
function RewriteOffer({ lessonId, topicId, level, part, asked }: { lessonId: number; topicId: string; level: number; part: number; asked: number }) {
  const qc = useQueryClient()
  const rewrite = useMutation({
    meta: { inline: true },
    mutationFn: () => timed('rewrite', () => api.post(`/lessons/${lessonId}/parts/${part}/rewrite`)),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['session'] })
      qc.invalidateQueries({ queryKey: ['lesson', topicId, level] })
      qc.invalidateQueries({ queryKey: keyOf(topicId, level) })
    },
  })
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-surface-2 px-3 py-2 text-sm">
      <span className="text-muted">You've asked for help on this part {plural(asked, 'time')}.</span>
      <Button size="sm" loading={rewrite.isPending} onClick={() => rewrite.mutate()}>
        <PenLine className="h-3.5 w-3.5" /> Rewrite this part with that built in
      </Button>
      {rewrite.isPending && <Waiting kind="rewrite" say={{ now: 'Rewriting this part' }} className="text-xs text-muted" />}
      {rewrite.error != null && <span className="text-xs text-bad">{errorText(rewrite.error)}</span>}
    </div>
  )
}

const CHECKED_TITLE: Record<string, string> = {

  correct: 'Correct',
  partially_correct: 'Partly right',
  incorrect: 'Not quite',
  dont_know: "That's fine: here's the answer",
}

/** The quick question written with a card, straight after it: answer it (marked as usual, though it
 * doesn't count towards mastery), say you don't know, or skip it and come back to it. */
function CheckQuestion({ card, item, sessionId }: { card: HelpCard; item: NonNullable<HelpCard['check']>; sessionId?: number }) {
  const qc = useQueryClient()
  const [skipped, setSkipped] = useState(false)
  const [draft, setDraft] = useState<Draft>(() => initialDraft(item))
  const answer = useMutation({
    meta: { inline: true },
    mutationFn: (dontKnow: boolean) =>
      timed(`mark:${item.kind}`, () => api.post<AnswerResult>(`/lesson-help/${card.id}/check`, {
        response: dontKnow ? {} : toResponse(item, draft),
        dont_know: dontKnow,
        session_id: sessionId ?? null,
      })),
    onSuccess: (result) =>
      qc.setQueryData<HelpCard[]>(keyOf(card.topic_id, card.level), (now) =>
        (now ?? []).map((c) => (c.id === card.id ? { ...c, checked: result } : c)),
      ),
  })
  const result = answer.data ?? card.checked

  if (skipped && !result)
    return (
      <button type="button" className="inline-flex items-center gap-1 text-xs text-muted hover:text-accent" onClick={() => setSkipped(false)}>
        <ListChecks className="h-3.5 w-3.5" /> Check yourself
      </button>
    )
  return (
    <div role="group" aria-label="Quick check" className="space-y-2 rounded-lg border border-border p-3">
      <p className="text-label font-medium text-muted">Quick check</p>
      <Markdown className="prose-sm!">{item.prompt}</Markdown>
      <ItemInput
        item={item}
        draft={draft}
        setDraft={setDraft}
        disabled={!!result || answer.isPending}
        correctChoice={result?.feedback.correct_choice}
        correctReason={result?.feedback.correct_reason}
        correctCases={result?.feedback.correct_cases}
        caseWhy={result?.feedback.case_why}
      />
      {result ? (
        <CheckResult result={result} item={item} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" loading={answer.isPending && answer.variables === false}
            disabled={!hasAnswer(item, draft) || answer.isPending} onClick={() => answer.mutate(false)}>
            Check
          </Button>
          <Button size="sm" variant="ghost" disabled={answer.isPending} onClick={() => answer.mutate(true)}>
            {"Don't know"}
          </Button>
          <button type="button" className="ml-auto text-xs text-muted hover:text-accent" onClick={() => setSkipped(true)}>
            Skip
          </button>
        </div>
      )}
      {answer.isPending && answer.variables === false && <Waiting kind={`mark:${item.kind}`} say={MARKING} className="text-xs text-muted" />}
      {answer.error != null && <p className="text-xs text-bad">{errorText(answer.error)}</p>}
    </div>
  )
}

function CheckResult({ result, item }: { result: AnswerResult; item: NonNullable<HelpCard['check']> }) {
  const f = result.feedback
  const score = result.score ?? 0
  const verdict = f.verdict ?? (score >= CORRECT_SCORE ? 'correct' : score >= PARTLY_SCORE ? 'partially_correct' : 'incorrect')
  return (
    <div aria-live="polite" className="space-y-2 text-sm">
      <p
        className={clsx(
          'rounded-md px-2 py-1 font-medium',
          verdict === 'correct' && 'bg-good-soft text-good',
          verdict === 'partially_correct' && 'bg-warn-soft text-warn',
          verdict === 'incorrect' && 'bg-bad-soft text-bad',
          verdict === 'dont_know' && 'bg-surface-2',
        )}
      >
        {CHECKED_TITLE[verdict] ?? 'Marked'}
      </p>
      {f.feedback && <Markdown className="prose-sm!">{f.feedback}</Markdown>}
      {!!f.missing?.length && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted">
          {f.missing.map((m) => (
            <li key={m}>Missing: {m}</li>
          ))}
        </ul>
      )}
      {f.expected_output && verdict !== 'correct' && (
        <pre className="overflow-x-auto rounded-md bg-surface-2 p-2 font-mono text-xs">{f.expected_output}</pre>
      )}
      {!!f.correct_lines?.length && verdict !== 'correct' && (
        <pre className="overflow-x-auto rounded-md bg-surface-2 p-2 font-mono text-xs">{f.correct_lines.join('\n')}</pre>
      )}
      {f.reference_answer && verdict !== 'correct' && !onlyLines(f.reference_answer, f.correct_lines) && (
        <ModelAnswer text={f.reference_answer} kind={item.kind} language={item.language} className="prose-sm!" />
      )}
      {f.explanation && <Markdown className="prose-sm! text-muted">{f.explanation}</Markdown>}
    </div>
  )
}
