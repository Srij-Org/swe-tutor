import { useEffect, useState } from 'react'
import { CORRECT_SCORE } from '../api'
import { motionAllowed } from '../calm'

/** What the session's light answers to: a right answer, a miss, a level learned. */
export type LightKind = 'right' | 'wrong' | 'learned'
type Flare = { kind: LightKind; id: number }

const EVENT = 'tutor:light'

export function signal(kind: LightKind) {
  window.dispatchEvent(new CustomEvent<{ kind: LightKind }>(EVENT, { detail: { kind } }))
}

/** After an answer is marked. Nothing for "I don't know" or a question held back until after its
 * lesson: those aren't verdicts. */
export function signalAnswer(score: number | null, confidence: number | null) {
  if (score === null || confidence === null) return
  signal(score >= CORRECT_SCORE ? 'right' : 'wrong')
}

/** The light behind a session: still, a low warm glow from below, and nothing that moves unless you
 * act. An answer flares the window's edge once, in under a second: warm when right, cooling to ash
 * when not, gold for a level learned. No flare under Reduce motion or "Fewer animations". */
export function SessionLight() {
  const [flare, setFlare] = useState<Flare | null>(null)
  useEffect(() => {
    const on = (e: Event) => {
      if (motionAllowed()) setFlare({ kind: (e as CustomEvent<{ kind: LightKind }>).detail.kind, id: performance.now() })
    }
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      <div className="session-glow absolute inset-0" />
      {flare && <div key={flare.id} className={`session-flare session-flare-${flare.kind}`} onAnimationEnd={() => setFlare(null)} />}
    </div>
  )
}
