// The line between two topics: over the brain's surface from one to the other, never through it.
import { describe, expect, it } from 'vitest'
import { fibre } from './fibres'
import { BRAIN_CENTRE, cerebrum, type Vec3 } from './layout'

const unit = (v: Vec3): Vec3 => v.map((x) => x / Math.hypot(...v)) as Vec3
/** How far off the brain's surface a point is (below 0, inside it). */
function above(p: Vec3): number {
  const v: Vec3 = [p[0] - BRAIN_CENTRE[0], p[1] - BRAIN_CENTRE[1], p[2] - BRAIN_CENTRE[2]]
  const s = cerebrum(unit(v), false)
  return Math.hypot(...v) - Math.hypot(s[0] - BRAIN_CENTRE[0], s[1] - BRAIN_CENTRE[1], s[2] - BRAIN_CENTRE[2])
}
const near: [Vec3, Vec3] = [unit([0.8, 0.4, 0.3]), unit([0.8, 0.5, 0.1])]
const far: [Vec3, Vec3] = [unit([0.8, 0.4, 0.3]), unit([-0.5, 0.5, -0.8])]

describe('the line between two topics', () => {
  it('starts at one and ends at the other, on the surface', () => {
    for (const [a, b] of [near, far]) {
      const line = fibre(a, b, 16)
      expect(line.length).toBe(16)
      for (const [end, u] of [[line[0], a], [line[15], b]]) {
        const s = cerebrum(u, false)
        for (let k = 0; k < 3; k++) expect(end[k]).toBeCloseTo(s[k], 5)
      }
    }
  })

  it('stays just outside the brain all the way, higher the farther it goes', () => {
    const lift = ([a, b]: [Vec3, Vec3]) => {
      const heights = fibre(a, b).map(above)
      expect(Math.min(...heights)).toBeGreaterThan(-1e-6)
      expect(Math.max(...heights)).toBeLessThan(0.15) // close to it, not a hoop round it
      return heights.toSorted((x, y) => x - y)[16]
    }
    expect(lift(far)).toBeGreaterThan(lift(near) * 1.5)
  })

  it('is a smooth curve, over the gap between the halves and the ones round the temporal lobe', () => {
    const ways: [Vec3, Vec3][] = [[unit([0.6, 0.8, 0.1]), unit([-0.6, 0.75, 0.2])]]
    for (let i = 0; i < 40; i++) {
      const [p, q] = [i * 2.4, i * 1.7 + 1]
      ways.push([unit([Math.cos(p), Math.sin(i), Math.sin(p)]), unit([Math.cos(q), Math.sin(i * 3 + 1), Math.sin(q)])])
    }
    for (const [a, b] of ways) {
      const line = fibre(a, b)
      const turns = line.slice(1, -1).map((p, i) => {
        const [before, after] = [line[i], line[i + 2]]
        const u = unit([p[0] - before[0], p[1] - before[1], p[2] - before[2]])
        const v = unit([after[0] - p[0], after[1] - p[1], after[2] - p[2]])
        return Math.acos(Math.min(1, u[0] * v[0] + u[1] * v[1] + u[2] * v[2]))
      })
      // Seventeen degrees at any one point. (Next to an end, where it may have to climb out of a hollow, the
      // topic's own mark covers it.)
      expect(Math.max(...turns.slice(1, -1))).toBeLessThan(0.3)
    }
  })

  it('goes over the top between two that face opposite ways, and nowhere from a topic to itself', () => {
    const a = unit([1, 0, 0.2])
    const over = fibre(a, [-a[0], -a[1], -a[2]])
    expect(over.flat().every(Number.isFinite)).toBe(true)
    expect(Math.max(...over.map((p) => p[1]))).toBeGreaterThan(0.5)
    expect(fibre(a, a).flat().every(Number.isFinite)).toBe(true)
  })
})
