// A question in an interview drill (engine/interview.py): where it comes from, a soft timer
// against the company's time, the interviewer for clarifying questions (free: not a hint), your
// answer, the interviewer's follow-ups, then one mark for the whole exchange and the model answer.
import clsx from 'clsx'
import { CheckCircle2, CircleDot, Clock, ExternalLink, MessageCircleQuestion, Play, RotateCcw, XCircle } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import {
  api,
  CORRECT_SCORE,
  ROUND_NAMES,
  type AnswerResult,
  type InterviewInfo,
  type InterviewPointMark,
  type Step,
} from '../../api'
import { MermaidDiagram } from '../MermaidDiagram'
import { Markdown } from '../Markdown'
import { signalAnswer } from '../SessionLight'
import { TutorPanel, useTutor, type TutorThread } from '../Tutor'
import { AS_TYPED, Badge, Button } from '../ui'
import { isBlank, itemDraftKey, useDraft } from '../../drafts'
import { ItemInput, RunOutput, TestList, type Draft } from './ItemInputs'
import { useActiveTime } from './useActiveTime'

const CodeEditor = lazy(() => import('../CodeEditor'))

type ItemStepData = Extract<Step, { type: 'item' }>

const CONFIDENCE = [
  { value: 1, label: 'Guessing' },
  { value: 2, label: 'Unsure' },
  { value: 3, label: 'Fairly sure' },
  { value: 4, label: 'Certain' },
]
const CODE = ['code', 'modify', 'fix', 'linkout']
const QUICK = ['mcq', 'two_tier']
const TIER = { 1: 'core', 2: 'solid', 3: "the role's bar" } as Record<number, string>

/** Where a question comes from, in a few words. */
export function provenanceLabel(info: InterviewInfo): string {
  const when = info.source?.reported_on ? `, ${info.source.reported_on}` : ''
  switch (info.provenance) {
    case 'reported':
      return `Reported at ${info.company}${when}`
    case 'cv':
      return info.experience ? `About your work at ${info.experience}` : 'From your CV'
    case 'debrief':
      return 'From your debrief'
    case 'codebase':
      return `About ${info.codebase ?? 'this codebase'}`
    case 'general':
      return 'A common interview question'
    default:
      return `In ${info.company}'s style`
  }
}

type Answer = Draft & { approach?: string; complexity?: string; edge_cases?: string; diagram?: string }

function answerReady(kind: string, a: Answer): boolean {
  if (kind === 'mcq') return a.choice !== undefined
  if (kind === 'two_tier') return a.choice !== undefined && a.reason !== undefined
  if (CODE.includes(kind)) return !!a.code?.trim()
  return !!a.text?.trim()
}

function toResponse(kind: string, a: Answer): Record<string, unknown> {
  if (kind === 'mcq') return { choice: a.choice }
  if (kind === 'two_tier') return { choice: a.choice, reason: a.reason }
  const extra = { approach: a.approach ?? '', complexity: a.complexity ?? '', edge_cases: a.edge_cases ?? '' }
  if (CODE.includes(kind)) return { code: a.code ?? '', ...extra }
  return { text: a.text ?? '', ...(a.diagram?.trim() ? { diagram: a.diagram } : {}) }
}

