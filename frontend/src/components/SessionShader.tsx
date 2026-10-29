import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { FloatingParticles, MeshGradient, RadialGradient, Ripples, Shader } from 'shaders/react'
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

/** The session's light on the GPU, drawn at half resolution and scaled up (soft gradients and glowing
 * motes look the same at a quarter of the pixels: kinder to a phone's battery). Calm while you think:
 * - always: a mesh of the accent colours barely above the background, and a few embers drifting up;
 * - a right answer: the embers flare and rise faster, a warm swell from behind the question (more
 *   when you were certain);
 * - a miss: the embers dim for a moment, with a faint amber swell;
 * - a level learned or the session done: a burst of sparks rising from below, about two seconds. */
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
  const wrong = pulse?.kind === 'wrong'
  const swell = !burst && env > 0.002
  const sparks = burst && env > 0.002
  const colour = wrong ? c.warn : c.accent2
  // The resting embers: brighter and quicker after a right answer, dimmer after a miss.
  const lift = wrong ? -0.6 * env : (burst ? 0.5 : 1) * strength * env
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
        <FloatingParticles
          particleColor={mix(c.accent, '#ffd2a0', 0.35)}
          count={70}
          particleSize={1.4}
          softness={0.6}
          speed={0.08 + 0.35 * Math.max(0, lift)}
          angle={90}
          angleVariance={14}
          randomness={0.4}
          twinkle={0.6}
          blendMode="screen"
          opacity={Math.max(0.08, 0.35 + 0.45 * lift)}
        />
        <RadialGradient
          colorA={colour}
          colorB="#000000"
          center={CENTRE}
          radius={0.15 + 0.55 * (1 - (1 - t) ** 3)}
          blendMode="screen"
          opacity={(wrong ? 0.08 : 0.13) * strength * env}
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
          opacity={0.04 * strength * env}
          visible={swell && !wrong}
        />
        <RadialGradient
          colorA={mix(c.accent, c.accent2, 0.5)}
          colorB="#000000"
          center={{ x: 0.5, y: 1.1 }}
          radius={0.3 + 0.5 * env}
          blendMode="screen"
          opacity={0.35 * strength * env}
          visible={sparks}
        />
        <FloatingParticles
          particleColor={mix(c.accent2, '#fff0d8', 0.45)}
          count={320}
          particleSize={1.6}
          softness={0.4}
          speed={1.1}
          angle={90}
          angleVariance={35}
          speedVariance={0.7}
          randomness={0.3}
          twinkle={0.9}
          blendMode="screen"
          opacity={0.9 * Math.min(1, strength) * env}
          visible={sparks}
        />
      </Shader>
    </div>
  )
}
