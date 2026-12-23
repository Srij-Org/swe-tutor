// The end of a session: the brain turns to what you learned as it gathers, then those topics light. (The brain itself
// needs WebGL, so a stand-in keeps what it was asked to do; e2e/session.spec.ts sees the flares.)
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IgniteBrain } from './IgniteBrain'

const did = vi.hoisted(() => [] as [string, ...unknown[]][])
vi.mock('./scene', () => ({
  BrainScene: class {
    live = true
    setFraming = (f: { facing?: string[] }, ms: number) => did.push(['faces', f.facing ?? 'side on', ms])
    ignite = (ids: string[], after: number, ms: number) => (did.push(['lights', ids, after, ms]), 350)
    boot = (ms: number) => did.push(['gathers', ms])
    dispose = () => did.push(['goes'])
  },
}))
vi.mock('./layout', () => ({ place: () => ({}) }))

const learned = ['lists', 'caches']

beforeEach(() => {
  did.length = 0
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ tracks: [], topics: [], edges: [] }), { headers: { 'Content-Type': 'application/json' } })))
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(900)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(340)
})
afterEach(() => document.documentElement.removeAttribute('data-calm'))

const open = (ids: string[]) => render(
  <QueryClientProvider client={new QueryClient()}>
    <IgniteBrain ids={ids} />
  </QueryClientProvider>,
)

describe('the end of a session', () => {
  it('gathers as it turns to what you learned, then lights each, in two and a half seconds', async () => {
    const page = open(learned)
    await waitFor(() => expect(did.length).toBeGreaterThan(3))
    expect(did).toEqual([
      ['faces', 'side on', 0],
      ['faces', learned, 900],
      ['lights', learned, 900, 1600],
      ['gathers', 900],
    ])
    page.unmount()
    expect(did.at(-1)).toEqual(['goes'])
  })

  it('is still, and faces them already, with Fewer animations', async () => {
    document.documentElement.toggleAttribute('data-calm', true)
    open(learned)
    await waitFor(() => expect(did.length).toBeGreaterThan(0))
    expect(did).toEqual([['faces', learned, 0]])
  })

  it('lights eight at most, however long the session', async () => {
    open(Array.from({ length: 12 }, (_, i) => `t${i}`))
    await waitFor(() => expect(did.length).toBeGreaterThan(3))
    expect(did[2][1]).toHaveLength(8)
  })
})
