// The brain's movements: each takes its time wherever it's going, the newest of a kind wins, and one may start another.
import { describe, expect, it, vi } from 'vitest'
import { Tweens } from './tweens'

const make = () => {
  const t = new Tweens()
  const seen: number[] = []
  /** Draw a frame at each of these times. */
  const draw = (...times: number[]) => times.forEach((now) => t.step(now))
  return { t, seen, draw, set: (v: number) => void seen.push(v) }
}

describe('the brain’s movements', () => {
  it('run from start to end over their time, from the first frame', () => {
    const { t, seen, draw, set } = make()
    t.start(100, set)
    draw(1000, 1025, 1050, 1099, 1100)
    expect(seen).toEqual([0, 0.25, 0.5, 0.99, 1])
    expect(t.running).toBe(false)
  })

  it('wait for a page that keeps the window busy, rather than skip the way there', () => {
    const { t, seen, draw, set } = make()
    t.start(500, set)
    draw(0, 16, 400) // nothing drawn for most of its time
    expect(seen.at(-1)).toBeLessThan(0.2)
    for (let now = 416; t.running; now += 16) draw(now)
    expect(seen.length).toBeGreaterThan(25)
  })

  it('start afresh after a rest, however long', () => {
    const { t, seen, draw, set } = make()
    t.start(40, () => {})
    draw(0, 40)
    t.start(100, set)
    draw(9000, 9020)
    expect(seen).toEqual([0, 0.2])
  })

  it('go straight to their end with Fewer animations on, or with no time to take', () => {
    const { t, seen, set } = make()
    const done = vi.fn()
    t.start(0, set, { done })
    t.still = true
    t.start(500, set, { done })
    expect(seen).toEqual([1, 1])
    expect(done).toHaveBeenCalledTimes(2)
    expect(t.running).toBe(false)
  })

  it('give way to a newer one of the same kind', () => {
    const { t, seen, draw, set } = make()
    const old = vi.fn()
    t.start(100, old, { key: 'camera' })
    draw(0, 40)
    expect(old).toHaveBeenLastCalledWith(0.4)
    t.start(100, set, { key: 'camera' })
    expect(t.has('camera')).toBe(true)
    draw(90)
    expect(old).toHaveBeenCalledTimes(2)
    expect(seen).toEqual([0.5])
  })

  it('can start another as they end, which then runs in full', () => {
    const { t, seen, draw, set } = make()
    t.start(40, () => {}, { done: () => t.start(100, set) })
    draw(0, 40)
    expect(seen).toEqual([]) // it has only just started
    expect(t.running).toBe(true)
    draw(90)
    expect(seen).toEqual([0.5])
  })

  it('can be finished early, all the way', () => {
    const { t, seen, set } = make()
    const done = vi.fn()
    t.start(500, set, { key: 'boot', done })
    t.finish('boot')
    expect(seen).toEqual([1])
    expect(done).toHaveBeenCalledTimes(1)
    expect(t.running).toBe(false)
  })
})
