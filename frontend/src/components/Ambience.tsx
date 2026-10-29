import clsx from 'clsx'
import { lazy, Suspense, useEffect, useState, type CSSProperties } from 'react'
import type { Tone } from './tones'

/** The live light: WebGPU, loaded only where it can run (its own chunk, off the first paint). */
const AmbientShader = lazy(() => import('./AmbientShader'))

/** Each page hue's companion: the second colour in its light. */
const COMPANION: Record<Tone, Tone> = {
  indigo: 'violet',
  violet: 'fuchsia',
  sky: 'indigo',
  teal: 'sky',
  emerald: 'teal',
  amber: 'rose',
  rose: 'fuchsia',
  fuchsia: 'violet',
  slate: 'indigo',
}

/** Live motion is allowed: a GPU API, and neither Reduce motion nor "Fewer animations". */
export function liveMotion(): boolean {
  if (typeof window === 'undefined' || !('gpu' in navigator)) return false
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false
  return !document.documentElement.hasAttribute('data-calm')
}

/** A colour token's current value (#rrggbb), as the theme has it now. */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#000000'
}

/** The page's colours, re-read when the theme or "Fewer animations" changes. */
function useLight(tone: Tone) {
  const read = () => ({ a: token(`--hue-${tone}`), b: token(`--hue-${COMPANION[tone]}`), bg: token('--bg'), live: liveMotion() })
  const [light, setLight] = useState(read)
  useEffect(() => {
    setLight(read())
    const again = () => setLight(read())
    window.addEventListener('tutor:theme', again)
    window.addEventListener('tutor:calm', again)
    return () => {
      window.removeEventListener('tutor:theme', again)
      window.removeEventListener('tutor:calm', again)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tone])
  return light
}

/** True a moment after the page has settled, once the browser is idle: the shader library is
 * large (about 700 KB compressed) and starting the GPU takes a beat, so neither competes with the
 * page's own data and entrance (the still gradient shows meanwhile). */
export function useIdle(afterMs = 2000) {
  const [idle, setIdle] = useState(false)
  useEffect(() => {
    let idleId = 0
    const timer = setTimeout(() => {
      if ('requestIdleCallback' in window) idleId = window.requestIdleCallback(() => setIdle(true), { timeout: 3000 })
      else setIdle(true)
    }, afterMs)
    return () => {
      clearTimeout(timer)
      if (idleId) window.cancelIdleCallback(idleId)
    }
  }, [afterMs])
  return idle
}

/** The ember field behind a page, in the page's hue: light at the top, a warm glow at the bottom and
 * embers rising between, dimmer in the middle where you read. Moving (and stirred by the cursor on
 * a Mac) where the GPU allows, a still gradient of the same colours where it doesn't. It sits
 * behind everything, so frosted panels (`glass`) show it through. */
export function Ambience({
  tone,
  className,
  pointer = false,
  live: moving = true,
}: {
  tone: Tone
  className?: string
  pointer?: boolean
  /** Embers moving (Today); false: the still light only. */
  live?: boolean
}) {
  const light = useLight(tone)
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)
  const idle = useIdle()
  const live = moving && light.live && !failed && idle
  return (
    <div
      aria-hidden
      className={clsx(
        'pointer-events-none fixed inset-0 -z-10 [mask-image:linear-gradient(to_bottom,black_8%,rgb(0_0_0/0.4)_40%,rgb(0_0_0/0.4)_70%,black)]',
        className,
      )}
      style={{ '--amb-a': `var(--hue-${tone})`, '--amb-b': `var(--hue-${COMPANION[tone]})` } as CSSProperties}
    >
      <div className={clsx('ambience-still absolute inset-0 transition-opacity duration-700', live && ready && 'opacity-0')} />
      {live && (
        <Suspense fallback={null}>
          <AmbientShader
            a={light.a}
            b={light.b}
            bg={light.bg}
            pointer={pointer}
            onReady={() => setReady(true)}
            onUnavailable={() => setFailed(true)}
            className={clsx('transition-opacity duration-1000', ready ? 'opacity-100' : 'opacity-0')}
          />
        </Suspense>
      )}
    </div>
  )
}
