// Pages' data is fetched when you point at a link to them, so they open with their content.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prefetchOnIntent, prefetchPage } from './prefetch'
import { queryClient } from './queryClient'

let asked: string[]
beforeEach(() => {
  asked = []
  queryClient.clear()
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(url)
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
  }))
})
afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('prefetching pages', () => {
  it("fetches what a page shows first, under the page's own query keys", async () => {
    await prefetchPage('/topic/net-dns?from=map')
    expect(asked).toEqual(['/api/topics/net-dns'])
    expect(queryClient.getQueryData(['topic', 'net-dns'])).toEqual({})
    await prefetchPage('/topic/net-dns') // still fresh: not fetched again
    expect(asked).toHaveLength(1)
  })

  it('leaves sessions alone (asking for the current step starts its clock)', () => {
    expect(prefetchPage('/session/12')).toBeUndefined()
    expect(asked).toEqual([])
  })

  it('fetches when the pointer rests on a link, not when it sweeps past', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<a href="/stats"><span>Stats</span></a><a href="https://example.com">Away</a>'
    const stop = prefetchOnIntent()
    const [stats, away] = document.querySelectorAll('a')
    stats.firstElementChild!.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    away.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) // moved on: cancelled
    vi.advanceTimersByTime(100)
    expect(asked).toEqual([])
    stats.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    vi.advanceTimersByTime(100)
    expect(asked).toEqual(['/api/stats'])
    stop()
  })
})
