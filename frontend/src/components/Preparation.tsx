// Shows how much of a session is written ahead of time, so waiting is visible and explained.

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Loader2, Moon, PenLine } from 'lucide-react'
import { useEffect } from 'react'
import { Link } from 'react-router'
import { api, type PrepStatus, type Today } from '../api'
import { CLOUD } from '../mode'
import { ProgressBar, Skeleton } from './ui'
import { useWaiting } from './Waiting'

const POLL_MS = 2500

/**
 * Preparation progress for a session, or (with null) for the session Start would create at this length.
 * Polls while questions are being written; also for the first few seconds, because the page
 * that triggers preparation may ask before the work is queued.
 */
export function usePrepStatus(sessionId: number | null, minutes: number | null = null, enabled = true) {
  const of = sessionId != null ? `?session_id=${sessionId}` : minutes ? `?minutes=${minutes}` : ''
  return useQuery({
    queryKey: ['prepare', sessionId, minutes],
    queryFn: () => api.get<PrepStatus>(`/prepare/status${of}`),
    enabled,
    placeholderData: sessionId == null ? keepPreviousData : undefined, // while another length is worked out
    refetchInterval: (query) => {
      const d = query.state.data
      if (!d || d.preparing) return POLL_MS
      const settling = d.ready_steps < d.total_steps && !d.last_error && query.state.dataUpdateCount < 4
      return settling ? POLL_MS : false
    },
  })
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`
}

/** Has what you're about to do written while you look at this page: the session you left open, or the one Start would
 * make. It costs money, so a page asks once it's open and `today` is in, and fetching that early asks for nothing
 * (prefetch.ts). The phone's Today does it for itself. */
export function useWriteAhead(today: { isSuccess: boolean; isFetching: boolean; data?: Partial<Pick<Today, 'open_session'>> }) {
  const ready = today.isSuccess && !today.isFetching && !CLOUD
  const session_id = today.data?.open_session?.id ?? null
  useEffect(() => {
    if (ready) api.post('/prepare', { session_id }).catch(() => {}) // it's written as you go instead
  }, [ready, session_id])
}

/** For the Today card: "Preparing your session… 7/12 ready", then "Ready". */
export function SessionReadiness({ sessionId, minutes }: { sessionId: number | null; minutes?: number | null }) {
  const p = usePrepStatus(sessionId, minutes).data
  if (!p || p.total_steps === 0) return null
  const allReady = p.ready_steps >= p.total_steps
  return (
    <div className="mt-4 space-y-2 text-sm">
      {p.last_error ? (
        <p className="flex items-start gap-2 text-warn">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Couldn't prepare questions ahead: {p.last_error}</span>
        </p>
      ) : allReady ? (
        <p className="flex items-center gap-2 text-good">
          <CheckCircle2 className="h-4 w-4" /> Ready: every step is prepared, so there's no waiting between questions.
        </p>
      ) : p.preparing ? (
        <div>
          <div className="mb-1 flex justify-between text-xs text-muted">
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3 w-3 animate-spin" /> Preparing your session…
            </span>
            <span>
              {p.ready_steps}/{p.total_steps} steps ready
            </span>
          </div>
          <ProgressBar value={p.ready_steps / p.total_steps} />
        </div>
      ) : p.batch_pending ? (
        <p className="flex items-start gap-2 text-muted">
          <Moon className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Your next questions are being written at half price (overnight batch). Anything not ready when you start is
            written as you go.
          </span>
        </p>
      ) : (
        <p className="text-xs text-muted">
          {p.ready_steps}/{p.total_steps} steps prepared; the rest are written as you go.
        </p>
      )}
      {p.overnight && (
        <p className="flex items-center gap-2 text-xs text-muted">
          <Moon className="h-3.5 w-3.5" />
          {plural(p.overnight.items, 'question', 'questions')}
          {p.overnight.lessons ? ` and ${plural(p.overnight.lessons, 'lesson', 'lessons')}` : ''} were prepared
          overnight at half price.
        </p>
      )}
    </div>
  )
}

/** For the Session page, while the next step loads. */
export function WaitingForStep({ sessionId, first }: { sessionId: number; first: boolean }) {
  const p = usePrepStatus(sessionId).data
  const diagnostic = p?.kind === 'diagnostic'

  let now = 'Writing your next question'
  let note = ''
  if (first && diagnostic) {
    now = 'Preparing your diagnostic'
    note = 'The next questions are written while you answer, so they should appear straight away.'
  } else if (first) {
    now = p ? 'Preparing your session' : 'Getting ready'
  } else if (p && p.ready_steps > 0) {
    note = diagnostic
      ? `${p.ready_steps} of ${p.total_steps} remaining topics already have a question ready.`
      : `${plural(p.ready_steps, 'more step is', 'more steps are')} ready after this one.`
  }
  const wait = useWaiting(true, 'next-step', { now, slow: 'Still writing: coding questions are only shown once their reference solution passes its tests.' })

  return (
    <div className="animate-page-in space-y-5" role="status">
      <div className="flex items-center gap-2">
        <Skeleton className="h-5 w-20 rounded-md" />
        <Skeleton className="h-5 w-24 rounded-md" />
        <Skeleton className="h-4 w-32" />
      </div>
      <div className="space-y-2.5">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-3/5" />
      </div>
      <div className="space-y-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-12 rounded-lg" />
        ))}
      </div>
      <div className="flex flex-col items-center gap-2 pt-2 text-center">
        <p className="flex items-center gap-2.5 text-sm font-medium text-muted">
          <PenLine className="h-4 w-4 animate-[flicker_1.2s_ease-in-out_infinite] text-accent" />
          {p?.last_error ? `${now}…` : wait.text}
        </p>
        {note && <p className="max-w-md text-xs text-muted">{note}</p>}
        {p?.last_error && (
          <p className="flex max-w-md items-start gap-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-left text-sm text-warn">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {p.last_error}
          </p>
        )}
        {p?.last_error && (
          <Link to="/" className="text-sm text-muted underline hover:text-text">
            Back to Today: the session waits for you there
          </Link>
        )}
      </div>
    </div>
  )
}
