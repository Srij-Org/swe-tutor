// The brain fills the space a page gives it, never over the edge of it, and goes round itself to get anywhere.
import { describe, expect, it } from 'vitest'
import { fitIn, outline, projector, swing, type Room } from './fit'
import { SIDE_FROM, SIDE_LOOK, SIDE_SHAPE } from './framing'
import { cerebrum, type Vec3 } from './layout'

const width = (r: Room) => r.right - r.left
const height = (r: Room) => r.bottom - r.top

describe('fitting the brain in its space', () => {
  // The space beside Today's plan on a laptop, a larger one, a monitor and a big one; and a corner.
  const rooms: [string, number, Room][] = [
    ['a laptop', 900, { left: 216, top: 144, right: 890, bottom: 640 }],
    ['a larger laptop', 1117, { left: 216, top: 144, right: 1152, bottom: 860 }],
    ['a monitor', 1080, { left: 216, top: 144, right: 1344, bottom: 820 }],
    ['a big monitor', 1440, { left: 216, top: 144, right: 1984, bottom: 1180 }],
    ['a corner', 900, { left: 1304, top: 780, right: 1420, bottom: 876 }],
  ]
  it.each(rooms)('fills it on %s, and stays inside', (_, H, room) => {
    const o = outline(fitIn(room, H, SIDE_FROM, SIDE_LOOK), H)
    expect(o.left).toBeGreaterThan(room.left - 1)
    expect(o.right).toBeLessThan(room.right + 1)
    expect(o.top).toBeGreaterThan(room.top - 1)
    expect(o.bottom).toBeLessThan(room.bottom + 1)
    expect(Math.max(width(o) / width(room), height(o) / height(room))).toBeGreaterThan(0.99)
    expect(o.left + o.right).toBeCloseTo(room.left + room.right, 0) // in the middle of it
    expect(o.top + o.bottom).toBeCloseTo(room.top + room.bottom, 0)
  })

  it('says where a part of it lands on the window', () => {
    const [, H, room] = rooms[0]
    const at = projector(fitIn(room, H, SIDE_FROM, SIDE_LOOK), H)
    const [front, back, crown] = ([[0, 0, 1], [0, 0, -1], [0, 1, 0]] as Vec3[]).map((u) => at(cerebrum(u, false)))
    expect(front.x).toBeGreaterThan(back.x + 0.8 * width(room)) // its front faces the plan
    expect(crown.y).toBeLessThan(front.y)
  })

  it('keeps its shape at every size', () => {
    const shape = (r: Room) => width(r) / height(r)
    const [small, large] = [rooms[4], rooms[3]].map(([, H, room]) => shape(outline(fitIn(room, H, SIDE_FROM, SIDE_LOOK), H)))
    expect(small).toBeCloseTo(large, 5)
    expect(large).toBeCloseTo(SIDE_SHAPE, 1) // the shape of the space pages leave it
  })

  it('fits seen from any side (a session’s end turns it to what you learned)', () => {
    const room = { left: 400, top: 80, right: 1040, bottom: 420 }
    for (const from of [[1, 0.6, 0.2], [0.1, 0.3, 1], [-0.4, 1.2, -0.8]] as Vec3[]) {
      const o = outline(fitIn(room, 900, from, SIDE_LOOK), 900)
      expect(Math.min(o.left - room.left, room.right - o.right, o.top - room.top, room.bottom - o.bottom)).toBeGreaterThan(-1)
    }
  })
})

describe('the way round the brain', () => {
  const far = (v: Vec3) => Math.hypot(...v)

  it('starts and ends where it should', () => {
    const [a, b]: Vec3[] = [[-4, 1.4, 0.3], [2, 0.5, 3]]
    swing(a, b, 0).forEach((v, i) => expect(v).toBeCloseTo(a[i], 6))
    swing(a, b, 1).forEach((v, i) => expect(v).toBeCloseTo(b[i], 6))
  })

  it('never passes through it, even from one side to the other', () => {
    const [a, b]: Vec3[] = [[-5, 1.6, 0.4], [4, 1.2, 0.6]]
    for (let t = 0; t <= 1; t += 0.05) expect(far(swing(a, b, t))).toBeGreaterThan(Math.min(far(a), far(b)) - 1e-6)
  })

  it('goes the short way round, and closes in at an even pace', () => {
    const [a, b]: Vec3[] = [[-0.5, 0, -20], [0.5, 0, -5]]
    expect(Math.abs(swing(a, b, 0.5)[0])).toBeLessThan(1) // over the back, not round the front
    expect(swing(a, b, 0.5)[2]).toBeCloseTo(-10, 0) // half way in size between 20 and 5 is 10
  })
})
