// The shell: the rail's places, pages that don't start paid writing-ahead, old addresses that still
// work, and the brain moving only where it carries information.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { liveHere } from '../brain/BrainStage'
import { Moved } from '../pages/Practice'
import { Layout } from './Layout'
import { expectAccessible } from '../test/axe'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
let urls: string[]

beforeEach(() => {
  urls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url)
    if (url.endsWith('/status')) return json({ api_key: true, vault_dir: '', vault_name: '', vault_exists: true, vault_error: null, onboarded: true, budget: { spent: 0, budget: 20, warn: false, exceeded: false } })
    if (url.endsWith('/pulse')) return json({ streak: 1, minutes_today: 0, minutes_this_week: 0, weekly_target_minutes: 840, onboarded: true, open_session: null, frontier: [], ready: 0 })
    return json({})
  }))
})

function Where() {
  const { pathname, search } = useLocation()
  return <p data-testid="where">{pathname + search}</p>
}

function show(at: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/map" element={<Where />} />
            <Route path="/practice/:tab" element={<Where />} />
            <Route path="/progress/:tab" element={<Where />} />
            <Route path="/library" element={<Moved to="/practice/library" />} />
            <Route path="/stats" element={<Moved to="/progress/memory" />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the shell', () => {
  it('keeps the main places in a rail, the current one marked', async () => {
    show('/map')
    const rail = screen.getByRole('navigation', { name: 'Main' })
    for (const name of ['Today', 'Map', 'Practice', 'Progress', 'Interviews', 'Settings']) {
      expect(within(rail).getByRole('link', { name })).toBeTruthy()
    }
    expect(within(rail).getByRole('link', { name: 'Map' }).getAttribute('aria-current')).toBe('page')
    expect(within(rail).getByRole('link', { name: 'Today' }).getAttribute('aria-current')).toBeNull()
  })

  it('passes axe: the frame, the rail and the skip link', async () => {
    show('/map')
    await screen.findByTestId('where')
    await expectAccessible()
  })

  it('gives each part of the frame its own view-transition name (a shared one aborts every page change)', () => {
    show('/map')
    const names = [...document.querySelectorAll('[class*="vt-"]')].flatMap((el) => [...el.classList].filter((c) => c.startsWith('vt-')))
    expect(names.length).toBeGreaterThan(1)
    expect(new Set(names).size).toBe(names.length)
  })

  it('reads /pulse on every page and never /today, which starts paid writing-ahead', async () => {
    show('/map')
    await waitFor(() => expect(urls.some((u) => u.endsWith('/pulse'))).toBe(true))
    expect(urls.some((u) => u.endsWith('/today'))).toBe(false)
  })

  it('sends old addresses to the pages in their new homes, keeping the query', async () => {
    show('/library?tab=leetcode')
    expect((await screen.findByTestId('where')).textContent).toBe('/practice/library?tab=leetcode')
  })

  it('finds Stats under Progress', async () => {
    show('/stats')
    expect((await screen.findByTestId('where')).textContent).toBe('/progress/memory')
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Progress' }).getAttribute('aria-current')).toBe('page')
  })

  it('lets the brain move only where it carries information', () => {
    expect(['/', '/map', '/progress', '/progress/memory'].every(liveHere)).toBe(true)
    expect(['/settings', '/practice/library', '/interviews', '/topic/x'].some(liveHere)).toBe(false)
  })
})
