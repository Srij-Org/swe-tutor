import clsx from 'clsx'
import { lazy, Suspense, useEffect, useState } from 'react'
import { CORRECT_SCORE } from '../api'
import { liveMotion, token, useIdle } from './Ambience'

const SessionShader = lazy(() => import('./SessionShader'))

/** What the session's light answers to: a right answer (brighter when you were certain), a miss, a
 * level learned, the session done. */
export type LightKind = 'right' | 'wrong' | 'learned' | 'done'
export type Pulse = { kind: LightKind; strength: number; id: number }

const EVENT = 'tutor:light'

export function signal(kind: LightKind, strength = 1) {
  window.dispatchEvent(new CustomEvent<Omit<Pulse, 'id'>>(EVENT, { detail: { kind, strength } }))
}

/** After an answer is marked. Nothing for "I don't know" or a question held back until after its
 * lesson: those aren't verdicts. */
export function signalAnswer(score: number | null, confidence: number | null) {
  if (score === null || confidence === null) return
  if (score >= CORRECT_SCORE) signal('right', confidence >= 4 ? 1.5 : 1)
  else signal('wrong', 1)
}

export type LightColours = { bg: string; accent: string; accent2: string; good: string; warn: string }

/** The light behind a session: a barely-there field that breathes, which answers you. Live on the
 * GPU where it can run, a CSS flash of the same colour where it can't; nothing under Reduce motion
 * or "Fewer animations". */
export function SessionLight() {
  const [live] = useState(liveMotion)
  const idle = useIdle(600)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const [pulse, setPulse] = useState<Pulse | null>(null)
  const [colours] = useState<LightColours>(() => ({
    bg: token('--bg'),
    accent: token('--accent'),
    accent2: token('--accent-2'),
    good: token('--good'),
    warn: token('--warn'),
  }))
  useEffect(() => {
    const on = (e: Event) => setPulse({ ...(e as CustomEvent<Omit<Pulse, 'id'>>).detail, id: performance.now() })
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  const shader = live && idle && !failed
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
      {pulse && !(shader && ready) && <div key={pulse.id} className={clsx('session-flash', `session-flash-${pulse.kind}`)} />}
      {shader && (
        <Suspense fallback={null}>
          <SessionShader
            pulse={pulse}
            colours={colours}
            onReady={() => setReady(true)}
            onUnavailable={() => setFailed(true)}
            className={clsx('transition-opacity duration-1000', ready ? 'opacity-100' : 'opacity-0')}
          />
        </Suspense>
      )}
    </div>
  )
}
