// The depth plan from the learner's side: setting it in Plan, Today saying when new topics wait,
// and Keep going at the end of a session (never stuck with nothing to do).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DepthPlan, SessionSummary } from '../../api'
import { DepthPlanCard } from '../../pages/Plan'
import { WithSettings } from '../Setting'
import { CompleteView } from '../session/LessonStep'
import { PaceLine } from './PaceLine'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
let calls: { url: string; method: string; body: unknown }[]
let plan: DepthPlan | null

beforeEach(() => {
  calls = []
  plan = null
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null
    calls.push({ url, method: init?.method ?? 'GET', body })
    if (url.endsWith('/settings')) {
      if (body) plan = body.settings.depth_plan
      return json({ settings: { depth_plan: plan }, models_available: [] })
    }
    if (url.endsWith('/graph')) return json({ tracks: [{ id: 'ai-eng', name: 'AI and LLM engineering' }, { id: 'python', name: 'Python' }, { id: 'repo-x', name: 'X' }], topics: [], edges: [] })
    if (url.endsWith('/sessions/daily')) return json({ session_id: 42, steps: 5 })
    if (url.includes('/codebases/')) return json({ session_id: 43, steps: 4 })
    if (url.endsWith('/today')) return json({ streak: 0 })
    if (url.endsWith('/prepare/status?minutes=15&more=true')) return json({ minutes: 32 })
    return json({})
  }))
})

function wrap(ui: React.ReactNode, at = '/') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/" element={ui} />
          <Route path="/session/:id" element={<p>Session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const isOff = (el: HTMLElement) => (el as HTMLButtonElement).disabled

describe('the depth plan in Plan', () => {
  const PLAN: DepthPlan = { deep_tracks: ['ai-eng'], deep_level: 4, breadth_level: 3, deep_weight: 1.5, wip_limit: 8 }
  const show = () => wrap(<WithSettings><DepthPlanCard /></WithSettings>)
  const saved = () => calls.filter((c) => c.method === 'PUT').map((c) => (c.body as { settings: { depth_plan: DepthPlan | null } }).settings.depth_plan)

  it("saves the deep areas and the open-topic limit, once you've finished with them", async () => {
    show()
    fireEvent.click(await screen.findByText('Use a depth plan'))
    fireEvent.click(await screen.findByRole('button', { name: 'AI and LLM engineering' }))
    expect(screen.queryByRole('button', { name: 'X' })).toBeNull() // a codebase you study isn't an area
    fireEvent.change(screen.getByLabelText('Open topics at most'), { target: { value: '6' } })
    expect(saved()).toEqual([])
    await waitFor(() => expect(saved()).toEqual([{ ...PLAN, wip_limit: 6 }]))
    expect(await screen.findByText('Saved')).toBeTruthy()
    // What topics aim at has changed, so every page asks again.
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/graph'))).toHaveLength(2))
  })

  it('holds deep areas to four: more chosen before must come down first', async () => {
    plan = { ...PLAN, deep_tracks: ['python', 'b', 'c', 'd', 'e'] }
    show()
    const ai = await screen.findByRole('button', { name: 'AI and LLM engineering' })
    expect(isOff(ai)).toBe(true)
    screen.getByText(/5 chosen: pick up to 4/)
    fireEvent.change(screen.getByLabelText('Open topics at most'), { target: { value: '6' } })
    fireEvent.blur(screen.getByLabelText('Open topics at most'))
    expect(saved()).toEqual([]) // five can't be saved
    fireEvent.click(screen.getByRole('button', { name: 'Python' }))
    expect(isOff(ai)).toBe(true) // four are chosen: one goes out before another comes in
    await waitFor(() => expect(saved()).toEqual([{ ...PLAN, deep_tracks: ['b', 'c', 'd', 'e'], wip_limit: 6 }]))
  })

  it('turns off, and on again as it was', async () => {
    plan = { ...PLAN, deep_level: 5 }
    show()
    fireEvent.click(await screen.findByText('Use a depth plan'))
    expect(screen.queryByLabelText('Open topics at most')).toBeNull()
    await waitFor(() => expect(saved()).toEqual([null]))
    fireEvent.click(screen.getByText('Use a depth plan'))
    await waitFor(() => expect(saved()[1]).toEqual({ ...PLAN, deep_level: 5 }))
  })
})

describe('Today', () => {
  const pace = { new_topics: 0, levels: 2, new_recently: false }
  it('says when new topics wait for open ones to go deeper', () => {
    render(<MemoryRouter><PaceLine pace={pace} resting={[]} wip={{ open: 9, limit: 8, paused: true }} /></MemoryRouter>)
    expect(screen.getByText(/New topics wait while 9 are open/)).toBeTruthy()
    expect(screen.queryByText(/always opens one/)).toBeNull()
  })
  it('says nothing about it below the limit', () => {
    render(<MemoryRouter><PaceLine pace={pace} resting={[]} wip={{ open: 3, limit: 8, paused: false }} /></MemoryRouter>)
    expect(screen.queryByText(/New topics wait/)).toBeNull()
  })
})

describe('the end of a session', () => {
  const summary = { questions: 10, correct: 8, minutes: 30, topics: [] } as unknown as SessionSummary
  it('offers to keep going with what comes next, and says about how long it takes', async () => {
    wrap(<CompleteView summary={summary} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Keep going · about 30 min K' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.url.endsWith('/sessions/daily'))?.body).toEqual({ minutes: 15, more: true })
  })
  it('after a codebase session, keeps going on that codebase', async () => {
    const repo = { slug: 'news-analyser', name: 'News Analyser', prep: false }
    wrap(<CompleteView summary={{ ...summary, repo }} />)
    expect(await screen.findByRole('button', { name: 'Something else · about 30 min' })).toBeTruthy() // the daily plan stays a click away
    fireEvent.click(screen.getByRole('button', { name: 'Keep going on News Analyser K' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST' && !c.url.endsWith('/prepare'))?.url).toMatch(/\/codebases\/news-analyser\/session$/)
  })
  it('after interview prep on a codebase, keeps going with its prep', async () => {
    wrap(<CompleteView summary={{ ...summary, repo: { slug: 'news-analyser', name: 'News Analyser', prep: true } }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keep going on News Analyser K' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.url).toMatch(/\/codebases\/news-analyser\/prep\/session$/)
  })
  it('not after a diagnostic', () => {
    wrap(<CompleteView summary={{ ...summary, known: [] } as SessionSummary} />)
    expect(screen.queryByRole('button', { name: /Keep going/ })).toBeNull()
  })
})
