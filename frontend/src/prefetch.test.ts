// Pages' data is fetched when you point at a link to them, so they open with their content.
import { QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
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

/** Open a page that shows the topic, wait for all it asks for, and leave it again. */
async function openTopic() {
  const close = new QueryObserver(queryClient, { queryKey: ['topic', 'net-dns'], queryFn: () => api.get('/topics/net-dns') }).subscribe(() => {})
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0))
  close()
}

describe('prefetching pages', () => {
  it("fetches what a page shows first, under the page's own query keys", async () => {
    await prefetchPage('/topic/net-dns?from=map')
    expect(asked).toEqual(['/api/topics/net-dns'])
    expect(queryClient.getQueryData(['topic', 'net-dns'])).toEqual({})
    await prefetchPage('/topic/net-dns') // still fresh: not fetched again
    expect(asked).toHaveLength(1)
  })

  it('is shown as fetched when the page opens, and asked for again only if something has changed since', async () => {
    const [topic, focus] = ['/api/topics/net-dns', '/api/topics/net-dns/focus']
    vi.useFakeTimers({ toFake: ['Date'] })
    await prefetchPage('/topic/net-dns')
    await openTopic()
    expect(asked).toEqual([topic])
    vi.advanceTimersByTime(3000)
    await api.post('/topics/net-dns/focus')
    await openTopic()
    expect(asked).toEqual([topic, focus, topic])
    vi.advanceTimersByTime(500) // it may have been on its way as that was saved
    await openTopic()
    expect(asked).toEqual([topic, focus, topic, topic])
    vi.advanceTimersByTime(5000)
    await prefetchPage('/topic/net-dns')
    await openTopic()
    expect(asked).toEqual([topic, focus, topic, topic, topic])
    vi.advanceTimersByTime(11_000) // a while ago
    await openTopic()
    expect(asked).toHaveLength(6)
  })

  it('is asked for again by a page that opens while something is still being saved', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 }) // long after anything the other tests changed
    await prefetchPage('/topic/net-dns')
    await openTopic()
    expect(asked).toHaveLength(1)
    vi.advanceTimersByTime(3000)
    const answer = fetch
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => (init?.method === 'POST' ? new Promise(() => {}) : answer(url, init))))
    void api.post('/topics/net-dns/focus') // no reply yet
    await openTopic()
    expect(asked).toHaveLength(2)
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