export function InterviewStep({
  data,
  sessionId,
  tutor,
  onAnswered,
  onContinue,
  onDraftChange,
}: {
  data: ItemStepData
  sessionId: number
  tutor: TutorThread
  onAnswered: (result: AnswerResult) => void
  onContinue: () => void
  onDraftChange: (text: string, hintLevel: number) => void
}) {
  const { item } = data
  const info = data.interview!
  const kind = item.kind
  const start = (): Answer => (CODE.includes(kind) ? { code: item.starter_code ?? '' } : {})
  // Each turn of the exchange is kept if you click away before sending it (drafts.ts): the answer,
  // until it's sent (a follow-up already asked means it was), then each follow-up's reply.
  const [answer, setAnswer, clearAnswer] = useDraft<Answer>(
    data.step.answered || info.follow_ups.length > 0 ? null : itemDraftKey(sessionId, data),
    start,
  )
  const [followUps, setFollowUps] = useState(info.follow_ups)
  const [result, setResult] = useState<AnswerResult | null>(null)
  const turn = followUps.length > 0 && !result && !data.step.answered ? followUps[followUps.length - 1].n : undefined
  const [followText, setFollowText, clearFollowText] = useDraft<string>(
    turn === undefined ? null : itemDraftKey(sessionId, data, turn),
    () => '',
  )
  const [confidence, setConfidence] = useState<number | null>(null)
  useEffect(() => {
    if (!isBlank(answer, start())) onDraftChange(answer.code ?? answer.text ?? '', 0)
  }, [])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hints, setHints] = useState(0)
  const [askOpen, setAskOpen] = useState(false)
  const interviewer = useTutor(`interviewer:${item.id}`)
  const activeMs = useActiveTime()
  const elapsed = useElapsed(!result)
  const inFollowUp = followUps.length > 0 && !result

  const set = (a: Answer) => {
    setAnswer(a)
    onDraftChange(a.code ?? a.text ?? '', hints)
  }

  const send = async (response: Record<string, unknown>, conf: number | null, dontKnow = false) => {
    if (submitting || result) return
    setSubmitting(true)
    setError(null)
    try {
      const r = await api.post<AnswerResult>(`/sessions/${sessionId}/answer`, {
        response,
        confidence: conf,
        duration_ms: Math.max(activeMs.current, 1000),
        dont_know: dontKnow,
        hints_used: hints,
      })
      activeMs.current = 0
      clearAnswer()
      clearFollowText()
      if (r.followup) {
        setFollowUps((f) => [...f, { n: r.followup!.n, text: r.followup!.question }])
      } else {
        setResult(r)
        onAnswered(r)
        signalAnswer(r.score, dontKnow ? null : conf)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSubmitting(false)
    }
  }

  const submitMain = (conf: number) => {
    if (!answerReady(kind, answer)) return
    setConfidence(conf)
    send(toResponse(kind, answer), conf)
  }

  const hint = () => {
    if (hints >= 4 || result) return
    const next = hints + 1
    setHints(next)
    tutor.send(next === 4 ? 'Give me the biggest hint you can without the full solution.' : 'Give me a hint.', {
      draft: answer.code ?? answer.text ?? '',
      hintLevel: next,
    })
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge tone="accent">{info.round_name}</Badge>
        {info.stage_name && (
          <Badge>
            Stage {(info.stage ?? 0) + 1} of 5 · {info.stage_name}
          </Badge>
        )}
        <span className="text-muted">
          {info.source?.url ? (
            <a href={info.source.url} target="_blank" rel="noreferrer" className="hover:text-text">
              {provenanceLabel(info)}
            </a>
          ) : (
            provenanceLabel(info)
          )}
        </span>
        {info.resolve && <Badge tone="warn">Re-solve from scratch</Badge>}
        <SoftTimer elapsedMs={elapsed} minutes={info.minutes} />
      </div>

      {info.primer && (
        <details open className="border border-border bg-surface p-4 text-sm">
          <summary className="cursor-pointer font-medium">How {ROUND_NAMES[info.round].toLowerCase()} answers are marked</summary>
          <div className="mt-2">
            <Markdown>{info.primer}</Markdown>
          </div>
        </details>
      )}

      <Markdown>{item.prompt}</Markdown>
      {info.linkout && (
        <a href={info.linkout.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 border border-border px-3 py-2 text-sm hover:border-border-strong">
          <ExternalLink className="h-4 w-4" /> Open {info.linkout.title} on LeetCode
        </a>
      )}

      {!result && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setAskOpen((o) => !o)} aria-expanded={askOpen}>
            <MessageCircleQuestion className="h-4 w-4" /> Ask the interviewer
          </Button>
          <Button size="sm" variant="ghost" onClick={hint} disabled={hints >= 4} title="The tutor's hint: counts like a hint">
            Hint{hints > 0 && ` (${hints})`}
          </Button>
        </div>
      )}
      {askOpen && (
        <div className="h-72 border border-border">
          <TutorPanel
            tutor={interviewer}
            placeholder="Ask a clarifying question…"
            note="Clarifying questions are free: the interviewer answers about the problem, never with hints."
            onClose={() => setAskOpen(false)}
          />
        </div>
      )}

      {data.step.answered && !result ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4 text-sm text-muted">
          You've answered this one: its marks are in your history.
          <Button variant="primary" onClick={onContinue} autoFocus>
            Next question
          </Button>
        </div>
      ) : (
        <AnswerInput data={data} info={info} answer={answer} setAnswer={set} disabled={inFollowUp || !!result} />
      )}

      {followUps.map((f, i) => (
        <div key={f.n} className="space-y-2 border-l-2 border-accent pl-4">
          <p className="text-sm font-medium">
            <span className="eyebrow mr-2 text-muted">follow-up {i + 1}</span>
            {f.text}
          </p>
          {i === followUps.length - 1 && !result && (
            <>
              <textarea
                aria-label={`Answer to follow-up ${i + 1}`}
                className="field w-full px-3 py-2 text-sm"
                rows={4}
                value={followText}
                onChange={(e) => setFollowText(e.target.value)}
                autoFocus
                {...AS_TYPED}
              />
              <Button
                variant="primary"
                disabled={!followText.trim()}
                loading={submitting}
                onClick={() => send({ text: followText }, confidence ?? 3)}
              >
                Answer the follow-up
              </Button>
            </>
          )}
        </div>
      ))}

      {!result && !inFollowUp && !data.step.answered && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-muted">Submit as</span>
          {CONFIDENCE.map((c) => (
            <Button key={c.value} size="sm" disabled={!answerReady(kind, answer)} loading={submitting && confidence === c.value} onClick={() => submitMain(c.value)}>
              {c.label}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => send({}, null, true)} disabled={submitting}>
            I don't know
          </Button>
        </div>
      )}
      {submitting && !result && <p className="text-sm text-muted">The interviewer is thinking…</p>}
      {error && <p className="text-sm text-bad">{error}</p>}
      {result && <InterviewMarks result={result} info={info} kind={kind} onContinue={onContinue} />}
    </div>
  )
}

