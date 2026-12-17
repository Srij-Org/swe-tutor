import { useContext, useEffect, useRef } from 'react'
import { StepPaused } from './paused'

// Time away isn't time answering: a right answer that only looks slow (you stepped away) would
// earn less credit, and the review nudge would fire early.
// The session's study time (useStudyClock.ts) uses the same rule.
export const IDLE_AFTER_MS = 2 * 60_000
/** What counts as using the page: any key, click, scroll, mouse move or typing. */
export const INPUT_EVENTS = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'input'] as const
const TICK_MS = 1000

/** Milliseconds spent on this question with the app visible and in use (input in the last two
 * minutes), not counting time looking back at earlier steps. Read `.current` when you need it. */
export function useActiveTime() {
  const active = useRef(0)
  const lastInput = useRef(Date.now())
  const paused = useRef(false)
  const isPaused = useContext(StepPaused)
  useEffect(() => {
    paused.current = isPaused
  }, [isPaused])
  useEffect(() => {
    const touched = () => {
      lastInput.current = Date.now()
    }
    const events = INPUT_EVENTS
    events.forEach((e) => window.addEventListener(e, touched, { passive: true, capture: true }))
    const timer = window.setInterval(() => {
      if (!paused.current && document.visibilityState === 'visible' && Date.now() - lastInput.current < IDLE_AFTER_MS) {
        active.current += TICK_MS
      }
    }, TICK_MS)
    return () => {
      events.forEach((e) => window.removeEventListener(e, touched, { capture: true }))
      window.clearInterval(timer)
    }
  }, [])
  return active
}
