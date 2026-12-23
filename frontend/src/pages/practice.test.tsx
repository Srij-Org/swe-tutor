// Practice: one row of tabs, each a page of its own. LeetCode is a tab beside the Library, not a
// second row of tabs inside it. Inside each, what you'd act on comes first: the Library shows quick
// reads or deep dives one at a time (finished ones folded away), and LeetCode's patterns fold.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LeetCodeLock, LeetCodeProblem, LeetCodeSubmission, Resource } from '../api'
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
let leetcode: { problems: LeetCodeProblem[]; recommended: string[]; due: string[]; locked: Record<string, LeetCodeLock> }
let submissions: LeetCodeSubmission[] = []
let features: string[]

beforeEach(() => {
  resources = []
  features = ['projects', 'leetcode', 'codebases', 'labs']
  leetcode = { problems: [], recommended: [], due: [], locked: {} }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/leetcode')) return json(leetcode)
    if (url.endsWith('/leetcode/two-sum/submissions')) return json({ submissions })
    if (url.endsWith('/status')) return json({ features })
    if (url.endsWith('/resources')) return json(resources)
    return json({})
  }))
})

function Back() {
  const navigate = useNavigate()
  return <button onClick={() => navigate(-1)}>Back</button>
}

function show(at: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/practice/:tab" element={<PracticePage />} />
          <Route path="/topic/:id" element={<p>Topic page</p>} />
        </Routes>
        <Back />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Practice', () => {
  it("opens the Library instead of a page the subject doesn't have", async () => {
    features = []
    show('/practice/leetcode')
    expect(await screen.findByRole('heading', { name: 'Library', level: 1 })).toBeTruthy()
    expect(screen.queryByText('LeetCode')).toBeNull()
  })

  it('opens LeetCode as its own tab, and passes axe', async () => {
    show('/practice/leetcode')
    expect(await screen.findByRole('heading', { name: 'LeetCode', level: 1 })).toBeTruthy()
    const tabs = screen.getByRole('navigation', { name: 'Practice' })
    expect(within(tabs).getAllByRole('link').map((a) => a.textContent)).toEqual(['Library', 'LeetCode', 'Projects', 'Codebases', 'Labs'])
    expect(within(tabs).getByRole('link', { name: 'LeetCode' }).getAttribute('aria-current')).toBe('page')
    await expectAccessible()
  })

  it('is found as you left it when you come Back: the patterns you opened, and what the Library showed', async () => {
    leetcode.problems = [problem('two-sum', 'Arrays', true), problem('course-schedule', 'Graphs', false)]
    leetcode.locked = { Graphs: { topic_id: 'dsa-graphs', done: 1, total: 2, steps: [{ id: 'dsa-graphs', name: 'Graph search', track: 'Algorithms', needed: 1, edge: 0, ready: true, shelved: false }] } }
    show('/practice/leetcode')
    const graphs = async () => (await screen.findByText('Graphs')).closest('details')!
    fireEvent.click((await graphs()).querySelector('summary')!)
    fireEvent.click(await screen.findByRole('link', { name: /Graph search/ }))
    await screen.findByText('Topic page')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect((await graphs()).open).toBe(true)
    expect((await screen.findByText('Arrays')).closest('details')!.open).toBe(false)
    cleanup()

    resources = [resource(1, 'A video', 9, 'todo', 'video'), { ...resource(2, 'An old article', 9), current: false }]
    show('/practice/library')
    fireEvent.click(await screen.findByRole('radio', { name: 'Everything' }))
    fireEvent.click(screen.getByRole('button', { name: 'article' }))
    fireEvent.click(screen.getByRole('link', { name: 'LeetCode' }))
    await screen.findByRole('heading', { name: 'LeetCode', level: 1 })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(await screen.findByText('An old article')).toBeTruthy()
    expect(screen.queryByText('A video')).toBeNull()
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

  it('says which filter emptied the shelf, with a way past it', async () => {
    resources = [resource(1, 'Generators in 10 minutes', 10), resource(2, 'Iterators, the long video', 45, 'todo', 'video')]
    show('/practice/library')
    await screen.findByText('Generators in 10 minutes')
    fireEvent.click(screen.getByRole('button', { name: 'video' }))
    expect(screen.queryByText(/Find resources/)).toBeNull() // there is one: it's an article
    fireEvent.click(screen.getByRole('button', { name: 'Show every kind' }))
    expect(screen.getByText('Generators in 10 minutes')).toBeTruthy()
  })

  it('says when "Studying now" hides everything of this length, and shows the rest', async () => {
    resources = [{ ...resource(1, 'Generators in 10 minutes', 10), current: false }]
    show('/practice/library')
    fireEvent.click(await screen.findByRole('button', { name: 'Show everything' }))
    expect(screen.getByText('Generators in 10 minutes')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /Deep dives/ }))
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull() // no filter to blame
    expect(screen.getByText('No long resources here.')).toBeTruthy()
  })

  it('names where you are with a resource in words', async () => {
    show('/practice/library')
    const status = (await screen.findByRole('combobox', { name: 'Status' })) as HTMLSelectElement
    expect([...status.options].map((o) => o.text)).toEqual(['To do', 'In progress', 'Done', 'Skipped'])
  })
})

