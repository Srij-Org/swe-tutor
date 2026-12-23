// The half of the brain you're shown: the one most of Today's labels are about, from the start-up on, and the same one on
// every page. The brain itself needs WebGL, so a stand-in says which half has more of them, and takes down where it's sent.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainData, BrainTopic, Today } from '../api'
import { json } from '../test/fakeServer'
import type { BrainRoom } from './BrainRoom'
import type { BrainStage } from './BrainStage'
import { GLIDE_MS, type Half } from './framing'
import type { Framing } from './scene'

/** Each place the brain was sent, and how long it was given to get there. */
const sent = vi.hoisted(() => [] as { mode: string; half?: string; ms?: number; booted: boolean }[])

vi.mock('./stage', async (original) => ({ ...(await original<typeof import('./stage')>()), useBrainDrawable: () => true }))
vi.mock('./scene', () => ({
  BrainScene: class {
    resting = {}
    booted = false
    setFraming = (f: Framing, ms?: number) => sent.push({ mode: f.mode, half: f.half, ms, booted: this.booted })
    // (Topics are named for the half they're on.)
    halfOf = (labels: string[][], now: Half): Half => {
      const on = (half: Half) => labels.filter((ids) => ids.some((id) => id.startsWith(half))).length
      const other = now === 'left' ? 'right' : 'left'
      return on(other) > on(now) ? other : now
    }
    boot = (_: number, done: () => void) => {
      this.booted = true
      setTimeout(done, 30)
    }
    lead = () => null
    addFrameListener = () => () => {}
    skipBoot = () => {}
    setHeats = () => {}
    setRecede = () => {}
    reveal = () => {}
    wake = () => {}
    dispose = () => {}
  },
}))

/** Three tracks, whose topics are on these halves: the hottest, the one with a review due, and what's next. */
const brainOf = (hot: Half, due: Half, next: Half): BrainData => {
  const topic = (track: string, half: Half, heat: number, edge: number, cooling = false) =>
    ({ id: `${half}-${track}`, name: track, track_id: track, edge, target: 4, state: 'learning', heat, recall: 0.5, cooling, added_on: null }) as BrainTopic
  return {
    tracks: ['python', 'systems', 'maths'].map((id, order) => ({ id, name: id, order, lit: 1, total: 1 })),
    topics: [topic('python', hot, 0.8, 3), topic('systems', due, 0.3, 1, true), topic('maths', next, 0, 0)],
    edges: [],
    summary: { lit: 2, total: 3, cooling: 1 },
  }
}
const frontier = (brain: BrainData) => ({ frontier: [{ topic_id: brain.topics[2].id, name: 'Vectors', level: 0, target: 3 } as Today['frontier'][number]] })

let stage: typeof import('./stage')
let Stage: typeof BrainStage
let Room: typeof BrainRoom
beforeEach(async () => {
  sent.length = 0
  vi.resetModules() // a fresh app
  stage = await import('./stage')
  Stage = (await import('./BrainStage')).BrainStage
  Room = (await import('./BrainRoom')).BrainRoom
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(700)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(450)
})

/** The app opened on Today, whose own data comes `late` or with the brain's. */
async function open(brain: BrainData, late = false) {
  vi.stubGlobal('fetch', vi.fn((url: string) => (url.endsWith('/brain') ? Promise.resolve(json(brain)) : new Promise(() => {}))))
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (!late) qc.setQueryData(['today'], frontier(brain))
  const page = (b: BrainData, today: boolean) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <Stage />
        <Routes>
          <Route path="/" element={<Room brain={today ? b : undefined} today={today ? frontier(b) : undefined} />} />
          <Route path="*" element={<p>Another page</p>} />
        </Routes>
        <Link to="/">Today</Link>
        <Link to="/plan">Plan</Link>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const { rerender } = render(page(brain, !late))
  await waitFor(() => expect(sent.length).toBeGreaterThan(0))
  await waitFor(() => expect(document.documentElement.hasAttribute('data-booting')).toBe(false))
  return (now: BrainData) => rerender(page(now, true))
}
const last = () => sent[sent.length - 1]
const go = (to: string) => act(async () => void fireEvent.click(screen.getByRole('link', { name: to })))

describe('the half of the brain you’re shown', () => {
  it.each<[Half, Half[]]>([['left', ['left', 'right', 'left']], ['right', ['right', 'left', 'right']]])('is the %s one when most of Today’s labels are about it, from the start-up on', async (half, [hot, due, next]) => {
    await open(brainOf(hot, due, next))
    expect(new Set(sent.map((s) => s.half))).toEqual(new Set([half]))
    // Placed for the start-up, then moved to the page's place, no slower for being the half it is.
    expect(sent.map((s) => [s.booted, s.ms])).toEqual([[false, 0], [true, GLIDE_MS]])
  })

  it('is already the right one as it starts up when the page’s own data is still on its way', async () => {
    await open(brainOf('right', 'right', 'left'), true)
    expect(new Set(sent.map((s) => s.half))).toEqual(new Set(['right']))
  })

  it('stays the same on every other page, and as you come back', async () => {
    await open(brainOf('right', 'right', 'left'))
    await go('Plan')
    expect(last()).toMatchObject({ mode: 'side', half: 'right' })
    let letGo = () => {}
    act(() => void (letGo = stage.claimBrain({ framing: { mode: 'orbit' } }))) // the Map
    expect(last()).toMatchObject({ mode: 'orbit', half: 'right' })
    act(() => letGo())
    await go('Today')
    expect(new Set(sent.map((s) => s.half))).toEqual(new Set(['right']))
  })

  it('changes only when more of them are on the other, and takes longer to turn than to move', async () => {
    const change = await open(brainOf('left', 'left', 'right'))
    const before = sent.length
    change(brainOf('right', 'left', 'left')) // two of three still
    expect(sent.slice(before).map((s) => s.half)).not.toContain('right')
    change(brainOf('right', 'left', 'right'))
    expect(last().half).toBe('right')
    expect(last().ms).toBeGreaterThan(1.5 * GLIDE_MS)
    await go('Plan')
    expect(last()).toMatchObject({ half: 'right', ms: GLIDE_MS })
  })
})
