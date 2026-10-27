// Topics added after the curriculum's own (research, catch-ups): marked New on the Map, listed in
// Settings where an unstarted one can come back out, and a locked topic's way there, as a goal.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isNew, type GraphData, type GraphTopic, type TopicDetail } from '../api'
import { TracksView } from './MapPage'
import { AddedTopics } from './Settings'
import { TopicPage } from './TopicPage'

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

const topic = (id: string, name: string, track: string, extra: Partial<GraphTopic> = {}): GraphTopic => ({
  id, name, track_id: track, state: 'locked', edge: 0, target: 3, order: 0, added_on: null, added_from: null, ...extra,
})

const G: GraphData = {
  tracks: [
    { id: 'systems', name: 'Computer systems', description: '', weight: 1, order: 0 },
    { id: 'maths', name: 'Maths for ML', description: '', weight: 1, order: 1 },
  ],
  topics: [
    topic('sys-gpus', 'GPUs and accelerators', 'systems', { order: 0 }),
    topic('sys-roofline', 'The roofline model', 'systems', { order: 1, added_on: day(1), added_from: 'Research: speed' }),
    topic('sys-old', 'An older addition', 'systems', { order: 2, added_on: day(60), added_from: 'Curriculum research' }),
    topic('math-vectors', 'Vectors', 'maths', { state: 'frontier' }),
  ],
  edges: [],
}

describe('new topics on the Map', () => {
  it('counts as new for three weeks after it was added', () => {
    expect(isNew({ added_on: day(1) })).toBe(true)
    expect(isNew({ added_on: day(30) })).toBe(false)
    expect(isNew({ added_on: null })).toBe(false)
  })

  it('marks the track and the topic, and "Recently added" shows only those, opening folded tracks', () => {
    show(<TracksView g={G} />)
    expect(screen.getByText('1 new')).toBeTruthy()
    expect(screen.queryByText('The roofline model')).toBeNull() // its track is folded: nothing reachable yet
    fireEvent.click(screen.getByRole('button', { name: /Recently added · 1/ }))
    expect(screen.getByText('The roofline model')).toBeTruthy()
    expect(screen.getByText('New')).toBeTruthy()
    expect(screen.queryByText('GPUs and accelerators')).toBeNull()
    expect(screen.queryByText('An older addition')).toBeNull()
    expect(screen.queryByText('Vectors')).toBeNull()
  })
})

describe('added topics in Settings', () => {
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
  track: 'Computer systems', key_concepts: [], target: 3, edge: 0,
  levels: [1, 2, 3, 4, 5].map((level) => ({ level, description: `L${level}`, p: null, status: 'not started', inferred: false,
    next_review: null, confirmed: false })),
  prereqs: [{ id: 'sys-gpus', name: 'GPUs and accelerators', required: 2, edge: 0 }],
  unlocks: [], attempts: [], resources: [], explanation: null, leetcode: [], obsidian_uri: 'obsidian://open', projects: [],
  can_go_deeper: false, added_on: '2026-10-27', added_from: 'Research: speed', goal: false,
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
    fireEvent.click(screen.getByRole('button', { name: /Make it a goal/ }))
    expect(await screen.findByRole('button', { name: /Your goal/ })).toBeTruthy()
    expect(screen.getByText(/Your goal: daily sessions take these first/)).toBeTruthy()
  })
})
