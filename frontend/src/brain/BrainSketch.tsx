// A still sketch of the brain, for the phone (no WebGL there, and nothing moving): the same topics in
// the same places as the Mac's 3D brain, seen from the side with the front to the right, each a dot as
// hot as you remember it, over the cerebrum's edge drawn in tiny points. Plain SVG, drawn once.
import { useMemo } from 'react'
import type { BrainData } from '../api'
import { rampAt } from '../components/charts'
import { cerebrum, cerebrumNormal, fissures, place, seeded, sphereDir } from './layout'

const DUST = 900

export type SketchDot = { id: string; x: number; y: number; heat: number; lit: boolean; ready: boolean; far: boolean }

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
      lit: (t?.edge ?? 0) > 0 || t?.state === 'learning',
      ready: t?.state === 'frontier',
      far: p.pos[0] > 0, // the right hemisphere, behind the left one in this view
    }
  })
  // Dust on the near half, strongest where the surface turns away from the eye (the brain's edge),
  // left out of its great fissures.
  const rand = seeded(17)
  const dust = []
  for (let i = 0; i < DUST * 3 && dust.length < DUST; i++) {
    const u = sphereDir(rand)
    if (u[0] > 0.2) continue
    const f = fissures(u)
    if (f.longitudinal > 0.25 || f.lateral > 0.45) continue
    const p = cerebrum(u)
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
            <circle cx={t.x} cy={t.y} r={0.045} fill={rampAt(t.heat)} opacity={0.16} />
            <circle cx={t.x} cy={t.y} r={0.018} fill={rampAt(Math.min(1, t.heat * 0.9 + 0.3))} />
          </g>
        ) : (
          <circle key={t.id} cx={t.x} cy={t.y} r={t.ready ? 0.011 : 0.008} fill={t.ready ? 'var(--heat-2)' : 'var(--heat-0)'} opacity={0.8} />
        ),
      )}
    </svg>
  )
}
