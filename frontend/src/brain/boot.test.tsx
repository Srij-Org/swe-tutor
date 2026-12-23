// The boot reads the real systems behind the brain, and any key skips it without that key also
// doing what it would on the page (Enter starting a session, M opening the menu).
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainData, StatusData } from '../api'
import { BootSequence, bootLines } from './BootSequence'
import { BrainStage, bootsOn } from './BrainStage'
import { BOOT_AT, bootTimes } from './framing'
import { webglAvailable } from './stage'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

const brainView = vi.hoisted(() => ({ drawable: false }))
vi.mock('./stage', async (original) => ({ ...(await original<typeof import('./stage')>()), useBrainDrawable: () => brainView.drawable }))

const BRAIN = {
  tracks: [{ id: 'python', name: 'Python', order: 0, lit: 2, total: 3 }],
  topics: [],
  edges: [{ from: 'a', to: 'b', level: 1 }],
  summary: { lit: 2, total: 3, cooling: 1 },
} as unknown as BrainData
const STATUS = { api_key: false, vault_error: null, budget: { spent: 3.2, budget: 20, warn: false, exceeded: false } } as StatusData
const TODAY = { ready: 2 }

describe('the boot', () => {
  it('reads out the map, what is lit and cooling, and the systems', () => {
    const lines = bootLines(BRAIN, TODAY, STATUS)
    expect(lines.map((l) => [l.key, l.text, l.tone])).toEqual([
      ['cortex', 'mapping 3 topics into 1 regions', 'ok'],
      ['recall', '2 topics lit', 'ok'],
      ['cooling', '1 due for review', 'warm'],
      ['frontier', '2 ready to start', 'ok'],
      ['claude', 'no api key', 'warn'],
      ['vault', 'synced', 'ok'],
      ['budget', '$3.20 of $20 this month', 'ok'],
    ])
  })

  it('reads each line out as the brain reaches its stage, the rest after, in order', () => {
    const keys = bootLines(BRAIN, TODAY, STATUS).map((l) => l.key)
    const at = bootTimes(keys)
    keys.forEach((k, i) => {
      if (k in BOOT_AT) expect(at[i]).toBe(BOOT_AT[k])
      if (i) expect(at[i]).toBeGreaterThan(at[i - 1])
    })
    expect(Math.max(...at)).toBeLessThan(1)
  })

  it('keeps the logo the page opened with until the brain begins to form', () => {
    const lines = bootLines(BRAIN, TODAY, STATUS)
    const { rerender } = render(<BootSequence lines={lines} ms={1000} started={false} onSkip={() => {}} />)
    expect(document.querySelector('#boot svg')).toBeTruthy()
    rerender(<BootSequence lines={lines} ms={1000} started onSkip={() => {}} />)
    expect(document.querySelector('#boot svg')).toBeNull()
  })

  it('skips on any key, and keeps the key from the page', () => {
    const onSkip = vi.fn()
    const page = vi.fn()
    window.addEventListener('keydown', page)
    render(<BootSequence lines={bootLines(BRAIN, TODAY, STATUS)} ms={1000} started onSkip={onSkip} />)
    expect(screen.getByRole('status', { name: 'Starting up' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(onSkip).toHaveBeenCalledTimes(1)
    expect(page).not.toHaveBeenCalled()
    window.removeEventListener('keydown', page)
  })
})

describe('where the boot plays', () => {
  it('plays only when the app opens onto Today; any other page opens straight in', () => {
    expect(bootsOn('/')).toBe(true)
    for (const path of ['/settings', '/plan', '/map', '/session/4', '/practice/library']) expect(bootsOn(path)).toBe(false)
  })
})

describe('opening before the brain is ready', () => {
  let Stage: typeof BrainStage
  beforeEach(async () => {
    vi.resetModules() // a fresh app: the boot plays once each time it opens
    Stage = (await import('./BrainStage')).BrainStage
    brainView.drawable = true
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {}))) // the brain is on its way
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
    brainView.drawable = false
    document.documentElement.removeAttribute('data-calm')
  })
  const open = (at = '/') => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Stage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  /** The page waits out of sight (index.css) while this is on. */
  const booting = () => document.documentElement.hasAttribute('data-booting')

  it('holds the page from the first paint, until a key opens it at once', () => {
    open()
    expect(booting()).toBe(true)
    expect(screen.getByRole('status', { name: 'Starting up' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(booting()).toBe(false)
    expect(screen.queryByRole('status', { name: 'Starting up' })).toBeNull()
  })

  it('opens the page by itself if the brain takes too long', () => {
    open()
    act(() => void vi.advanceTimersByTime(1000))
    expect(booting()).toBe(true)
    act(() => void vi.advanceTimersByTime(1000))
    expect(booting()).toBe(false)
  })

  it('opens the page if the brain can’t be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })))
    open()
    expect(booting()).toBe(true)
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(booting()).toBe(false)
    expect(document.querySelector('.brain-still')).toBeTruthy()
  })

  it('plays once: not when you come back to Today', () => {
    open().unmount() // into a session
    open()
    expect(booting()).toBe(false)
  })

  it('goes straight in on any other page', () => {
    open('/plan')
    expect(booting()).toBe(false)
  })

  it('goes straight in with Fewer animations', () => {
    document.documentElement.toggleAttribute('data-calm', true)
    open()
    expect(booting()).toBe(false)
  })
})

describe('the brain stage', () => {
  it('stands in a still glow where WebGL is missing (and in tests)', () => {
    expect(webglAvailable()).toBe(false)
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <BrainStage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(container.querySelector('canvas')).toBeNull()
    expect(container.querySelector('.brain-still')).toBeTruthy()
  })
})
