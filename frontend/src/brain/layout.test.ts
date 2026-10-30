// The brain's geometry: every topic sits in its own track's lobe, just under the surface, kept apart
// from its neighbours, in the same place every time, and barely moved when a topic is added.
import { describe, expect, it } from 'vitest'
import { BRAIN_CENTRE, cerebrum, lobeOf, place, type BrainTopicRef, type Vec3 } from './layout'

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
