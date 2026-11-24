// The menu replaces the sidebar: M opens it under the top frame with the pages, the brain's regions
// and your status; Esc, M or its own Close put it away and hand focus back, Tab stays inside it, and the
// number keys jump to a page. Warnings show there, and
// once as island messages when the app opens.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphData, StatusData } from '../api'
import { IslandHost } from './Island'
import { Layout } from './Layout'
import { regions, warnings } from './Menu'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const STATUS: StatusData = {
  api_key: false,
  vault_dir: '',
  vault_name: '',
  vault_exists: true,
  vault_error: null,
  onboarded: true,
  budget: { spent: 3.2, budget: 20, warn: false, exceeded: false },
}

const GRAPH: GraphData = {
  tracks: [
    { id: 'python', name: 'Programming foundations', description: '', weight: 1, order: 1 },
    { id: 'maths', name: 'Maths for ML', description: '', weight: 1, order: 0 },
  ],
  topics: [
    { id: 'py-a', name: 'Loops', track_id: 'python', state: 'done', edge: 3, target: 3, order: 0, added_on: null, added_from: null },
    { id: 'py-b', name: 'Generators', track_id: 'python', state: 'frontier', edge: 0, target: 3, order: 1, added_on: null, added_from: null },
    { id: 'm-a', name: 'Vectors', track_id: 'maths', state: 'learning', edge: 1, target: 3, order: 0, added_on: null, added_from: null },
  ],
  edges: [],
}

const TODAY = { streak: 12, minutes_today: 20, minutes_this_week: 190, weekly_target_minutes: 300, onboarded: true }

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/status')) return json(STATUS)
      if (url.endsWith('/graph')) return json(GRAPH)
      if (url.endsWith('/today')) return json(TODAY)
      return json({})
    }),
  )
})

function show(Shell = Layout, Host = IslandHost) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<p>Today page</p>} />
            <Route path="/map" element={<p>Map page</p>} />
            <Route path="/interviews" element={<p>Interviews page</p>} />
            <Route path="*" element={<p>Other page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
      <Host />
    </QueryClientProvider>,
  )
}

