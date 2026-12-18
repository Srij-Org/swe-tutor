// The depth plan from the learner's side: setting it in Plan, Today saying when new topics wait,
// and Keep going at the end of a session (never stuck with nothing to do).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '../../api'
import { DepthPlanCard } from '../../pages/Plan'
import { CompleteView } from '../session/LessonStep'
import { PaceLine } from './PaceLine'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
let calls: { url: string; method: string; body: unknown }[]

beforeEach(() => {
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.endsWith('/graph')) return json({ tracks: [{ id: 'ai-eng', name: 'AI and LLM engineering' }, { id: 'python', name: 'Python' }, { id: 'repo-x', name: 'X' }], topics: [], edges: [] })
    if (url.endsWith('/sessions/daily')) return json({ session_id: 42, steps: 5 })
    if (url.includes('/codebases/')) return json({ session_id: 43, steps: 4 })
    if (url.endsWith('/today')) return json({ streak: 0 })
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
  it('saves the deep areas and the open-topic limit', async () => {
    wrap(<DepthPlanCard plan={null} />)
    fireEvent.click(screen.getByText('Use a depth plan'))
    fireEvent.click(await screen.findByRole('button', { name: 'AI and LLM engineering' }))
    expect(screen.queryByRole('button', { name: 'X' })).toBeNull() // a codebase you study isn't an area
    fireEvent.change(screen.getByLabelText('Open topics at most'), { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save depth plan' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true))
    const put = calls.find((c) => c.method === 'PUT')!
    expect(put.body).toEqual({ settings: { depth_plan: { deep_tracks: ['ai-eng'], deep_level: 4, breadth_level: 3, deep_weight: 1.5, wip_limit: 6 } } })
  })

  it('holds deep areas to four: more chosen before must come down first', async () => {
    const five = ['python', 'b', 'c', 'd', 'e']
    wrap(<DepthPlanCard plan={{ deep_tracks: five, deep_level: 4, breadth_level: 3, deep_weight: 1.5, wip_limit: 8 }} />)
    const ai = await screen.findByRole('button', { name: 'AI and LLM engineering' })
    expect(isOff(ai)).toBe(true)
    screen.getByText(/5 chosen: pick up to 4/)
    fireEvent.change(screen.getByLabelText('Open topics at most'), { target: { value: '6' } })
    expect(isOff(screen.getByRole('button', { name: 'Save depth plan' }))).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Python' }))
    expect(isOff(screen.getByRole('button', { name: 'Save depth plan' }))).toBe(false)
    expect(isOff(ai)).toBe(true) // four are chosen: one goes out before another comes in
  })

  it('turns it off again', async () => {
    wrap(<DepthPlanCard plan={{ deep_tracks: ['ai-eng'], deep_level: 4, breadth_level: 3, deep_weight: 1.5, wip_limit: 8 }} />)
    fireEvent.click(screen.getByText('Use a depth plan'))
    fireEvent.click(screen.getByRole('button', { name: 'Save depth plan' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ settings: { depth_plan: null } }))
  })
})

describe('Today', () => {
  const pace = { new_topics: 0, levels: 2, new_recently: false }
  it('says when new topics wait for open ones to go deeper', () => {
    render(<MemoryRouter><PaceLine pace={pace} resting={[]} wip={{ open: 9, limit: 8, paused: true }} /></MemoryRouter>)
    expect(screen.getByText(/New topics wait while 9 are open/)).toBeTruthy()
    expect(screen.queryByText(/always start one/)).toBeNull()
  })
  it('says nothing about it below the limit', () => {
    render(<MemoryRouter><PaceLine pace={pace} resting={[]} wip={{ open: 3, limit: 8, paused: false }} /></MemoryRouter>)
    expect(screen.queryByText(/New topics wait/)).toBeNull()
  })
})

describe('the end of a session', () => {
  const summary = { questions: 10, correct: 8, minutes: 30, topics: [] } as unknown as SessionSummary
  it('offers to keep going with another quarter hour of what comes next', async () => {
    wrap(<CompleteView summary={summary} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keep going · 15 min' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.url.endsWith('/sessions/daily'))?.body).toEqual({ minutes: 15, more: true })
  })
  it('after a codebase session, keeps going on that codebase', async () => {
    const repo = { slug: 'news-analyser', name: 'News Analyser', prep: false }
    wrap(<CompleteView summary={{ ...summary, repo }} />)
    expect(screen.getByRole('button', { name: 'Something else · 15 min' })).toBeTruthy() // the daily plan stays a click away
    fireEvent.click(screen.getByRole('button', { name: 'Keep going on News Analyser' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.url).toMatch(/\/codebases\/news-analyser\/session$/)
  })
  it('after interview prep on a codebase, keeps going with its prep', async () => {
    wrap(<CompleteView summary={{ ...summary, repo: { slug: 'news-analyser', name: 'News Analyser', prep: true } }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Keep going on News Analyser' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.url).toMatch(/\/codebases\/news-analyser\/prep\/session$/)
  })
  it('not after a diagnostic', () => {
    wrap(<CompleteView summary={{ ...summary, known: [] } as SessionSummary} />)
    expect(screen.queryByRole('button', { name: /Keep going/ })).toBeNull()
  })
})
