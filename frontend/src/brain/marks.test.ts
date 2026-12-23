// Which topics can be seen on the brain, and which one a click means: the nearest you can see, never one the brain hides.
import { describe, expect, it } from 'vitest'
import { eyeFrom } from './fit'
import { onHalf, SIDE_FROM, SIDE_LOOK, type Half } from './framing'
import { cerebrum, cerebrumNormal, place, struck, type BrainTopicRef, type Vec3 } from './layout'
import { facing, inView, leads, leadTo, nearestMark, waysToSee, type Mark } from './marks'

const mark = (x: number, y: number, lit = true): Mark => ({ x, y, lit })
const all = () => true

describe('the topic under the pointer', () => {
  it('is the nearest within reach', () => {
    const marks = [mark(100, 100), mark(108, 100), mark(300, 100)]
    expect(nearestMark(marks, 107, 101, 14, all)).toBe(1)
    expect(nearestMark(marks, 101, 101, 14, all)).toBe(0)
    expect(nearestMark(marks, 200, 100, 14, all)).toBe(-1)
    expect(nearestMark([], 0, 0, 14, all)).toBe(-1)
  })

  it('is never one you can’t see, however close', () => {
    expect(nearestMark([mark(100, 100), mark(110, 100)], 101, 100, 14, (i) => i !== 0)).toBe(1)
    expect(nearestMark([mark(100, 100)], 100, 100, 14, () => false)).toBe(-1)
  })

  it('is the one you’ve begun when a speck beside it is only just nearer', () => {
    const marks = [mark(100, 100, false), mark(110, 100)]
    expect(nearestMark(marks, 104.5, 100, 14, all)).toBe(1)
    expect(nearestMark(marks, 101, 100, 14, all)).toBe(0)
  })
})

