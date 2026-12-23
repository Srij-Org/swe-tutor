// Topics added after the curriculum's own (research, catch-ups): new for three weeks (the Map lists them), listed in
// Plan where an unstarted one can come back out, and a locked topic's way there, as a goal.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isNew, type TopicDetail } from '../api'
import { AddedTopics } from './Plan'
import { nextLevelText, TopicPage } from './TopicPage'

type Handler = (url: string, init?: RequestInit) => unknown
let routes: [RegExp, Handler][]
let calls: { url: string; method: string; body?: unknown }[]

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  routes = []
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const hit = routes.find(([re]) => re.test(url))
    if (!hit) return json({})
    const out = await hit[1](url, init)
    return out instanceof Response ? out : json(out)
  }))
})

function show(ui: ReactNode, path = '/') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/topic/:id" element={ui} />
          <Route path="*" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)

describe('new topics on the Map', () => {
  it('counts as new for three weeks after it was added', () => {
    expect(isNew({ added_on: day(1) })).toBe(true)
    expect(isNew({ added_on: day(30) })).toBe(false)
    expect(isNew({ added_on: null })).toBe(false)
  })
})

describe('added topics in Plan', () => {
  it('lists them by the research that added them, and removes an unstarted one in two clicks', async () => {
    let list = [
      { id: 'sys-roofline', name: 'The roofline model', track_id: 'systems', added_on: '2026-10-27', because: 'Research: speed', removable: true },
      { id: 'de-x', name: 'Started one', track_id: 'data-eng', added_on: '2026-10-15', because: 'Curriculum research', removable: false },
    ]
    routes.push([/\/curriculum\/added$/, () => list])
    routes.push([/\/curriculum\/topics\//, () => {
      list = list.slice(1)
      return { topics: 1 }
    }])
    show(<AddedTopics />)
    expect(await screen.findByText('Research: speed · 2026-10-27')).toBeTruthy()
    expect(screen.getByText('started')).toBeTruthy()
    fireEvent.click(screen.getByText('Remove'))
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    fireEvent.click(screen.getByText('Remove for good?'))
    await waitFor(() => expect(screen.queryByText('The roofline model')).toBeNull())
    expect(calls.find((c) => c.method === 'DELETE')!.url).toBe('/api/curriculum/topics/sys-roofline')
  })
})

const detail = (extra: Partial<TopicDetail> = {}): TopicDetail => ({
  id: 'sys-roofline', name: 'The roofline model', summary: 'Memory- or compute-bound?', track_id: 'systems',
  track: 'Computer systems', in_track: { nth: 4, of: 12, previous: { id: 'sys-gpus', name: 'GPUs and accelerators' }, next: null },
  key_concepts: [], next_level: null, target: 3, edge: 0,
  levels: [1, 2, 3, 4, 5].map((level) => ({ level, description: `L${level}`, p: null, status: 'not started', hard_reason: null, inferred: false,
    next_review: null, confirmed: false })),
  prereqs: [{ id: 'sys-gpus', name: 'GPUs and accelerators', required: 2, edge: 0 }],
  unlocks: [], attempts: [], resources: [], explanation: null, leetcode: [], obsidian_uri: 'obsidian://open', projects: [],
  can_go_deeper: false, testout_level: 3, added_on: '2026-10-27', added_from: 'Research: speed', goal: false, slips: 0,
  path: [
    { id: 'sys-memory-hierarchy', name: 'Memory hierarchy', track: 'Computer systems', edge: 1, needed: 2, ready: true },
    { id: 'sys-gpus', name: 'GPUs and accelerators', track: 'Computer systems', edge: 0, needed: 2, ready: false },
  ],
  ...extra,
})

describe('a locked topic', () => {
  it('lists what is in the way, says why it was added, and becomes a goal', async () => {
    let goal = false
    routes.push([/\/topics\/sys-roofline\/goal$/, (_u, init) => {
      goal = JSON.parse(String(init!.body)).on
      return { goals: goal ? ['sys-roofline'] : [] }
    }])
    routes.push([/\/topics\/sys-roofline$/, () => detail({ goal })])
    show(<TopicPage />, '/topic/sys-roofline')
    expect(await screen.findByText('2 topics in the way')).toBeTruthy()
    expect(screen.getByText(/Research: speed/)).toBeTruthy()
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(rows[0]).toMatch(/Memory hierarchy.*Ready now.*L1 → L2/)
    expect(rows[1]).toMatch(/GPUs and accelerators.*L0 → L2/)
    // Its actions in two labelled groups: learning it, and organising it.
    expect(within(screen.getByRole('group', { name: 'Learn' })).getByRole('link', { name: /Plan a session on it/ })).toBeTruthy()
    const organise = screen.getByRole('group', { name: 'Organise' })
    expect(within(organise).getByRole('button', { name: /Ask/ })).toBeTruthy()
    fireEvent.click(within(organise).getByRole('button', { name: /Make it a goal/ }))
    expect(await screen.findByRole('button', { name: /Your goal/ })).toBeTruthy()
    expect(screen.getByText(/Your goal: daily sessions take these first/)).toBeTruthy()
  })
})