function useElapsed(running: boolean): number {
  const [start] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const t = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(t)
  }, [running])
  return now - start
}

/** Elapsed time against the company's usual time for this question: it never cuts you off. */
export function SoftTimer({ elapsedMs, minutes }: { elapsedMs: number; minutes: number }) {
  const m = Math.floor(elapsedMs / 60_000)
  const over = m >= minutes
  return (
    <span className={clsx('ml-auto inline-flex items-center gap-1 font-mono', over ? 'text-warn' : 'text-faint')} title="The usual time for this in the interview: you're never cut off">
      <Clock className="h-3.5 w-3.5" /> {m} / {minutes} min
    </span>
  )
}

function AnswerInput({
  data,
  info,
  answer,
  setAnswer,
  disabled,
}: {
  data: ItemStepData
  info: InterviewInfo
  answer: Answer
  setAnswer: (a: Answer) => void
  disabled: boolean
}) {
  const { item } = data
  if (QUICK.includes(item.kind))
    return <ItemInput item={item} draft={answer} setDraft={(d) => setAnswer({ ...answer, ...d })} disabled={disabled} topic={data.topic} />
  if (CODE.includes(item.kind)) return <CodeAnswer data={data} info={info} answer={answer} setAnswer={setAnswer} disabled={disabled} />
  return (
    <div className="space-y-3">
      <textarea
        aria-label="Your answer"
        className="field w-full px-3 py-2 text-sm"
        rows={info.round === 'design' ? 10 : 6}
        value={answer.text ?? ''}
        onChange={(e) => setAnswer({ ...answer, text: e.target.value })}
        disabled={disabled}
        placeholder="Answer as you would aloud: the core idea first, then how and why."
        {...AS_TYPED}
      />
      {info.round === 'design' && (
        <div className="grid gap-3 lg:grid-cols-2">
          <textarea
            aria-label="Diagram (Mermaid)"
            className="field w-full px-3 py-2 font-mono text-xs"
            rows={8}
            value={answer.diagram ?? ''}
            onChange={(e) => setAnswer({ ...answer, diagram: e.target.value })}
            disabled={disabled}
            placeholder={'Optional diagram, in Mermaid:\nflowchart LR\n  client --> api --> db'}
            {...AS_TYPED}
          />
          <DiagramPreview code={answer.diagram ?? ''} />
        </div>
      )}
    </div>
  )
}

