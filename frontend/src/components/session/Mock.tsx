// A timed mock (engine/mock.py: a codebase's or a general interview's): its one timer in the session header, the
// "recorded" reply in place of marks while it runs, and the debrief at the end.
import clsx from 'clsx'
import { CheckCircle2, Clock, Timer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { CORRECT_SCORE, PARTLY_SCORE, type MockClock as Clock_, type MockDebrief as Debrief } from '../../api'
import { Badge, Button } from '../ui'

export const TASK_LABEL: Record<string, string> = {
  orient: 'Orient',
  feature: 'Add a feature',
  bugfix: 'Fix a bug',
  refactor: 'Refactor',
  review: 'Review a PR',
  defend: 'Defend the design',
  authorship: 'Explain code you built with AI help',
  history: 'Its history',
  navigate: 'Find your way round',
  // A general interview mock's rounds (engine/interview_mock.py)
  knowledge: 'Role knowledge',
  coding: 'Coding',
  ai: 'AI-allowed coding',
  design: 'System design',
}

/** mm:ss, or h:mm:ss over an hour. */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export function MockClock({ mock, now: fixedNow }: { mock: Clock_; now?: number }) {
  const [ticked, setNow] = useState(() => Date.now())
  const now = fixedNow ?? ticked
  useEffect(() => {
    if (fixedNow !== undefined) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [fixedNow])
  const left = new Date(mock.deadline).getTime() - now
  const up = left <= 0
  return (
    <p className={clsx('inline-flex items-center gap-1.5 font-mono text-xs tabular-nums', up ? 'text-bad' : left < 5 * 60_000 ? 'text-warn' : 'text-muted')} role="timer" aria-live="off">
      <Timer className="h-3.5 w-3.5" />
      {up ? (
        "Time's up: finish this answer"
      ) : (
        <span>
          <span className="hidden sm:inline">Mock interview · </span>
          {clockText(left)} left<span className="hidden sm:inline"> of {mock.minutes} min · marks at the end</span>
        </span>
      )}
    </p>
  )
}

export function HeldAnswer({ onContinue }: { onContinue: () => void }) {
  return (
    <div className="space-y-3 border-t border-border pt-4">
      <p className="inline-flex items-center gap-2 text-sm">
        <CheckCircle2 className="h-4 w-4 text-muted" /> Answer recorded. How it went comes in the debrief at the end.
      </p>
      <Button variant="primary" onClick={onContinue} autoFocus>
        Next question
      </Button>
    </div>
  )
}

export function MockDebrief({ debrief: d }: { debrief: Debrief }) {
  const pct = d.score === null ? null : Math.round(d.score * 100)
  return (
    <section className="mx-auto max-w-2xl space-y-4 text-left">
      <h3 className="text-center text-sm font-semibold">Mock debrief</h3>
      <p className="text-center text-sm text-muted">
        {pct !== null && <><strong className="text-text">{pct}%</strong> overall · </>}
        {d.right} of {d.questions.length} right · {d.took} of {d.minutes} min
        {d.out_of_time && ' · ran out of time'}
      </p>
      {d.dropped.length > 0 && (
        <p className="text-center text-xs text-muted">
          Left out: {d.dropped.map((t) => t.replace(/^(\w+)/, (w) => TASK_LABEL[w] ?? w)).join(', ')}.
        </p>
      )}
      <ol className="space-y-3">
        {d.questions.map((q, i) => (
          <li key={`${q.item_id}:${i}`} className="border border-border bg-bg/80 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{TASK_LABEL[q.task] ?? q.task}</span>
              {!q.reached ? (
                <Badge tone="warn">Not reached</Badge>
              ) : (
                <Badge tone={q.score >= CORRECT_SCORE ? 'good' : q.score >= PARTLY_SCORE ? 'warn' : 'bad'}>{Math.round(q.score * 100)}%</Badge>
              )}
              {q.tests !== null && <Badge tone={q.tests ? 'good' : 'bad'}>{q.tests ? 'Tests passed' : 'Tests failed'}</Badge>}
              {q.reached && (
                <span className={clsx('ml-auto inline-flex items-center gap-1 font-mono text-xs', q.budget && q.minutes > q.budget ? 'text-warn' : 'text-muted')}>
                  <Clock className="h-3 w-3" /> {q.minutes}
                  {q.budget ? ` of ${q.budget}` : ''} min
                </span>
              )}
            </div>
            <p className="mt-2 line-clamp-3 text-muted">{q.prompt}</p>
            {q.feedback && <p className="mt-2">{q.feedback}</p>}
            {q.missing.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-xs text-muted">
                {q.missing.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
