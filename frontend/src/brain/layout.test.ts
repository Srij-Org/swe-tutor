// The brain's geometry: every topic sits in its own track's lobe, just under the surface, kept apart
// from its neighbours, in the same place every time, and barely moved when a topic is added.
import { describe, expect, it } from 'vitest'
import { fillHeat, heatField } from './cortex'
import { BRAIN_CENTRE, cerebrum, cerebrumNormal, lateralAt, lobeKey, lobeOf, place, seeded, sphereDir, struck, type BrainTopicRef, type Vec3 } from './layout'

const tracks = Array.from({ length: 18 }, (_, i) => ({ id: `t${i}`, order: i }))
const topics: BrainTopicRef[] = tracks.flatMap((t) => Array.from({ length: 12 }, (_, k) => ({ id: `${t.id}-topic-${k}`, track_id: t.id })))
const edges = [{ from: 't0-topic-0', to: 't0-topic-1', level: 1 }]

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

describe('placing topics in the brain', () => {
  const b = place(tracks, topics, edges)

  it('puts each track in its own lobe, neighbours facing each other across the fissure', () => {
    const lobes = new Set([...b.lobeOfTrack.values()].map((l) => `${l.side}:${l.lobe}`))
    expect(lobes.size).toBe(18)
    expect(b.lobeOfTrack.get('t0')?.side).toBe(-1)
    expect(b.lobeOfTrack.get('t1')?.side).toBe(1)
    expect(b.lobeOfTrack.get('t1')?.lobe).toBe(b.lobeOfTrack.get('t0')?.lobe)
  })

  it('keeps every topic inside its lobe, on its own half and clear of the fissure', () => {
    for (const p of b.placed) {
      expect(lobeOf(p.dir, p.side)).toBe(p.lobe)
      expect(p.dir[0] * p.side).toBeGreaterThan(0.1)
      // The fissure is about 0.04 either side of the midline (as a direction from the centre).
      const v = p.pos.map((x, i) => x - BRAIN_CENTRE[i])
      expect((v[0] / Math.hypot(...v)) * p.side).toBeGreaterThan(0.08)
    }
  })

  it('keeps the embers of a lobe apart', () => {
    for (const t of tracks) {
      const mine = b.placed.filter((p) => p.track === t.id)
      let closest = Infinity
      for (let i = 0; i < mine.length; i++) for (let j = i + 1; j < mine.length; j++) closest = Math.min(closest, dist(mine[i].pos, mine[j].pos))
      expect(closest).toBeGreaterThan(0.045)
    }
  })

  it('puts a topic in the same place every time, and barely moves the rest when one is added', () => {
    const again = place(tracks, topics, edges)
    for (const p of b.placed) expect(again.byId.get(p.id)?.pos).toEqual(p.pos)
    const more = place(tracks, [...topics, { id: 't3-added-later', track_id: 't3' }], edges)
    const moved = b.placed.filter((p) => dist(p.pos, more.byId.get(p.id)!.pos) > 0)
    expect(new Set(moved.map((p) => p.track))).toEqual(new Set(['t3'])) // only its own lobe shifts
    expect(Math.max(...moved.map((p) => dist(p.pos, more.byId.get(p.id)!.pos)))).toBeLessThan(0.15)
  })

  it('is one brain at a real brain’s proportions, its halves parted only by a narrow fissure', () => {
    const at = (u: Vec3) => cerebrum(u, false)
    const length = at([0, 0, 1])[2] - at([0, 0, -1])[2]
    const width = at([1, 0, 0])[0] - at([-1, 0, 0])[0]
    expect(width / length).toBeGreaterThan(0.78) // 140 mm wide to 167 long
    expect(width / length).toBeLessThan(0.9)
    // Over the crown, the midline dips only into the fissure, not between two separate domes.
    const crown = at([0.3, 0.95, 0].map((v, _, a) => v / Math.hypot(...a)) as Vec3)
    const fissure = at([0.02, 1, 0].map((v, _, a) => v / Math.hypot(...a)) as Vec3)
    expect(fissure[1]).toBeGreaterThan(crown[1] - 0.12)
    // Widest over the parietal lobes, behind the middle; narrower at the front.
    const half = (z: number) => at([Math.SQRT1_2, 0, z].map((v, _, a) => v / Math.hypot(...a)) as Vec3)[0]
    expect(half(-0.3)).toBeGreaterThan(half(0.6))
  })
})