/** The Mermaid diagram as you type, drawn once you pause. */
function DiagramPreview({ code }: { code: string }) {
  const [shown, setShown] = useState(code)
  useEffect(() => {
    const t = window.setTimeout(() => setShown(code), 600)
    return () => window.clearTimeout(t)
  }, [code])
  if (!shown.trim()) return <div className="flex items-center justify-center border border-dashed border-border text-xs text-faint">The diagram shows here</div>
  return (
    <div className="overflow-auto border border-border p-2" data-testid="diagram-preview">
      <MermaidDiagram code={shown} />
    </div>
  )
}

type RunResult = Parameters<typeof RunOutput>[0]['result']

function CodeAnswer({
  data,
  info,
  answer,
  setAnswer,
  disabled,
}: {
  data: ItemStepData
  info: InterviewInfo
  answer: Answer
  setAnswer: (a: Answer) => void
  disabled: boolean
}) {
  const { item } = data
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<RunResult | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const canRun = info.can_run_code && item.kind !== 'linkout'
  const run = async () => {
    setRunning(true)
    setRunError(null)
    try {
      setResult(await api.post<RunResult>('/code/run', { code: answer.code ?? '', item_id: item.id }))
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e))
    } finally {
      setRunning(false)
    }
  }
  const field = (key: 'approach' | 'complexity' | 'edge_cases', label: string, placeholder: string, rows = 2) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-muted">{label}</span>
      <textarea
        aria-label={label}
        className="field w-full px-3 py-2 text-sm"
        rows={rows}
        value={answer[key] ?? ''}
        onChange={(e) => setAnswer({ ...answer, [key]: e.target.value })}
        disabled={disabled}
        placeholder={placeholder}
        {...AS_TYPED}
      />
    </label>
  )
  return (
    <div className="space-y-3">
      {field('approach', 'Approach', 'The brute force, then the better idea, before you code', 3)}
      <Suspense fallback={<div className="h-[300px] border border-border bg-surface-2" />}>
        <CodeEditor value={answer.code ?? ''} onChange={(code) => setAnswer({ ...answer, code })} readOnly={disabled} height={300} />
      </Suspense>
      <div className="grid gap-3 sm:grid-cols-2">
        {field('complexity', 'Complexity', 'Time and space, of what you wrote')}
        {field('edge_cases', 'Edge cases and tests', 'What could break it, and a test you walked through')}
      </div>
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          {canRun ? (
            <>
              <Button size="sm" onClick={run} loading={running}>
                <Play className="h-3.5 w-3.5" /> {info.has_examples ? 'Run the examples' : 'Run'}
              </Button>
              <span>Marked on hidden tests when you submit.</span>
            </>
          ) : (
            <span>
              {item.kind === 'linkout'
                ? 'Solve it on LeetCode, then paste your code here.'
                : `${info.company}'s interviews don't run code: reason it through, then submit.`}
            </span>
          )}
        </div>
      )}
      {runError && <p className="text-sm text-bad">{runError}</p>}
      {result && !disabled && <RunOutput result={result} />}
    </div>
  )
}

/** The mark for the whole exchange: the verdict, each point (grouped under the follow-up it was
 * asked in; points above the current strictness shown but not counted), the tests, the model
 * answer (always), and what comes next. */
