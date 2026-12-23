// How long each kind of wait usually takes here: the middle one of the last 20, in words.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inWords, noteWait, timed, usualWait } from './waits'

afterEach(() => vi.useRealTimers())

describe('what a wait usually comes to', () => {
  it('is a guess, or nothing, until there have been three', () => {
    expect(usualWait('mark:short')).toBeUndefined()
    noteWait('mark:short', 4000)
    noteWait('mark:short', 5000)
    expect([usualWait('mark:short'), usualWait('mark:short', 30)]).toEqual([undefined, 30])
    noteWait('mark:short', 60_000)
    expect(usualWait('mark:short', 30)).toBe(5) // one slow one doesn't move it
    expect(usualWait('mark:design')).toBeUndefined() // each kind its own
  })

  it('goes by the last 20', () => {
    for (let i = 0; i < 20; i++) noteWait('mark:short', 60_000)
    for (let i = 0; i < 11; i++) noteWait('mark:short', 5000)
    expect(usualWait('mark:short')).toBe(5)
  })

  it('times what works, and not what fails', async () => {
    vi.useFakeTimers()
    const find = async (end: () => string) => {
      const found = timed('find', () => new Promise<string>((ok, no) => setTimeout(() => { try { ok(end()) } catch (e) { no(e) } }, 7000))).catch((e: Error) => e.message)
      await vi.advanceTimersByTimeAsync(7000)
      return found
    }
    for (let i = 0; i < 3; i++) expect(await find(() => { throw new Error('Busy') })).toBe('Busy')
    expect(usualWait('find')).toBeUndefined()
    for (let i = 0; i < 3; i++) expect(await find(() => 'found')).toBe('found')
    expect(usualWait('find')).toBe(7)
  })

  it('leaves out what was there already: that says nothing of the next one that has to be written', () => {
    for (const took of [9000, 40, 12_000, 80, 10_000, 60, 999]) noteWait('next-step', took)
    expect(usualWait('next-step')).toBe(10)
  })

  it('starts again from nothing if what was kept makes no sense', () => {
    localStorage.setItem('tutor.waits', '{"mark:short": "long"')
    expect(usualWait('mark:short', 8)).toBe(8)
    localStorage.setItem('tutor.waits', '{"mark:short": "long"}')
    expect(usualWait('mark:short', 8)).toBe(8)
    noteWait('mark:short', 1000)
    expect(usualWait('mark:short', 8)).toBe(8)
  })
})

it('is said in round numbers, and not at all when there is nothing to wait for', () => {
  expect([1, 2.4, 3.4, 8.2, 13, 28, 48].map(inWords)).toEqual(['', '', '3 seconds', '8 seconds', '15 seconds', '30 seconds', '50 seconds'])
  expect([55, 80, 95, 200].map(inWords)).toEqual(['a minute', 'a minute', '2 minutes', '3 minutes'])
})
