// The cortex as a surface (for the fire looks): one closed sheet with its creases pressed in, and the
// learner's heat laid over it from the topics near each spot.
import { describe, expect, it } from 'vitest'
import { RELIEF, cortexMesh, fillHeat, fillSpot, heatField, pillow, spotOn, texelAt, texelDir } from './cortex'
import { foldAt } from './folds'
import { BRAIN_CENTRE, cerebrum, lobeKey, place, type BrainTopicRef, type Vec3 } from './layout'

const C = BRAIN_CENTRE
const from = (a: Float32Array, i: number): Vec3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]
const out = (p: Vec3): Vec3 => [p[0] - C[0], p[1] - C[1], p[2] - C[2]]
const unit = (v: Vec3): Vec3 => v.map((x) => x / Math.hypot(...v)) as Vec3
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

describe('the cortex as a surface', () => {
  it('is one closed sheet facing outward', () => {
    const n = 24
    const c = cortexMesh(n)
    expect(c.fold.length).toBe(6 * (n + 1) ** 2)
    expect(c.index.length).toBe(6 * n * n * 6)
    for (const a of [c.position, c.normal, c.grad, c.fold, c.rift]) expect(a.every(Number.isFinite)).toBe(true)
    for (let t = 0; t < c.index.length; t += 3) {
      const [p, q, r] = [0, 1, 2].map((k) => from(c.position, c.index[t + k]))
      const e1 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
      const e2 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]]
      const face: Vec3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]]
      expect(dot(face, out(p))).toBeGreaterThan(0)
    }
    for (let v = 0; v < c.fold.length; v++) {
      const nrm = from(c.normal, v)
      expect(Math.hypot(...nrm)).toBeCloseTo(1, 5)
      expect(dot(nrm, out(from(c.position, v)))).toBeGreaterThan(0)
    }
    expect(cortexMesh(n)).toBe(c) // built once
  })

  it('presses its creases in below the tops of its folds', () => {
    const c = cortexMesh(24)
    let creases = 0
    let tops = 0
    for (let v = 0; v < c.fold.length; v++) {
      const p = out(from(c.position, v))
      const shape = out(cerebrum(unit(p), false))
      // A crease sits `RELIEF` under the brain's overall shape; the top of a fold lies on it.
      expect(Math.hypot(...shape) - Math.hypot(...p)).toBeCloseTo(RELIEF * (1 - pillow(c.fold[v])), 5)
      if (Math.abs(c.fold[v]) < 0.02) creases++
      if (Math.abs(c.fold[v]) > 0.95) tops++
    }
    expect(creases).toBeGreaterThan(20)
    expect(tops).toBeGreaterThan(200)
  })

  it('knows which way each fold climbs', () => {
    const c = cortexMesh(96)
    let checked = 0
    let uphill = 0
    for (let v = 0; v < c.fold.length; v += 7) {
      const g = from(c.grad, v)
      const steep = Math.hypot(...g)
      expect(Math.abs(dot(g, from(c.normal, v)))).toBeLessThan(1e-4 * (1 + steep)) // along the surface
      const p = from(c.position, v)
      if (steep < 2 || Math.abs(unit(out(p))[0]) < 0.06) continue // flat spots, and the crease down the middle
      const step = 0.004 / steep
      const there = foldAt(unit(out([p[0] + g[0] * step, p[1] + g[1] * step, p[2] + g[2] * step])))
      checked++
      if (there > c.fold[v]) uphill++
    }
    expect(checked).toBeGreaterThan(4000)
    expect(uphill / checked).toBeGreaterThan(0.97)
  })

  it('marks points along its creases, pressed in with them', () => {
    const c = cortexMesh(96)
    const count = c.seams.length / 6
    expect(count).toBeGreaterThan(2000)
    let on = 0
    for (let s = 0; s < c.seams.length; s += 6) {
      const p = out([c.seams[s], c.seams[s + 1], c.seams[s + 2]])
      if (Math.abs(foldAt(unit(p))) < 0.1) on++ // (a thirtieth of a fold's width off it, at most)
      expect(Math.hypot(...out(cerebrum(unit(p), false))) - Math.hypot(...p)).toBeCloseTo(RELIEF, 2)
    }
    expect(on / count).toBeGreaterThan(0.97) // (a few fall where a crease ends, and the fold turns over in one step)
  })
})