describe('a subject with fewer tracks', () => {
  const made = (n: number, each = 9) => {
    const few = Array.from({ length: n }, (_, i) => ({ id: `t${i}`, order: i }))
    return place(few, few.flatMap((t) => Array.from({ length: each }, (_, k) => ({ id: `${t.id}-topic-${k}`, track_id: t.id }))), [])
  }
  /** How much of the brain is lit once every topic is learned and fresh, 0..1. */
  const finished = (b: ReturnType<typeof place>) => {
    const field = heatField(b.placed)
    return fillHeat(field, b.placed.map(() => 1), b.placed.map(() => 0), new Uint8Array(field.width * field.height * 4))
  }

  it('leaves software engineering, with a track for every lobe, exactly where it was', () => {
    // (From before subjects with few tracks were spread out.)
    const at = (b: ReturnType<typeof place>, id: string) => b.byId.get(id)!.dir.map((v) => Number(v.toFixed(4)))
    expect(at(place(tracks, topics, edges), 't0-topic-3')).toEqual([-0.5648, 0.1711, 0.8073])
    const full = made(19, 12) // one more track than there are lobes
    expect(at(full, 't0-topic-3')).toEqual([-0.522, 0.2388, 0.8188])
    expect(at(full, 't11-topic-7')).toEqual([0.6498, -0.6081, 0.4561])
    expect(at(full, 't17-topic-0')).toEqual([0.8627, -0.3195, -0.392])
  })

  it.each([2, 3, 7, 10, 11, 15])('covers the whole brain with %i, each with about its share of it', (n) => {
    const b = made(n)
    const rand = seeded(5)
    const share = new Map<string, number>()
    for (let i = 0; i < 6000; i++) {
      const key = lobeKey(b.lobeAt(sphereDir(rand)))
      share.set(key, (share.get(key) ?? 0) + 1 / 6000)
    }
    expect([...share.keys()].sort()).toEqual([...b.lobeOfTrack.values()].map(lobeKey).sort()) // no lobe is left without a track
    for (const s of share.values()) {
      expect(s).toBeGreaterThan(0.5 / n)
      expect(s).toBeLessThan(1.8 / n)
    }
    for (const p of b.placed) {
      expect(lobeKey(b.lobeAt(p.dir))).toBe(lobeKey(p))
      expect(p.dir[0] * p.side).toBeGreaterThan(0.1)
    }
  })

  it('lights as much of the brain as software engineering does when it’s finished', () => {
    const full = finished(made(18, 12))
    expect(full).toBeGreaterThan(0.8)
    expect(finished(made(10))).toBeGreaterThan(0.93 * full) // mathematics
    expect(finished(made(11))).toBeGreaterThan(0.93 * full) // psychology
  })
})

describe('the temporal lobes', () => {
  const at = (u: Vec3) => cerebrum(u.map((v) => v / Math.hypot(...u)) as Vec3, false)
  const lowest = (z: [number, number], side = 1) => {
    let low = Infinity
    for (let a = 0.2; a < 1.5; a += 0.02) for (let f = -1.4; f < 1.4; f += 0.02) {
      const p = at([side * Math.cos(a), -Math.sin(a), f])
      if (p[2] > z[0] && p[2] < z[1]) low = Math.min(low, p[1])
    }
    return low
  }

  it('hang below the rest at the sides, and rise slowly behind', () => {
    const front = lowest([0.55, 0.75])
    const lobe = lowest([-0.1, 0.3])
    const behind = lowest([-0.55, -0.45])
    expect(lobe).toBeLessThan(front - 0.2)
    expect(behind).toBeGreaterThan(lobe + 0.05)
    expect(behind).toBeLessThan(front - 0.1) // a slope up to the back, not a stalk
    expect(lowest([-0.1, 0.3], -1)).toBeCloseTo(lobe, 5)
  })

  it('have the lateral fissure along their top, dipping round the front of them', () => {
    expect(lateralAt(-0.2)).toBeGreaterThan(lateralAt(0.2))
    expect(lateralAt(0.3) - lateralAt(0.5)).toBeGreaterThan(2 * (lateralAt(0) - lateralAt(0.2)))
  })
})

describe('what you are pointing at', () => {
  const b = place(tracks, topics, edges)
  const eye: Vec3 = [3.6, 1.2, 1.9]
  const toward = (p: Vec3): Vec3 => {
    const w: Vec3 = [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]]
    return w.map((v) => v / Math.hypot(...w)) as Vec3
  }

  it('is the part of the brain in front, not what is behind it', () => {
    let front = 0
    for (const p of b.placed) {
      const s = cerebrum(p.dir, false)
      const n = cerebrumNormal(p.dir)
      const w = toward(s)
      const hit = struck(eye, w)!
      expect(hit).not.toBeNull()
      // Never farther off than the topic it was aimed at, and at the topic itself when that is what's in front.
      const off = dist(eye, s) - dist(eye, cerebrum(hit, false))
      expect(off).toBeGreaterThan(-0.03)
      if (n[0] * w[0] + n[1] * w[1] + n[2] * w[2] > 0.2) expect(off).toBeGreaterThan(0) // it's round the back
      else if (off < 0.03) {
        expect(dist(hit, p.dir)).toBeLessThan(0.06)
        front++
      }
    }
    expect(front).toBeGreaterThan(60)
  })

  it('is nothing off the brain', () => {
    expect(struck(eye, toward([0, 2.4, 0]))).toBeNull()
    expect(struck(eye, [0, 1, 0])).toBeNull()
    expect(struck(eye, [0.8, 0.3, 0.52])).toBeNull() // straight away from it
  })
})

