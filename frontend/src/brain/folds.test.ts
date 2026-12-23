// The brain's folds: about as wide as each other all over, with one running along each side of the great
// furrows, and the same wherever and whenever they are worked out.
import { describe, expect, it, vi } from 'vitest'
import { FOLD, foldAt, foldFace } from './folds'
import { cerebrum, lateralAt, type Vec3 } from './layout'

const unit = (v: Vec3): Vec3 => v.map((x) => x / Math.hypot(...v)) as Vec3

/** How far apart along the surface the creases are, on walks round one side of the brain. */
function widths(): number[] {
  const found: number[] = []
  for (let c = 0; c < 24; c++) {
    const a = (c / 24) * Math.PI
    let before: { fold: number; at: Vec3 } | null = null
    let since: number | null = null // the last crease crossed
    let gone = 0
    for (let k = 0; k <= 900; k++) {
      const t = (k / 900) * Math.PI
      const u = unit([0.75 * Math.sin(t), Math.cos(t) * Math.sin(a), Math.cos(t) * Math.cos(a)])
      if (u[0] < 0.12) continue // the cleft between the halves
      const at = cerebrum(u, false)
      const fold = foldAt(u)
      if (before) {
        gone += Math.hypot(at[0] - before.at[0], at[1] - before.at[1], at[2] - before.at[2])
        if (fold * before.fold < 0) {
          if (since !== null) found.push(gone - since)
          since = gone
        }
      }
      before = { fold, at }
    }
  }
  return found.sort((a, b) => a - b)
}

describe('the folds', () => {
  it('are about as wide as each other', () => {
    const w = widths()
    expect(w.length).toBeGreaterThan(200)
    const at = (share: number) => w[Math.floor(share * (w.length - 1))]
    // (A walk crosses most folds at a slant, so it finds them wider than they are.)
    expect(at(0.5)).toBeGreaterThan(FOLD)
    expect(at(0.5)).toBeLessThan(1.8 * FOLD)
    expect(at(0.1)).toBeGreaterThan(0.6 * FOLD) // no slivers
  })

  it('leave a crease along the middle and over the temporal lobes', () => {
    for (const z of [-0.6, -0.2, 0.2, 0.6]) expect(Math.abs(foldAt(unit([0.004, 0.8, z])))).toBeLessThan(0.1)
    for (const side of [-1, 1])
      for (const z of [-0.2, 0, 0.2]) {
        const y = lateralAt(z)
        const on = foldAt([side * Math.sqrt(1 - z * z - y * y), y, z])
        const [above, below] = [0.09, -0.09].map((d) => foldAt([side * Math.sqrt(1 - z * z - (y + d) ** 2), y + d, z]))
        expect(Math.abs(on)).toBeLessThan(0.35)
        expect(above * below).toBeLessThan(0) // a fold on each side of it
      }
  })

  it('are the same worked out over a grid as one spot at a time', () => {
    const n = 40
    const M = n + 3
    const at = (i: number) => Math.tan((((i - 1) / n) * 2 - 1) * (Math.PI / 4))
    const faces: [Vec3, Vec3, Vec3][] = [[[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]]]
    for (const [axis, t1, t2] of faces) {
      const points = new Float64Array(M * M * 3)
      const ways: Vec3[] = []
      for (let j = 0; j < M; j++)
        for (let i = 0; i < M; i++) {
          const u = unit([0, 1, 2].map((k) => axis[k] + at(i) * t1[k] + at(j) * t2[k]) as Vec3)
          ways.push(u)
          points.set(cerebrum(u, false), (j * M + i) * 3)
        }
      const grid = foldFace([axis, t1, t2], M, n, points)
      for (let k = 0; k < ways.length; k += 5) expect(Math.abs(grid[k] - foldAt(ways[k]))).toBeLessThan(0.01)
    }
  })

  it('are the same every time the app opens', async () => {
    const ways: Vec3[] = [[0.7, 0.5, 0.5], [-0.8, 0.1, -0.6], [0.5, -0.7, 0.2], [-0.4, 0.9, 0.1]]
    const now = ways.map((u) => foldAt(unit(u)))
    vi.resetModules()
    const again = await import('./folds')
    expect(again.foldAt).not.toBe(foldAt)
    expect(ways.map((u) => again.foldAt(unit(u)))).toEqual(now)
  })
})
