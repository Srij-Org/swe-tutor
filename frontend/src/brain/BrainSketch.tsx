// A still sketch of the brain, for the phone (no WebGL there, and nothing moving): the same topics in
// the same places as the Mac's 3D brain, seen from the side with the front to the right, marked the
// same way (a disc as hot as you remember it, ringed by its depth; an open ring when ready, a dim dot
// when not started), over the cerebrum's edge drawn in tiny points. Plain SVG, drawn once.
import { useMemo } from 'react'
import type { BrainData } from '../api'
import { rampAt } from '../components/charts'
import { cerebrum, cerebrumNormal, fissures, place, seeded, sphereDir, struck } from './layout'

const DUST = 900

export type SketchDot = { id: string; x: number; y: number; heat: number; edge: number; target: number; lit: boolean; ready: boolean; far: boolean }

/** The sketch's marks in brain units: x runs back to front, y top to bottom (SVG's way up). */
export function sketch(d: BrainData): { dots: SketchDot[]; dust: { x: number; y: number; o: number }[] } {
  const b = place(d.tracks, d.topics, d.edges)
  const byId = new Map(d.topics.map((t) => [t.id, t]))
  const dots = b.placed.map((p) => {
    const t = byId.get(p.id)
    return {
      id: p.id,
      x: p.pos[2],
      y: -p.pos[1],
      heat: t?.heat ?? 0,
      edge: t?.edge ?? 0,
      target: Math.max(1, t?.target ?? 5, t?.edge ?? 0),
      lit: (t?.edge ?? 0) > 0 || t?.state === 'learning',
      ready: t?.state === 'frontier',
      far: p.pos[0] > 0, // the right hemisphere, behind the left one in this view
    }
  })
  // Dust on the near half, strongest where the surface turns away from the eye (the brain's edge),
  // left out of its great fissures and of the part of its underside that the temporal lobe hides.
  const rand = seeded(17)
  const dust = []
  for (let i = 0; i < DUST * 3 && dust.length < DUST; i++) {
    const u = sphereDir(rand)
    if (u[0] > 0.2) continue
    const f = fissures(u)
    if (f.longitudinal > 0.25 || f.lateral > 0.45) continue
    const p = cerebrum(u)
    const front = u[1] < -0.2 && struck([-2, p[1], p[2]], [1, 0, 0])
    if (front && p[0] - cerebrum(front, false)[0] > 0.12) continue
    const edge = 1 - Math.abs(cerebrumNormal(u)[0])
    dust.push({ x: p[2], y: -p[1], o: 0.12 + 0.6 * edge * edge })
  }
  return { dots, dust }
}

export function BrainSketch({ data, className }: { data: BrainData; className?: string }) {
  const { dots, dust } = useMemo(() => sketch(data), [data])
  const order = [...dots].sort((a, b) => Number(b.far) - Number(a.far) || a.heat - b.heat) // far and cold first
  return (
    <svg viewBox="-1.02 -0.74 2.04 1.27" role="img" aria-label={`Your brain: ${data.summary.lit} of ${data.summary.total} topics lit`} className={className}>
      {dust.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r={0.006} fill="var(--muted)" opacity={p.o} />
      ))}
      {order.map((t) =>
        t.lit ? (
          <g key={t.id} opacity={t.far ? 0.6 : 1}>
            {!t.far && <circle cx={t.x} cy={t.y} r={0.04} fill="var(--bg)" opacity={0.85} />}
            {!t.far &&
              Array.from({ length: t.target }, (_, i) => (
                <path
                  key={i}
                  d={arc(t.x, t.y, 0.03, i / t.target, (i + 1) / t.target, t.target > 1 ? 0.035 : 0)}
                  fill="none"
                  strokeWidth={0.007}
                  stroke={i < t.edge ? rampAt(Math.min(1, Math.max(0.4, 0.3 + 0.75 * t.heat))) : 'var(--border-strong)'}
                />
              ))}
            <circle cx={t.x} cy={t.y} r={0.016} fill={rampAt(0.22 + 0.78 * t.heat)} />
          </g>
        ) : t.ready ? (
          <circle key={t.id} cx={t.x} cy={t.y} r={0.017} fill="none" stroke="var(--heat-3)" strokeWidth={0.006} opacity={t.far ? 0.6 : 1} />
        ) : (
          <circle key={t.id} cx={t.x} cy={t.y} r={0.007} fill="var(--heat-0)" opacity={0.8} />
        ),
      )}
    </svg>
  )
}

/** A ring's segment from turn `a` to turn `b` (clockwise from the top), less `gap` turns at each end. */
function arc(x: number, y: number, r: number, a: number, b: number, gap: number): string {
  const at = (t: number) => `${(x + Math.sin(t * 2 * Math.PI) * r).toFixed(4)} ${(y - Math.cos(t * 2 * Math.PI) * r).toFixed(4)}`
  return `M ${at(a + gap / 2)} A ${r} ${r} 0 0 1 ${at(b - gap / 2)}`
}
