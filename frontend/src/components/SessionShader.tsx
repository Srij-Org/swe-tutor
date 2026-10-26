import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { FloatingParticles, Godrays, MeshGradient, RadialGradient, Ripples, Shader } from 'shaders/react'
import { mix } from './AmbientShader'
import type { LightColours, Pulse } from './SessionLight'

const CENTRE = { x: 0.5, y: 0.42 }

/** 0 → 1 over `ms` each time `id` changes (1 at rest). */
function useEnvelope(id: number | undefined, ms: number) {
  const [t, setT] = useState(1)
  useEffect(() => {
    if (id === undefined) return
    const start = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const v = Math.min(1, (now - start) / ms)
      setT(v)
      if (v < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [id, ms])
  return t
}

/** The session's light on the GPU, drawn at half resolution and scaled up (it's all soft gradients,
 * so it looks the same at a quarter of the pixels: kinder to a phone's battery).
 * - always: a mesh of the accent colours, barely above the background, drifting slowly;
 * - a right answer: a green swell from behind the question, with a faint ripple;
 * - a miss: the same in a warm amber, a little dimmer;
 * - a level learned or the session done: rays from above and sparks rising, about two seconds. */
export default function SessionShader({
  pulse,
  colours: c,
  className,
  onReady,
  onUnavailable,
}: {
  pulse: Pulse | null
  colours: LightColours
  className?: string
  onReady: () => void
  onUnavailable: () => void
}) {
  const burst = pulse?.kind === 'learned' || pulse?.kind === 'done'
  const t = useEnvelope(pulse?.id, burst ? 2600 : 1500)
  // Quick in, long ease out.
  const env = t >= 1 ? 0 : t < 0.1 ? t / 0.1 : (1 - (t - 0.1) / 0.9) ** 2
  const strength = pulse?.strength ?? 1
  const swell = !burst && env > 0.002
  const rays = burst && env > 0.002
  const colour = pulse?.kind === 'wrong' ? c.warn : c.good
  return (
    <div className={clsx('absolute top-0 left-0 h-1/2 w-1/2 origin-top-left scale-200', className)}>
      <Shader className="h-full w-full" disableTelemetry onReady={onReady} onUnavailable={onUnavailable}>
        <MeshGradient
          stops={[
            { color: c.bg, position: 0 },
            { color: mix(c.bg, c.accent, 0.1), position: 0.3 },
            { color: c.bg, position: 0.6 },
            { color: mix(c.bg, c.accent2, 0.07), position: 0.85 },
            { color: c.bg, position: 1 },
          ]}
          colorSpace="oklab"
          count={4}
          smoothness={3}
          drift={0.5}
          speed={0.12}
        />
        <RadialGradient
          colorA={colour}
          colorB="#000000"
          center={CENTRE}
          radius={0.15 + 0.55 * (1 - (1 - t) ** 3)}
          blendMode="screen"
          opacity={(pulse?.kind === 'wrong' ? 0.11 : 0.15) * strength * env}
          visible={swell}
        />
        <Ripples
          center={CENTRE}
          colorA={colour}
          colorB="#000000"
          frequency={12}
          softness={2}
          thickness={0.25}
          speed={1.5}
          blendMode="screen"
          opacity={0.05 * strength * env}
          visible={swell}
        />
        <Godrays
          center={{ x: 0.5, y: -0.05 }}
          rayColor={mix(c.accent, c.accent2, 0.4)}
          backgroundColor="transparent"
          density={0.35}
          intensity={0.9}
          spotty={0.6}
          speed={0.8}
          blendMode="screen"
          opacity={0.4 * strength * env}
          visible={rays}
        />
        <FloatingParticles
          particleColor={mix(c.accent2, '#ffffff', 0.5)}
          count={260}
          particleSize={1.4}
          speed={0.45}
          twinkle={0.8}
          blendMode="screen"
          opacity={0.8 * Math.min(1, strength) * env}
          visible={rays}
        />
      </Shader>
    </div>
  )
}
