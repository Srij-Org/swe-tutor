// Practice: one row of tabs, each a page of its own. LeetCode is a tab beside the Library, not a
// second row of tabs inside it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { expectAccessible } from '../test/axe'
import { PracticePage } from './Practice'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/leetcode')) return json({ problems: [], recommended: [], due: [] })
    if (url.endsWith('/resources')) return json([])
    return json({})
  }))
})

function show(at: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/practice/:tab" element={<PracticePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Practice', () => {
  it('opens LeetCode as its own tab, and passes axe', async () => {
    show('/practice/leetcode')
    expect(await screen.findByRole('heading', { name: 'LeetCode', level: 1 })).toBeTruthy()
    const tabs = screen.getByRole('navigation', { name: 'Practice' })
    expect(within(tabs).getAllByRole('link').map((a) => a.textContent)).toEqual(['Library', 'LeetCode', 'Projects', 'Codebases', 'Labs'])
    expect(within(tabs).getByRole('link', { name: 'LeetCode' }).getAttribute('aria-current')).toBe('page')
    await expectAccessible()
  })

  it('keeps the Library to resources, with no tabs of its own', async () => {
    show('/practice/library')
    expect(await screen.findByRole('heading', { name: 'Library', level: 1 })).toBeTruthy()
    expect(screen.queryByRole('radiogroup', { name: 'Library section' })).toBeNull()
    expect(screen.queryByText('LeetCode', { selector: 'button' })).toBeNull()
  })
})
