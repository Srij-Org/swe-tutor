import { useEffect, useRef } from 'react'

// Time away isn't time answering: a right answer that only looks slow (you stepped away) would
// earn less credit, and the review nudge would fire early.
const IDLE_AFTER_MS = 2 * 60_000
const TICK_MS = 1000

/** Milliseconds spent on this question with the app visible and in use (input in the last two
 * minutes). Read `.current` when you need it. */
export function useActiveTime() {
  const active = useRef(0)
  const lastInput = useRef(Date.now())
  useEffect(() => {
    const touched = () => {
      lastInput.current = Date.now()
    }
    const events = ['keydown', 'pointerdown', 'pointermove', 'wheel', 'input'] as const
    events.forEach((e) => window.addEventListener(e, touched, { passive: true, capture: true }))
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastInput.current < IDLE_AFTER_MS) {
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