describe('LeetCode', () => {
  it('folds each pattern into one row, the unlocked ones first', async () => {
    leetcode = {
      problems: [problem('stack-a', 'Stack', false), problem('two-sum', 'Arrays and hashing', true, 'solved'), problem('group-anagrams', 'Arrays and hashing', true)],
      recommended: [],
      due: [],
      locked: {},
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

describe('a locked LeetCode pattern', () => {
  const step = (id: string, name: string, edge: number, needed: number, ready: boolean, shelved = false) => ({
    id, name, track: 'Data structures and algorithms', edge, needed, ready, shelved,
  })

  it('lists the topics still to learn, how far along you are, and links each to its page', async () => {
    leetcode = {
      problems: [problem('contains-duplicate', 'Arrays and hashing', true), problem('valid-parentheses', 'Stack', false)],
      recommended: [],
      due: [],
      locked: {
        Stack: {
          topic_id: 'dsa-stack', done: 3, total: 5,
          steps: [step('dsa-complexity', 'Complexity', 0, 1, true), step('dsa-stack', 'Stacks', 0, 1, false)],
        },
      },
    }
    show('/practice/leetcode')
    const patterns = await screen.findByRole('region', { name: 'Patterns' })
    const [open, locked] = [...patterns.querySelectorAll<HTMLElement>(':scope > ul > li')]
    expect(within(open).queryByText(/to learn/)).toBeNull() // an open pattern needs nothing
    expect(within(locked).getByText('2 topics to learn')).toBeTruthy()

    fireEvent.click(locked.querySelector('summary')!)
    const path = within(locked).getByRole('region', { name: 'What opens Stack' })
    expect(within(path).getByText('3 of 5 topics learned')).toBeTruthy()
    expect(within(path).getByRole('progressbar', { name: 'Stack: topics on the way learned' }).getAttribute('aria-valuenow')).toBe('60')
    const rows = within(path).getAllByRole('listitem')
    expect(rows.map((r) => within(r).getByRole('link').textContent)).toEqual(['ComplexityData structures and algorithms', 'StacksData structures and algorithms'])
    expect(within(rows[0]).getByText('Ready now')).toBeTruthy()
    expect(within(rows[1]).queryByText('Ready now')).toBeNull()
    expect(within(rows[1]).getByText('L0 → L1')).toBeTruthy()
    expect(within(path).getByRole('link', { name: 'Study these' }).getAttribute('href')).toBe('/study?topic=dsa-stack')
    await expectAccessible(document.body)

    fireEvent.click(within(rows[1]).getByRole('link'))
    expect(await screen.findByText('Topic page')).toBeTruthy()
  })
})

describe('past LeetCode reviews', () => {
  const review = (score: number, feedback: string, missing: string[] = []) => ({
    score, verdict: 'correct', feedback, rubric_hits: [], missing, misconceptions: [],
  })

  it('keeps every submission of a solved problem, newest open first, and passes axe', async () => {
    leetcode = { problems: [problem('two-sum', 'Arrays and hashing', true, 'solved')], recommended: [], due: [], locked: {} }
    submissions = [
      { id: 2, code: 'def better(): pass', minutes: 8, used_help: false, review: review(0.9, 'O(n) with a hash map.'), submitted_at: '2026-11-28T10:00:00Z' },
      { id: 1, code: 'def brute(): pass', minutes: 30, used_help: true, review: review(0.5, 'O(n^2): two loops.', ['A hash map']), submitted_at: '2026-11-20T10:00:00Z' },
    ]
    show('/practice/leetcode')
    fireEvent.click(await screen.findByRole('button', { name: 'Past reviews of two-sum' }))
    const dialog = await screen.findByRole('dialog', { name: 'Past reviews of two-sum' })
    const kept = await within(dialog).findAllByRole('group')
    expect(kept.map((d) => d.querySelector('summary')!.textContent)).toEqual([
      expect.stringContaining('Re-solve'),
      expect.stringContaining('First solve'),
    ])
    expect((kept[0] as HTMLDetailsElement).open).toBe(true)
    expect((kept[1] as HTMLDetailsElement).open).toBe(false)
    expect(within(kept[0]).getByText('O(n) with a hash map.')).toBeTruthy()
    expect(kept[0].querySelector('pre')!.textContent).toContain('def better(): pass')
    expect(within(kept[1]).getByText('A hash map')).toBeTruthy() // what it missed
    expect(within(kept[1]).getByText(/looked at hints/)).toBeTruthy()
    await expectAccessible()
  })

  it('has no past reviews for a problem not solved yet', async () => {
    leetcode = { problems: [problem('two-sum', 'Arrays and hashing', true)], recommended: [], due: [], locked: {} }
    show('/practice/leetcode')
    await screen.findByText('two-sum')
    expect(screen.queryByRole('button', { name: /Past reviews/ })).toBeNull()
  })
})