export function InterviewMarks({ result, info, kind, onContinue }: { result: AnswerResult; info: InterviewInfo; kind: string; onContinue: () => void }) {
  const f = result.feedback
  const score = result.score ?? 0
  const right = score >= CORRECT_SCORE
  const points = f.points ?? []
  const groups = new Map<number | null, InterviewPointMark[]>()
  for (const p of points) groups.set(p.under ?? null, [...(groups.get(p.under ?? null) ?? []), p])
  const verdict = f.verdict === 'dont_know' ? "That's fine: here's how to answer it" : right ? 'A strong answer' : score >= 0.4 ? 'Partly there' : 'Not yet'
  return (
    <div className="animate-step-in space-y-4 border-t border-border pt-4">
      <div className={clsx('flex flex-wrap items-center gap-3 border p-3', right ? 'border-good text-good' : score >= 0.4 ? 'border-warn text-warn' : 'border-bad text-bad')}>
        {right ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
        <span className="font-medium">{verdict}</span>
        <span className="ml-auto font-mono text-sm">{Math.round(score * 100)}%</span>
      </div>
      {f.feedback && <Markdown>{f.feedback}</Markdown>}
      {f.over_time && (
        <p className="text-sm text-warn">
          {f.over_time.minutes} minutes against the usual {f.over_time.budget}: in the interview, aim to be quicker.
        </p>
      )}
      {f.tests && f.tests.length > 0 && <TestList tests={f.tests} passed={f.passed ?? 0} total={f.total ?? 0} error={f.error} />}
      {[...groups.entries()].map(([under, ps]) => (
        <div key={String(under)} className="space-y-1.5">
          <p className="eyebrow text-muted">{under === null ? 'your answer' : `follow-up ${under + 1}`}</p>
          <ul className="space-y-1.5">
            {ps.map((p) => (
              <li key={p.point} className={clsx('flex gap-2 text-sm', p.counted === false && 'opacity-50')}>
                <PointIcon met={p.met} />
                <span className="min-w-0 flex-1">
                  {p.point}
                  {p.note && <span className="block text-xs text-muted">{p.note}</span>}
                </span>
                {p.tier && (
                  <span className="shrink-0 font-mono text-xs text-faint" title={p.counted === false ? 'Not counted yet: marking gets stricter as your marks improve' : undefined}>
                    {TIER[p.tier]}
                    {p.counted === false && ' · later'}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {f.reference_answer && (
        <details open className="border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">Model answer</summary>
          <div className="mt-2 text-sm">
            <Markdown>{CODE.includes(kind) && !f.reference_answer.includes('```') ? '```python\n' + f.reference_answer + '\n```' : f.reference_answer}</Markdown>
          </div>
          {(f.follow_up_answers ?? []).map((a) => (
            <div key={a.question} className="mt-3 text-sm">
              <p className="font-medium">{a.question}</p>
              <Markdown>{a.answer}</Markdown>
            </div>
          ))}
        </details>
      )}
      {f.explanation && (
        <div className="text-sm text-muted">
          <Markdown>{f.explanation}</Markdown>
        </div>
      )}
      <div className="space-y-1 text-sm text-muted">
        {result.interview?.raised && (
          <p>Marking for {ROUND_NAMES[info.round].toLowerCase()} gets stricter now: your answers have been consistently right.</p>
        )}
        {(result.learned ?? []).map((l) => (
          <p key={`${l.topic_id}:${l.level}`} className="text-good">
            {l.name}: level {l.level} learned.
          </p>
        ))}
        {result.teaching && (
          <p>
            Next: the lesson on <strong>{result.teaching.name}</strong>, then a similar question.
          </p>
        )}
        {result.interview?.next_resolve && (
          <p className="inline-flex items-center gap-1">
            <RotateCcw className="h-3.5 w-3.5" /> Back to re-solve from scratch on{' '}
            {new Date(result.interview.next_resolve).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}.
          </p>
        )}
      </div>
      <Button variant="primary" onClick={onContinue} autoFocus>
        Next question <kbd className="border-current/30 bg-transparent text-current">↵</kbd>
      </Button>
    </div>
  )
}

function PointIcon({ met }: { met: InterviewPointMark['met'] }) {
  if (met === 'yes') return <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-good" aria-label="met" />
  if (met === 'partly') return <CircleDot className="mt-0.5 h-4 w-4 shrink-0 text-warn" aria-label="partly" />
  return <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-bad" aria-label="missed" />
}
