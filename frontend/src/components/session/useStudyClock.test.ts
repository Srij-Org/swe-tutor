// A session's study time counts while you use the page: two minutes without a touch and it stops,
// your next touch starts it again.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REPORT_EVERY_MS, useStudyClock } from './useStudyClock'

let reported: { url: string; seconds: number }[]
beforeEach(() => {
  vi.useFakeTimers()
  reported = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    reported.push({ url, seconds: JSON.parse(String(init.body)).seconds })
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const seconds = () => reported.reduce((n, r) => n + r.seconds, 0)
const minutes = async (n: number) => {
  for (let i = 0; i < n; i++) await act(() => vi.advanceTimersByTimeAsync(REPORT_EVERY_MS))
}

describe('the study clock', () => {
  it('stops two minutes after the last touch and starts again at the next', async () => {
    const { unmount } = renderHook(() => useStudyClock(7, true))
    await minutes(10) // the tab left open: only the first two minutes count
    expect(seconds()).toBeGreaterThanOrEqual(118)
    expect(seconds()).toBeLessThanOrEqual(120)
    expect(reported.every((r) => r.url === '/api/sessions/7/active')).toBe(true)

    window.dispatchEvent(new Event('wheel')) // back: a scroll starts it again
    await minutes(1)
    expect(seconds()).toBeGreaterThanOrEqual(178)
    unmount()
  })

  it('keeps counting while you keep using the page', async () => {
    renderHook(() => useStudyClock(7, true))
    for (let i = 0; i < 5; i++) {
      window.dispatchEvent(new Event('pointerdown'))
      await minutes(1)
    }
    expect(seconds()).toBeGreaterThanOrEqual(298)
  })

  it("doesn't count a finished session, and reports what's left on leaving", async () => {
    const { rerender, unmount } = renderHook(({ running }) => useStudyClock(7, running), { initialProps: { running: true } })
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    rerender({ running: false })
    await minutes(3)
    unmount()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(seconds()).toBeGreaterThanOrEqual(19)
    expect(seconds()).toBeLessThanOrEqual(20)
  })

  it('reports on demand, before the session ends', async () => {
    const { result } = renderHook(() => useStudyClock(7, true))
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    await act(() => result.current())
    expect(reported).toHaveLength(1)
    expect(reported[0].seconds).toBeGreaterThanOrEqual(29)
  })
})
