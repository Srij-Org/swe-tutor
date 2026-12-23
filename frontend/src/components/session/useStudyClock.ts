import { useCallback, useEffect, useRef } from 'react'
import { send } from '../../api'
import { subjectHeader } from '../../subjectStore'
import { IDLE_AFTER_MS, INPUT_EVENTS } from './useActiveTime'

const TICK_MS = 1000
/** How often the page reports its time (and on leaving it, and before ending the session). */
export const REPORT_EVERY_MS = 60_000

/** The session's study time: seconds the page is open, visible and in use (a key, click, scroll or
 * mouse move in the last two minutes), reported to the server (`POST /sessions/{id}/active`), which
 * counts them as the session's minutes. A tab left open stops counting two minutes after you leave
 * it, and starts again at your next touch. Returns `flush`, to report what's waiting now. */
export function useStudyClock(sessionId: number, running: boolean) {
  const pending = useRef(0) // seconds not reported yet
  const lastInput = useRef(Date.now())
  const live = useRef(running)
  useEffect(() => {
    live.current = running
  }, [running])

  const flush = useCallback(async () => {
    const seconds = pending.current
    if (seconds < 1 || !Number.isFinite(sessionId)) return
    pending.current = 0
    try {
      // keepalive: a report sent as the page closes still arrives.
      const res = await send(`/api/sessions/${sessionId}/active`, {
        method: 'POST',
        headers: { ...subjectHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ seconds }),
        keepalive: true,
      })
      if (!res.ok && res.status !== 404) pending.current += seconds // try again with the next report
    } catch {
      pending.current += seconds // offline: keep it for the next report
    }
  }, [sessionId])

  useEffect(() => {
    lastInput.current = Date.now()
    const touched = () => {
      lastInput.current = Date.now()
    }
    INPUT_EVENTS.forEach((e) => window.addEventListener(e, touched, { passive: true, capture: true }))
    const tick = window.setInterval(() => {
      if (live.current && document.visibilityState === 'visible' && Date.now() - lastInput.current < IDLE_AFTER_MS) {
        pending.current += TICK_MS / 1000
      }
    }, TICK_MS)
    const report = window.setInterval(() => void flush(), REPORT_EVERY_MS)
    const hidden = () => {
      if (document.visibilityState === 'hidden') void flush()
    }
    const leaving = () => void flush()
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leaving)
    return () => {
      INPUT_EVENTS.forEach((e) => window.removeEventListener(e, touched, { capture: true }))
      window.clearInterval(tick)
      window.clearInterval(report)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leaving)
      void flush() // leaving the session page
    }
  }, [flush])

  return flush
}
