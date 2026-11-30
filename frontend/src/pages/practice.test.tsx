// Practice: one row of tabs, each a page of its own. LeetCode is a tab beside the Library, not a
// second row of tabs inside it. Inside each, what you'd act on comes first: the Library shows quick
// reads or deep dives one at a time (finished ones folded away), and LeetCode's patterns fold.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeetCodeProblem, Resource } from '../api'
import { expectAccessible } from '../test/axe'
import { PracticePage } from './Practice'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

const resource = (id: number, title: string, est_minutes: number, status: Resource['status'] = 'todo', kind = 'article'): Resource => ({
  id, topic_id: 'py-gen', topic_name: 'Generators', current: true, url: `https://example.com/${id}`, title, kind, why: '',
  est_minutes, level: 'intro', free: true, author: '', status, rating: null, validated: true,
})
const problem = (slug: string, pattern: string, unlocked: boolean, status: LeetCodeProblem['status'] = 'todo'): LeetCodeProblem => ({
  slug, title: slug, difficulty: 'Easy', pattern, topic_id: 't', premium: false, status, url: `https://leetcode.com/problems/${slug}`,
  review: {}, unlocked, unlocks_at: 1, due: null, solved_at: null,
})

let resources: Resource[]
let leetcode: { problems: LeetCodeProblem[]; recommended: string[]; due: string[] }

beforeEach(() => {
  resources = []
  leetcode = { problems: [], recommended: [], due: [] }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/leetcode')) return json(leetcode)
    if (url.endsWith('/resources')) return json(resources)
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

describe('the Library', () => {
  beforeEach(() => {
    resources = [
      resource(1, 'Generators in 10 minutes', 10),
      resource(2, 'A long read on iterators', 45),
      resource(3, 'Already read this', 8, 'done'),
    ]
  })

  it('shows quick reads or deep dives one at a time, each one click away, and passes axe', async () => {
    show('/practice/library')
    expect(await screen.findByText('Generators in 10 minutes')).toBeTruthy()
    expect(screen.queryByText('A long read on iterators')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: /Deep dives/ }))
    expect(await screen.findByText('A long read on iterators')).toBeTruthy()
    expect(screen.queryByText('Generators in 10 minutes')).toBeNull()
    await expectAccessible()
  })

  it('opens on deep dives from its address', async () => {
    show('/practice/library?length=deep')
    expect(await screen.findByText('A long read on iterators')).toBeTruthy()
  })

  it('folds what you have finished away under the open ones', async () => {
    show('/practice/library')
    await screen.findByText('Generators in 10 minutes')
    expect(screen.getByText('Generators in 10 minutes').closest('details')).toBeNull()
    expect(screen.getByText('Already read this').closest('details')).not.toBeNull()
    expect(screen.getByText('Done or skipped (1)')).toBeTruthy()
  })
})

describe('LeetCode', () => {
  it('folds each pattern into one row, the unlocked ones first', async () => {
    leetcode = {
      problems: [problem('stack-a', 'Stack', false), problem('two-sum', 'Arrays and hashing', true, 'solved'), problem('group-anagrams', 'Arrays and hashing', true)],
      recommended: [],
      due: [],
    }
    show('/practice/leetcode')
    const patterns = await screen.findByRole('region', { name: 'Patterns' })
    const rows = [...patterns.querySelectorAll<HTMLElement>(':scope > ul > li')] // the patterns, not their problems
    expect(rows.map((r) => r.querySelector('summary')!.textContent)).toEqual(['Arrays and hashing1/2', 'Stack0/1'])
    // Folded: the problems are there once you open the pattern.
    expect(rows[0].querySelector('details')!.open).toBe(false)
    expect(within(rows[0]).getByText('group-anagrams')).toBeTruthy()
  })
})