describe('codebases in the brain', () => {
  // The real tracks' shape: the codebase track among the curriculum's, then two repos.
  const curriculum = Array.from({ length: 18 }, (_, i) => ({ id: i === 17 ? 'codebase' : `t${i}`, order: i }))
  const repos = [{ id: 'repo-tinyshop', order: 1000 }, { id: 'repo-billing', order: 1000 }]
  const mine = (track: string, n: number) => Array.from({ length: n }, (_, k) => ({ id: `${track}-${k}`, track_id: track }))
  const all = [...curriculum.flatMap((t) => mine(t.id, 8)), ...mine('repo-tinyshop', 6), ...mine('repo-billing', 6)]
  const b = place([...curriculum, ...repos], all, [])

  it('share the Codebases region instead of landing on top of another track', () => {
    const region = b.lobeOfTrack.get('codebase')
    expect(b.lobeOfTrack.get('repo-tinyshop')).toEqual(region)
    expect(b.lobeOfTrack.get('repo-billing')).toEqual(region)
    const lobes = new Set(curriculum.map((t) => JSON.stringify(b.lobeOfTrack.get(t.id))))
    expect(lobes.size).toBe(18) // every curriculum track keeps a lobe of its own
    for (const p of b.placed.filter((p) => p.track.startsWith('repo-'))) expect(lobeOf(p.dir, p.side)).toBe(region!.lobe)
  })

  it('gather each repo round a spot of its own', () => {
    const centre = (track: string) => {
      const ps = b.placed.filter((p) => p.track === track)
      return ps.reduce((c, p) => c.map((x, i) => x + p.dir[i] / ps.length) as Vec3, [0, 0, 0] as Vec3)
    }
    const spread = (track: string) => {
      const c = centre(track)
      return Math.max(...b.placed.filter((p) => p.track === track).map((p) => dist(p.dir, c)))
    }
    expect(dist(centre('repo-tinyshop'), centre('repo-billing'))).toBeGreaterThan(0.05)
    expect(spread('repo-tinyshop')).toBeLessThan(0.45)
  })

  it('leave every curriculum topic where it was when a repo is added', () => {
    const before = place(curriculum, all.filter((t) => !t.track_id.startsWith('repo-')), [])
    for (const p of before.placed.filter((p) => p.track !== 'codebase')) expect(b.byId.get(p.id)?.pos).toEqual(p.pos)
  })
})

describe('interview technique in the brain', () => {
  // The real shape: the distributed systems track among the curriculum's, then interview technique.
  const curriculum = Array.from({ length: 18 }, (_, i) => ({ id: i === 10 ? 'distributed' : `t${i}`, order: i }))
  const mine = (track: string, n: number) => Array.from({ length: n }, (_, k) => ({ id: `${track}-${k}`, track_id: track }))
  const base = curriculum.flatMap((t) => mine(t.id, 8))
  const b = place([...curriculum, { id: 'interviewing', order: 19 }], [...base, ...mine('interviewing', 9)], [])

  it('shares the system design lobe instead of taking one of its own', () => {
    const region = b.lobeOfTrack.get('distributed')
    expect(b.lobeOfTrack.get('interviewing')).toEqual(region)
    for (const p of b.placed.filter((p) => p.track === 'interviewing')) expect(lobeOf(p.dir, p.side)).toBe(region!.lobe)
  })

  it('leaves every other track where it was', () => {
    const before = place(curriculum, base, [])
    for (const t of curriculum) expect(b.lobeOfTrack.get(t.id)).toEqual(before.lobeOfTrack.get(t.id))
    for (const p of before.placed.filter((p) => p.track !== 'distributed')) expect(b.byId.get(p.id)?.pos).toEqual(p.pos)
  })
})

describe('machine learning in the brain', () => {
  const curriculum = Array.from({ length: 18 }, (_, i) => ({ id: i === 12 ? 'mlops' : `t${i}`, order: i }))
  const mine = (track: string, n: number) => Array.from({ length: n }, (_, k) => ({ id: `${track}-${k}`, track_id: track }))
  const base = curriculum.flatMap((t) => mine(t.id, 8))
  const b = place([...curriculum, { id: 'ml', order: 20 }], [...base, ...mine('ml', 6)], [])

  it('shares the MLOps lobe instead of taking one of its own', () => {
    const region = b.lobeOfTrack.get('mlops')
    expect(b.lobeOfTrack.get('ml')).toEqual(region)
    for (const p of b.placed.filter((p) => p.track === 'ml')) expect(lobeOf(p.dir, p.side)).toBe(region!.lobe)
  })

  it('leaves every other track where it was', () => {
    const before = place(curriculum, base, [])
    for (const t of curriculum) expect(b.lobeOfTrack.get(t.id)).toEqual(before.lobeOfTrack.get(t.id))
    for (const p of before.placed.filter((p) => p.track !== 'mlops')) expect(b.byId.get(p.id)?.pos).toEqual(p.pos)
  })
})
