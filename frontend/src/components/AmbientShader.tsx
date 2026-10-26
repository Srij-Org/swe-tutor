import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { MeshGradient, RadialGradient, Shader } from 'shaders/react'

/** #rrggbb between two colours (t = 0 is `a`). */
export function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const [x, y] = [p(a), p(b)]
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
}

/** A colour that glides to a new value (a page change shifts the light, it doesn't cut). */
function useGlide(target: string, ms = 900): string {
  const [shown, setShown] = useState(target)
  const from = useRef(target)
  useEffect(() => {
    const start = performance.now()
    const origin = from.current
    let raf = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms)
      const c = mix(origin, target, 1 - (1 - t) ** 3)
      from.current = c
      setShown(c)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return shown
}

/** A slow mesh of the page's hue and its companion over the background colour, and (on a Mac) a
 * faint light that follows the cursor. Drawn at half resolution and scaled up: soft gradients look
 * the same at a quarter of the pixels. Nothing is sent anywhere (telemetry off). */
export default function AmbientShader({
  a,
  b,
  bg,
  pointer,
  className,
  onReady,
  onUnavailable,
}: {
  a: string
  b: string
  bg: string
  pointer: boolean
  className?: string
  onReady: () => void
  onUnavailable: () => void
}) {
  const A = useGlide(a)
  const B = useGlide(b)
  const BG = useGlide(bg)
  return (
    <div className={clsx('absolute top-0 left-0 h-1/2 w-1/2 origin-top-left scale-200', className)}>
      <Shader className="h-full w-full" disableTelemetry onReady={onReady} onUnavailable={onUnavailable}>
        <MeshGradient
          stops={[
            { color: BG, position: 0 },
            { color: mix(BG, A, 0.42), position: 0.3 },
            { color: BG, position: 0.55 },
            { color: mix(BG, B, 0.3), position: 0.8 },
            { color: BG, position: 1 },
          ]}
          colorSpace="oklab"
          count={5}
          smoothness={3}
          swirl={0.35}
          drift={0.6}
          speed={0.3}
        />
        {pointer && (
          <RadialGradient
            colorA={mix(BG, A, 0.5)}
            colorB="#000000"
            center={{ type: 'mouse-position', smoothing: 0.06 }}
            radius={0.45}
            blendMode="screen"
            opacity={0.35}
          />
        )}
      </Shader>
    </div>
  )
}
