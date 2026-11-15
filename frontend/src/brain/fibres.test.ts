// The brain's wiring: one fibre for each prerequisite, from the topic it starts at to the one it leads to.
import { describe, expect, it } from 'vitest'
import { fibrePoint, fibres } from './fibres'
import { BRAIN_CENTRE, place, type BrainTopicRef, type Vec3 } from './layout'

const tracks = Array.from({ length: 18 }, (_, i) => ({ id: `t${i}`, order: i }))
const topics: BrainTopicRef[] = tracks.flatMap((t) => Array.from({ length: 6 }, (_, k) => ({ id: `${t.id}-${k}`, track_id: t.id })))
const brain = place(tracks, topics, [])
const edges = [
  { from: 't0-0', to: 't0-1', level: 1 }, // neighbours in a lobe
  { from: 't0-0', to: 't17-3', level: 2 }, // across the brain
  { from: 't3-2', to: 'not-in-the-brain', level: 1 },
  { from: 't5-1', to: 't5-1', level: 1 },
]
const reach = (p: Vec3) => Math.hypot(p[0] - BRAIN_CENTRE[0], p[1] - BRAIN_CENTRE[1], p[2] - BRAIN_CENTRE[2])

describe('the brain’s fibres', () => {
  const f = fibres(brain, edges, 10)
  const point = (i: number): Vec3 => [f.position[i * 3], f.position[i * 3 + 1], f.position[i * 3 + 2]]

  it('draws one for each prerequisite between two topics of the brain', () => {
    expect(f.ends.map(([a, b]) => [brain.placed[a].id, brain.placed[b].id])).toEqual([['t0-0', 't0-1'], ['t0-0', 't17-3']])
    expect(f.position.length).toBe(2 * 10 * 2 * 3)
    expect(f.position.every(Number.isFinite)).toBe(true)
  })

  it('runs each from its prerequisite to what it leads to, in one unbroken line', () => {
    f.ends.forEach(([a, b], n) => {
      const first = n * 20
      const last = first + 19
      for (let k = 0; k < 3; k++) {
        expect(point(first)[k]).toBeCloseTo(brain.placed[a].pos[k], 6)
        expect(point(last)[k]).toBeCloseTo(brain.placed[b].pos[k], 6)
      }
      expect(f.along[first]).toBe(0)
      expect(f.along[last]).toBe(1)
      for (let s = 0; s < 9; s++) {
        expect(point(first + s * 2 + 1)).toEqual(point(first + s * 2 + 2)) // each segment starts where the last ended
        expect(f.along[first + s * 2 + 2]).toBeGreaterThan(f.along[first + s * 2])
      }
    })
  })

  it('dips toward the middle of the brain, deeper the farther apart its ends', () => {
    const [near, far] = f.ends.map(([a, b]) => {
      const p = brain.placed[a].pos
      const q = brain.placed[b].pos
      const chord: Vec3 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]
      return reach(fibrePoint(p, q, 0.5)) / reach(chord)
    })
    expect(near).toBeLessThan(1)
    expect(far).toBeLessThan(near)
  })
})