describe('heat on the cortex', () => {
  const tracks = Array.from({ length: 18 }, (_, i) => ({ id: `t${i}`, order: i }))
  const topics: BrainTopicRef[] = tracks.flatMap((t) => Array.from({ length: 12 }, (_, k) => ({ id: `${t.id}-topic-${k}`, track_id: t.id })))
  const brain = place(tracks, topics, [])
  const field = heatField(brain.placed)
  const none = brain.placed.map(() => 0)
  const map = (heat: number[], cooling: number[] = none) => {
    const bytes = new Uint8Array(field.width * field.height * 4)
    const mean = fillHeat(field, heat, cooling, bytes)
    return { mean, at: (u: Vec3) => bytes[texelAt(field, u) * 4] / 255, cooling: (u: Vec3) => bytes[texelAt(field, u) * 4 + 1] / 255 }
  }

  it('reads the map the way it was written', () => {
    for (const [i, j] of [[0, 0], [95, 47], [48, 24], [17, 5]]) expect(texelAt(field, texelDir(i, j, field.width, field.height))).toBe(j * field.width + i)
    expect(heatField(brain.placed)).toBe(field) // worked out once for a brain
  })

  it('is cold where nothing is known', () => {
    const m = map(none)
    expect(m.mean).toBe(0)
    for (const p of brain.placed) expect(m.at(p.dir)).toBe(0)
  })

  it('brings one region forward and lets the rest go dark, whatever the heat does meanwhile', () => {
    const bytes = new Uint8Array(field.width * field.height * 4)
    const all = brain.placed.map(() => 1)
    const [none, t4] = [spotOn(field, null), spotOn(field, (u) => lobeKey(brain.lobeAt(u)) === lobeKey(brain.lobeOfTrack.get('t4')!))]
    /** How the middle topic of a track is lit, -1 to 1. (One right at its lobe's edge can fall in a texel that's mostly the next one's.) */
    const lit = (track: string) => brain.placed.filter((p) => p.track === track).map((p) => bytes[texelAt(field, p.dir) * 4 + 2] / 127.5 - 1).sort((a, b) => a - b)[6]
    fillSpot(none, none, 1, bytes)
    expect([lit('t4'), lit('t9')].map((v) => Math.round(v * 20) / 20)).toEqual([0, 0])
    fillSpot(none, t4, 0.5, bytes) // on its way
    expect([lit('t4'), lit('t9')].map((v) => Math.round(v * 20) / 20)).toEqual([0.5, -0.5])
    fillSpot(none, t4, 1, bytes)
    fillHeat(field, all, all, bytes) // new heat leaves it be
    expect([lit('t4'), lit('t9')]).toEqual([1, -1])
  })

  it('warms the cortex round a learned topic, on its own half only', () => {
    const one = brain.placed[40]
    const m = map(brain.placed.map((p) => (p === one ? 1 : 0)))
    expect(m.at(one.dir)).toBeGreaterThan(0.35)
    expect(m.at([-one.dir[0], one.dir[1], one.dir[2]])).toBe(0) // the same spot on the other hemisphere
    const far = brain.placed.filter((p) => p.side === one.side && dot(p.dir, one.dir) < 0.2)
    expect(far.length).toBeGreaterThan(10)
    for (const p of far) expect(m.at(p.dir)).toBeLessThan(0.1)
  })

  it('reads hotter the more is known, and hot all over when everything is', () => {
    const track = brain.placed.map((p) => (p.track === 't4' ? 0.5 : 0))
    const whole = brain.placed.map((p) => (p.track === 't4' ? 1 : 0))
    const mine = brain.placed.filter((p) => p.track === 't4')
    const half = map(track)
    const full = map(whole)
    for (const p of mine) {
      expect(half.at(p.dir)).toBeGreaterThan(0.3)
      expect(full.at(p.dir)).toBeGreaterThan(half.at(p.dir))
    }
    expect(full.mean).toBeGreaterThan(half.mean)
    const all = map(brain.placed.map(() => 1))
    for (const p of brain.placed) expect(all.at(p.dir)).toBeGreaterThan(0.9)
    expect(all.mean).toBeGreaterThan(0.9)
  })

  it('marks where what is known is cooling', () => {
    // Two tracks that face each other across the fissure: one due for review, one fresh.
    const heat = brain.placed.map((p) => (p.track === 't4' || p.track === 't5' ? 0.6 : 0))
    const m = map(heat, brain.placed.map((p) => (p.track === 't4' ? 1 : 0)))
    for (const p of brain.placed.filter((p) => p.track === 't4')) expect(m.cooling(p.dir)).toBeGreaterThan(0.9)
    for (const p of brain.placed.filter((p) => p.track === 't5')) expect(m.cooling(p.dir)).toBe(0)
  })
})
