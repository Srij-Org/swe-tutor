// The brain's wiring: every prerequisite as a fibre from the topic it starts at to the one it leads
// to, dipping toward the middle of the brain the farther apart they are (as its real fibres run under
// the cortex). Pure (no three.js), so it is tested on its own.
import { BRAIN_CENTRE, type Brain, type BrainEdgeRef, type Vec3 } from './layout'

export type Fibres = {
  /** Line segments, two points each (x, y, z): `segments` of them to a fibre, one fibre after another. */
  position: Float32Array
  /** How far along its fibre each point is: 0 at the prerequisite, 1 at what it leads to. */
  along: Float32Array
  /** Each fibre's two topics, as indices into `brain.placed`: the prerequisite, then what it leads to. */
  ends: [number, number][]
  segments: number
}

/** The point a fraction `t` of the way along the fibre from `a` to `b`. */
export function fibrePoint(a: Vec3, b: Vec3, t: number): Vec3 {
  const far = Math.min(1, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 1.2)
  const pull = 1 - 0.55 * far // neighbours join almost straight; far ends dip deep
  const s = 1 - t
  return [0, 1, 2].map((k) => {
    const mid = BRAIN_CENTRE[k] + ((a[k] + b[k]) / 2 - BRAIN_CENTRE[k]) * pull
    return s * s * a[k] + 2 * s * t * mid + t * t * b[k]
  }) as Vec3
}

/** A fibre for every prerequisite whose two topics are both in the brain. */
export function fibres(brain: Brain, edges: BrainEdgeRef[], segments = 14): Fibres {
  const at = new Map(brain.placed.map((p, i) => [p.id, i]))
  const ends: [number, number][] = []
  for (const e of edges) {
    const a = at.get(e.from)
    const b = at.get(e.to)
    if (a !== undefined && b !== undefined && a !== b) ends.push([a, b])
  }
  const position = new Float32Array(ends.length * segments * 6)
  const along = new Float32Array(ends.length * segments * 2)
  ends.forEach(([a, b], n) => {
    let last = brain.placed[a].pos
    for (let s = 0; s < segments; s++) {
      const next = s === segments - 1 ? brain.placed[b].pos : fibrePoint(brain.placed[a].pos, brain.placed[b].pos, (s + 1) / segments)
      const k = (n * segments + s) * 2
      position.set(last, k * 3)
      position.set(next, k * 3 + 3)
      along[k] = s / segments
      along[k + 1] = (s + 1) / segments
      last = next
    }
  })
  return { position, along, ends, segments }
}
