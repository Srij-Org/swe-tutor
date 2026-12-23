// Where the brain sits on each page: in the space Today leaves it, and elsewhere in a corner clear of the text.
import { describe, expect, it } from 'vitest'
import { framingFor } from './framing'
import type { Room } from './fit'

const roomOf = (path: string, W: number, H: number, room: Room | null = null) => {
  const { framing, opacity } = framingFor(path, W, H, room)
  if (framing.mode !== 'side') throw new Error('not a side view')
  return { ...framing.room, opacity }
}
/** Where a page's text ends on the right: its column is centred between the rail (176) and the scrollbar (8), and has
 * 24 px of padding. */
const textEnds = (W: number, column: number) => 176 + (W - 176 - 8 + column) / 2 - 24

describe('the brain’s place', () => {
  it('is the space the page leaves it, on Today and Progress', () => {
    const room = { left: 190, top: 88, right: 880, bottom: 610 }
    for (const path of ['/', '/progress']) expect(roomOf(path, 1440, 900, room)).toEqual({ ...room, opacity: 1 })
  })

  it('is the corner there too when the page has no space for it (it didn’t load)', () => {
    expect(roomOf('/', 1440, 900)).toEqual(roomOf('/plan', 1440, 900))
  })

  it('is behind the plan, dim, on a narrow window', () => {
    const { left, right, opacity } = roomOf('/', 900, 800)
    expect([left > 0, right < 900, opacity < 0.5]).toEqual([true, true, true])
  })

  it.each([1366, 1440, 1728, 1920, 2560])('is a corner clear of the text everywhere else, %i px wide', (W) => {
    for (const path of ['/plan', '/topic/py-strings', '/interviews/2', '/practice/library']) {
      const r = roomOf(path, W, 900)
      expect(r.opacity).toBeGreaterThan(0)
      expect(r.left).toBeGreaterThan(textEnds(W, 1024) + 10)
      expect(r.right).toBeLessThan(W - 8)
      expect(r.bottom).toBeLessThan(900)
    }
  })

  it('is the same corner from page to page, larger beside an application', () => {
    expect(roomOf('/plan', 1920, 1080)).toEqual(roomOf('/topic/py-strings', 1920, 1080))
    const [plan, application] = ['/plan', '/interviews/2'].map((p) => roomOf(p, 1920, 1080))
    expect(application.right - application.left).toBeGreaterThan(1.5 * (plan.right - plan.left))
  })

  it('isn’t shown where there is no room beside the page', () => {
    expect(roomOf('/plan', 1280, 800).opacity).toBe(0)
    expect(roomOf('/map', 1920, 1080).opacity).toBe(0) // the flat graph takes the window
    // Memory and calibration has charts side by side, so its text runs wider.
    expect(roomOf('/progress/memory', 1440, 900).opacity).toBe(0)
    const { left, opacity } = roomOf('/progress/memory', 1920, 1080)
    expect(opacity).toBeGreaterThan(0)
    expect(left).toBeGreaterThan(textEnds(1920, 1152))
  })
})