describe("a topic's place in its track", () => {
  it('is said, with a way to the topic before and the one after, so you can walk through the track', async () => {
    const [first, last] = [{ id: 'sys-cpus', name: 'How a CPU runs code' }, { id: 'sys-gpus', name: 'GPUs and accelerators' }]
    routes.push([/\/topics\/sys-cpus$/, () => detail({ ...first, in_track: { nth: 1, of: 2, previous: null, next: last } })])
    routes.push([/\/topics\/sys-gpus$/, () => detail({ ...last, in_track: { nth: 2, of: 2, previous: first, next: null } })])
    show(<TopicPage />, '/topic/sys-cpus')
    await screen.findByRole('heading', { name: 'How a CPU runs code' })
    expect(screen.getByText('computer systems · 1 of 2')).toBeTruthy()
    const beside = () => within(screen.getByRole('navigation', { name: 'More in Computer systems' }))
    expect(beside().getAllByRole('link')).toHaveLength(1)
    fireEvent.click(beside().getByRole('link', { name: 'Next: GPUs and accelerators' }))
    await screen.findByRole('heading', { name: 'GPUs and accelerators' })
    expect(screen.getByText('computer systems · 2 of 2')).toBeTruthy()
    expect(beside().getByRole('link').textContent).toBe('Previous: How a CPU runs code')
  })
})

describe("a topic's reviews and history", () => {
  afterEach(() => vi.useRealTimers())

  it('says "due now" only once a review is due, and counts days by the calendar', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 28, 9) })
    const at = (...when: [number, number]) => new Date(2026, 9, ...when).toISOString()
    const due = [at(28, 8), at(28, 20), at(29, 7), at(31, 23), null]
    routes.push([/\/topics\/sys-roofline$/, () => detail({ levels: detail().levels.map((l, i) => ({ ...l, p: 0.9, status: 'mastered', next_review: due[i] })) })])
    show(<TopicPage />, '/topic/sys-roofline')
    await screen.findByRole('heading', { name: 'The roofline model' })
    const says = [...document.body.textContent!.matchAll(/review (due now|later today|tomorrow|in \d+ days)/g)].map((m) => m[1])
    expect(says).toEqual(['due now', 'later today', 'tomorrow', 'in 3 days'])
  })

  it("draws a past question's maths and code words, on one line", async () => {
    routes.push([/\/topics\/sys-roofline$/, () => detail({ attempts: [{
      id: 1, created_at: '2026-10-28T09:00:00', kind: 'short', level: 2, score: 1, context: 'review', verdict: 'correct',
      prompt: 'Where is $\\nabla f = 0$ in `loss`?\n\n```python\nloss = 1\n```',
    }] })])
    show(<TopicPage />, '/topic/sys-roofline')
    const row = (await screen.findByText('loss')).closest('li')!
    expect(row.querySelector('code')!.textContent).toBe('loss')
    expect(row.querySelector('.katex')).toBeTruthy()
    expect(row.querySelector('pre')).toBeNull() // no code block in a list
    expect(row.textContent).not.toContain('$')
  })
})

describe('an interview technique topic', () => {
  it('is taught in interview drills: no start, test-out or goal here', async () => {
    routes.push([/\/topics\/iv-design-estimates$/, () => detail({
      id: 'iv-design-estimates', name: 'Estimates in a design interview', track_id: 'interviewing', track: 'Interview technique',
      prereqs: [{ id: 'iv-design-requirements', name: 'Scoping a design question', required: 2, edge: 0 }],
      path: [{ id: 'iv-design-requirements', name: 'Scoping a design question', track: 'Interview technique', edge: 0, needed: 2,
        ready: true }],
      added_on: null, added_from: null,
    })])
    show(<TopicPage />, '/topic/iv-design-estimates')
    const link = await screen.findByRole('link', { name: /Taught in interview drills/ })
    expect(link.getAttribute('href')).toBe('/interviews/practice') // the ladder that teaches it
    expect(screen.queryByRole('button', { name: /Start learning/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Test out/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Make it a goal/ })).toBeNull()
    expect(screen.queryByText(/in the way/)).toBeNull() // its prerequisites are taught in drills too
  })
})

describe('testing out of a topic', () => {
  const open = { prereqs: [], path: [], target: 5 }

  it('says which level its questions are at, which stops at L4', async () => {
    routes.push([/\/topics\/sys-roofline$/, () => detail({ ...open, testout_level: 4 })])
    show(<TopicPage />, '/topic/sys-roofline')
    const button = await screen.findByRole('button', { name: /Test out/ })
    expect(button.closest('[aria-describedby]')!.textContent).toMatch(/Two harder questions at L4/)
  })

  it('is not offered with only L5 left, which takes two designs', async () => {
    routes.push([/\/topics\/sys-roofline$/, () => detail({ ...open, edge: 4, testout_level: null })])
    show(<TopicPage />, '/topic/sys-roofline')
    expect(await screen.findByRole('button', { name: /Study L5/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Test out/ })).toBeNull()
  })
})

describe('what the next level still needs', () => {
  it('counts the key ideas shown and names what else is missing', () => {
    expect(nextLevelText({ level: 2, shown: ['a', 'b'], ideas: 5, needs: [] })).toBe('To learn L2: 2 of 5 key ideas right so far.')
    expect(nextLevelText({ level: 3, shown: [], ideas: 1, needs: ['applied', 'written'] })).toBe(
      'To learn L3: 0 of 1 key idea right so far. Also needs a right answer: one that uses the idea and one you write or work out.',
    )
    expect(nextLevelText({ level: 1, shown: [], ideas: 0, needs: ['practice'] })).toBe('To learn L1: needs a right answer: one outside the lesson.')
    expect(nextLevelText({ level: 4, shown: ['a'], ideas: 1, needs: ['later_day'] })).toBe(
      'To learn L4: 1 of 1 key idea right so far. Also needs a right answer: one on a later day.',
    )
  })

  it.each([
    ['two_right', 'two right answers, to different questions on different days'],
    ['later_day', 'one more right answer, to a different question on a later day'],
    ['another', 'one more right answer, to a different question'],
  ] as const)('says where you are between the two answers L5 takes: %s', (need, says) => {
    expect(nextLevelText({ level: 5, shown: [], ideas: 0, needs: [need] })).toBe(`To learn L5: ${says}.`)
  })
})