describe('what can be seen of the brain', () => {
  const unit = (v: Vec3): Vec3 => v.map((x) => x / Math.hypot(...v)) as Vec3
  const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  const spot = (u: Vec3) => ({ at: cerebrum(unit(u), false), out: cerebrumNormal(unit(u)) })
  const sees = (eye: Vec3, u: Vec3) => {
    const { at, out } = spot(u)
    return inView(eye, at, out)
  }

  it('is the side facing you, not the far side', () => {
    expect(sees([-5, 1, 0], [-0.9, 0.3, 0.2])).toBe(true)
    expect(sees([5, 1, 0], [-0.9, 0.3, 0.2])).toBe(false)
    expect(sees([0, 5, 0.2], [0.3, 0.9, 0.1])).toBe(true)
    expect(sees([0, -5, 0.2], [0.3, 0.9, 0.1])).toBe(false)
  })

  it('leaves out what faces you from behind another part of the brain', () => {
    // The front of a temporal lobe, looked at from in front and a little above: the frontal lobe is in the way.
    const tip: Vec3 = [0.5, -0.4, 0.6]
    const { at, out } = spot(tip)
    const eye: Vec3 = [0.5, 1.1, 5.2]
    const way = unit([eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]])
    expect(out[0] * way[0] + out[1] * way[1] + out[2] * way[2]).toBeGreaterThan(0.9) // it does face that way
    expect(sees(eye, tip)).toBe(false)
    expect(sees([2.5, -2.2, 4.2], tip)).toBe(true) // from below, it's in the clear
  })

  it('gives a label a topic you can see to end on, or else the brain’s edge below it', () => {
    const eye = eyeFrom(SIDE_FROM, SIDE_LOOK) // Today's: from the left, a little above
    const [near, far, farther]: Vec3[] = [unit([-0.9, 0.3, 0.2]), unit([0.9, 0.2, 0.3]), unit([0.8, 0.1, -0.5])]
    expect(leadTo(eye, [near, far])).toEqual({ n: 0, at: cerebrum(near, false) })
    expect(leadTo(eye, [far, near])).toEqual({ n: 1, at: cerebrum(near, false) }) // the best you can see

    // One right on the brain's rim shows, but faintly, and is gone as soon as the brain turns a little.
    const rim = unit([0.12, 0.95, 0.1])
    expect(sees(eye, rim)).toBe(true)
    expect(leadTo(eye, [rim, near]).n).toBe(1)

    const { n, at } = leadTo(eye, [far, farther])
    expect(n).toBe(-1)
    // The same way round as the first, and right at the edge: the brain is there, and nowhere under it.
    const round = (p: Vec3) => Math.atan2(p[2] - eye[2], p[0] - eye[0])
    expect(round(at)).toBeCloseTo(round(cerebrum(far, false)), 3)
    const meets = (p: Vec3) => !!struck(eye, unit(p.map((x, k) => x - eye[k]) as Vec3))
    expect(meets([at[0], at[1] + 0.03, at[2]])).toBe(true)
    for (const below of [0.05, 0.2, 0.5]) expect(meets([at[0], at[1] - below, at[2]])).toBe(false)
  })

  it('is one half of it or the other: how many labels can end on a topic of theirs goes by which', () => {
    const [left, right]: Vec3[] = [unit([-0.9, 0.3, 0.2]), unit([0.9, 0.2, 0.3])]
    const from = (half: Half, labels: Vec3[][]) => leads(eyeFrom(onHalf(half, SIDE_FROM), SIDE_LOOK), labels)
    const labels = [[right], [right, right], [right, left], [left], []]
    expect([from('left', labels), from('right', labels)]).toEqual([2, 3])
    expect(from('left', [])).toBe(0)
  })

  it('has somewhere to look at every topic from, as near as can be to where you’d like', () => {
    const tracks = Array.from({ length: 18 }, (_, i) => ({ id: `t${i}`, order: i }))
    const topics: BrainTopicRef[] = tracks.flatMap((t) => Array.from({ length: 14 }, (_, k) => ({ id: `${t.id}-topic-${k}`, track_id: t.id })))
    const from = unit([0.5, 0.3, 1]) // in front, a little above
    let straight = 0
    for (const p of place(tracks, topics, []).placed) {
      const { at, out } = spot(p.dir)
      const ways = waysToSee(from, out)
      for (const w of ways) expect(Math.hypot(...w)).toBeCloseTo(1, 5)
      const n = ways.findIndex((w) => inView([at[0] + w[0] * 3, at[1] + w[1] * 3, at[2] + w[2] * 3], at, out))
      expect(n, `${p.id} can't be seen from anywhere`).toBeGreaterThanOrEqual(0)
      if (n === 0) {
        expect(dist(ways[0], from)).toBeLessThan(1e-9)
        straight++
      }
    }
    expect(straight).toBeGreaterThan(50)
    expect(straight).toBeLessThan(200)
  })
})

describe('turning to what you learned', () => {
  const unit = (v: Vec3): Vec3 => v.map((x) => x / Math.hypot(...v)) as Vec3
  const spot = (u: Vec3) => ({ at: cerebrum(unit(u), false), out: cerebrumNormal(unit(u)) })
  const eyeAt = (from: Vec3) => eyeFrom(from, SIDE_LOOK)
  const turn = (us: Vec3[]) => {
    const spots = us.map(spot)
    const eye = eyeAt(facing(spots, SIDE_FROM, eyeAt))
    return { eye, seen: spots.map(({ at, out }) => inView(eye, at, out, 0.3)) }
  }

  it('shows topics on the far side as well as the near', () => {
    expect(turn([[-0.9, 0.3, 0.2]]).seen).toEqual([true])
    expect(turn([[0.9, 0.3, 0.2]]).seen).toEqual([true])
    expect(turn([[0.7, 0.4, 0.5], [-0.7, 0.4, 0.5]]).seen).toEqual([true, true]) // either half, from in front
  })

  it('shows as many as it can when they can’t all be seen at once', () => {
    const { seen } = turn([[-0.9, 0.1, -0.3], [-0.8, 0.3, 0.1], [-0.9, -0.1, 0.4], [0.95, -0.2, -0.1]])
    expect(seen).toEqual([true, true, true, false])
  })

  it('hardly turns when it needn’t, and stays put for nothing', () => {
    const { eye } = turn([[-0.95, 0.25, 0.1]])
    expect(eye[0]).toBeLessThan(-3.5) // still from the left
    expect(facing([], SIDE_FROM, eyeAt)).toEqual(unit(SIDE_FROM))
  })
})