describe('the menu', () => {
  it('opens on M with the pages, the regions lit and your status, and closes on Esc', async () => {
    show()
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
    fireEvent.keyDown(window, { key: 'm' })
    const menu = await screen.findByRole('dialog', { name: 'Menu' })
    expect(within(menu).getByRole('link', { name: /Today/ })).toBeTruthy()
    expect(await within(menu).findByText('2 of 3 topics lit')).toBeTruthy()
    // Regions follow the tracks' order: maths first.
    const links = within(menu).getAllByRole('link').map((a) => a.getAttribute('href'))
    expect(links.indexOf('/map?track=maths')).toBeLessThan(links.indexOf('/map?track=python'))
    expect(await within(menu).findByText('12 days')).toBeTruthy()
    expect(within(menu).getByText('No API key. Add one in Settings.')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Menu/ }))
  })

  it('jumps to a page by its number', async () => {
    show()
    fireEvent.keyDown(window, { key: 'M' })
    await screen.findByRole('dialog', { name: 'Menu' })
    fireEvent.keyDown(window, { key: '2' })
    expect(await screen.findByText('Map page')).toBeTruthy()
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
  })

  it('has Interviews as page 8, after the pages you know', async () => {
    show()
    fireEvent.keyDown(window, { key: 'M' })
    await screen.findByRole('dialog', { name: 'Menu' })
    fireEvent.keyDown(window, { key: '8' })
    expect(await screen.findByText('Interviews page')).toBeTruthy()
  })

  it("ignores M typed into a field", () => {
    show()
    const field = document.createElement('input')
    document.body.appendChild(field)
    fireEvent.keyDown(field, { key: 'm' })
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
    field.remove()
  })

  it('M closes it too, and hands focus back', async () => {
    show()
    fireEvent.keyDown(window, { key: 'm' })
    await screen.findByRole('dialog', { name: 'Menu' })
    fireEvent.keyDown(window, { key: 'm' })
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /Menu/ }))
  })

  it('keeps Tab inside it while open, and has a Close of its own', async () => {
    // jsdom lays nothing out, so to the trap every control would look hidden: give them a parent box.
    const offsetParent = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode } })
    try {
      show()
      fireEvent.keyDown(window, { key: 'm' })
      const menu = await screen.findByRole('dialog', { name: 'Menu' })
      const close = within(menu).getByRole('button', { name: 'Close menu' })
      const first = within(menu).getAllByRole('link')[0]
      close.focus()
      fireEvent.keyDown(close, { key: 'Tab' })
      expect(document.activeElement).toBe(first)
      fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(close)
      fireEvent.click(close)
      expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: /Menu/ }))
    } finally {
      if (offsetParent) Object.defineProperty(HTMLElement.prototype, 'offsetParent', offsetParent)
    }
  })

  it('puts the page behind it out of reach while open', async () => {
    show()
    const page = screen.getByRole('main')
    expect(page.hasAttribute('inert')).toBe(false)
    fireEvent.keyDown(window, { key: 'm' })
    await screen.findByRole('dialog', { name: 'Menu' })
    expect(page.hasAttribute('inert')).toBe(true)
  })

  it('goes away when the palette opens, so a digit typed there is text and not a page jump', async () => {
    show()
    fireEvent.keyDown(window, { key: 'm' })
    await screen.findByRole('dialog', { name: 'Menu' })
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const palette = await screen.findByRole('dialog', { name: 'Jump to' })
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
    const box = palette.querySelector('input')!
    fireEvent.keyDown(box, { key: '2' })
    expect(screen.getByText('Today page')).toBeTruthy()
    // Esc closes the palette and gives the keyboard back to where it was.
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Jump to' })).toBeNull()
  })

  it('ignores a digit typed into a field while it is open', async () => {
    show()
    fireEvent.keyDown(window, { key: 'm' })
    await screen.findByRole('dialog', { name: 'Menu' })
    const field = document.createElement('input')
    document.body.appendChild(field)
    fireEvent.keyDown(field, { key: '2' })
    expect(screen.getByText('Today page')).toBeTruthy()
    field.remove()
  })

  it('has a way past the frame for the keyboard', () => {
    show()
    expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe('#content')
    expect(screen.getByRole('main').id).toBe('content')
  })

  it('raises warnings as island messages when the app opens, with the menu shut', async () => {
    vi.resetModules() // a fresh app: warnings go up once per open
    const fresh = await import('./Layout')
    const host = await import('./Island')
    show(fresh.Layout, host.IslandHost)
    await waitFor(() => expect(screen.getByText('No API key. Add one in Settings.')).toBeTruthy())
    expect(screen.queryByRole('dialog', { name: 'Menu' })).toBeNull()
  })
})

describe('moving between pages', () => {
  it('names the page in the tab, opens it at the top and gives it the keyboard', async () => {
    show()
    const page = screen.getByRole('main')
    await waitFor(() => expect(document.title).toBe('Today – SWE Tutor'))
    page.scrollTop = 300
    fireEvent.keyDown(window, { key: 'm' })
    await screen.findByRole('dialog', { name: 'Menu' })
    fireEvent.keyDown(window, { key: '2' })
    expect(await screen.findByText('Map page')).toBeTruthy()
    expect(page.scrollTop).toBe(0)
    expect(document.title).toBe('Map – SWE Tutor')
    expect(document.activeElement).toBe(page)
  })
})

describe('warnings and regions', () => {
  it('lists what needs attention, worst first only when it is worst', () => {
    expect(warnings(undefined)).toEqual([])
    expect(warnings({ ...STATUS, api_key: true })).toEqual([])
    expect(warnings({ ...STATUS, api_key: true, budget: { spent: 21, budget: 20, warn: true, exceeded: true } })).toEqual([
      { text: 'Monthly budget reached: $21.00 of $20', tone: 'bad', to: '/settings' },
    ])
  })

  it('counts a topic as lit once a level is learned', () => {
    expect(regions(GRAPH)).toEqual([
      { id: 'maths', name: 'Maths for ML', lit: 1, total: 1 },
      { id: 'python', name: 'Programming foundations', lit: 1, total: 2 },
    ])
  })
})
