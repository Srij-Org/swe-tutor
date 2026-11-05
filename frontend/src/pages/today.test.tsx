// Today, beside the brain: the launch block says what today's session holds, Enter starts it when
// nothing else has the keyboard, and the counter under the brain says how much of it is lit.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainData, Today } from '../api'
import { TodayPage } from './Today'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const TODAY = {
  streak: 3, minutes_today: 0, minutes_this_week: 40, weekly_target_minutes: 300, due_reviews: 9, due_tomorrow: 2,
  frontier: [{ topic_id: 'py-gen', name: 'Generators', level: 1, target: 3, track: 'Python', in_progress: false, toward_goal: false }],
  goals: [], open_session: null, diagnosed_tracks: [], tracks: [], leetcode_due: 0, leetcode_next: [], project: null,
  path_next: null, budget: { spent: 0, budget: 20, warn: false, exceeded: false }, api_key: true, onboarded: true,
  topics_done: 0, topics_total: 3, pace: null, resting: [],
} as unknown as Today

const BRAIN = { tracks: [], topics: [], edges: [], summary: { lit: 61, total: 224, cooling: 9 } } as unknown as BrainData

let posted: string[]

beforeEach(() => {
  posted = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted.push(url)
        return json({ session_id: 42 })
      }
      if (url.endsWith('/today')) return json(TODAY)
      if (url.endsWith('/brain')) return json(BRAIN)
      if (url.includes('/catchups')) return json([])
      if (url.endsWith('/graph')) return json({ tracks: [], topics: [], edges: [] })
      if (url.endsWith('/progress')) return json({ hero: { this_week: { learned: 4 } }, daily_minutes: [] })
      if (url.includes('/prepare')) return json({ total_steps: 0, ready_steps: 0 })
      return json({})
    }),
  )
})

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<TodayPage />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Today', () => {
  it("says what today's session holds and how much of the brain is lit", async () => {
    show()
    expect(await screen.findByRole('button', { name: /Start session/ })).toBeTruthy()
    expect(screen.getByText(/9 reviews due, mixed across topics\. New: Generators\./)).toBeTruthy()
    expect(await screen.findByText('topics lit')).toBeTruthy()
    expect(screen.getByText('61')).toBeTruthy()
  })

  it('starts the session on Enter when nothing else has the keyboard', async () => {
    show()
    await screen.findByRole('button', { name: /Start session/ })
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(posted.some((u) => u.endsWith('/sessions/daily'))).toBe(true)
  })

  it('leaves Enter to a focused button', async () => {
    show()
    const chip = (await screen.findAllByRole('radio'))[0]
    chip.focus()
    fireEvent.keyDown(chip, { key: 'Enter' })
    await waitFor(() => expect(screen.getByRole('button', { name: /Start session/ })).toBeTruthy())
    expect(posted).toEqual([])
  })
})

describe('interview drills on Today', () => {
  it('suggests a drill per active application and starts it', async () => {
    Object.assign(TODAY, {
      interviews: [{ id: 3, company: 'Acme AI', role: 'Backend Engineer', due: 2, rounds: ['coding', 'design'], weakest: 'design',
        open_session_id: null }],
    })
    show()
    expect(await screen.findByText('Interview drills')).toBeTruthy()
    expect(screen.getByText(/Starts on system design · 2 re-solves due/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start drill' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(posted.some((u) => u.endsWith('/interviews/3/drill'))).toBe(true)
    delete (TODAY as { interviews?: unknown }).interviews
  })
})
