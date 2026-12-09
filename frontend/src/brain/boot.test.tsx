// The boot reads the real systems behind the brain, and any key skips it without that key also
// doing what it would on the page (Enter starting a session, M opening the menu).
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { BrainData, StatusData } from '../api'
import { BootSequence, bootLines } from './BootSequence'
import { BrainStage, bootsOn } from './BrainStage'
import { BOOT_AT, bootTimes } from './framing'
import { webglAvailable } from './stage'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'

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
      ['wiring', '1 prerequisites', 'ok'],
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

  it('skips on any key, and keeps the key from the page', () => {
    const onSkip = vi.fn()
    const page = vi.fn()
    window.addEventListener('keydown', page)
    render(<BootSequence lines={bootLines(BRAIN, TODAY, STATUS)} onSkip={onSkip} />)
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
