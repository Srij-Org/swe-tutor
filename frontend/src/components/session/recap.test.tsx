// The end-of-session recap: what the time went on, when the next reviews fall due, and the vault
// line only when the vault wrote.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '../../api'
import { CompleteView, dueNextText } from './LessonStep'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
let today: Record<string, unknown>
let vaultError: string | null

beforeEach(() => {
  today = { streak: 0, due_reviews: 0, due_tomorrow: 3 }
  vaultError = null
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/graph')) return json({ tracks: [], topics: [{ id: 't1', name: 'Hashing' }], edges: [] })
    if (url.endsWith('/today')) return json(today)
    if (url.endsWith('/status')) return json({ vault_error: vaultError })
    return json({})
  }))
})

function wrap(summary: SessionSummary) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CompleteView summary={summary} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const base = { questions: 0, correct: 0, minutes: 12, topics: ['t1'] } as unknown as SessionSummary

describe('the end of a session', () => {
  it('with no questions, has no "right" percentage and says what was studied', async () => {
    wrap(base)
    expect(screen.getByRole('heading', { name: 'You studied 1 topic' })).toBeTruthy()
    expect(screen.queryByText(/sweet spot/)).toBeNull()
  })
  it('with questions and nothing learned, says how many were practised', () => {
    wrap({ ...base, questions: 7, correct: 5 })
    expect(screen.getByRole('heading', { name: 'You practised 7 questions' })).toBeTruthy()
    expect(screen.getByText(/sweet spot/)).toBeTruthy()
  })
  it('says when the next reviews fall due', async () => {
    wrap(base)
    expect(await screen.findByText('Due next: 3 reviews tomorrow.')).toBeTruthy()
  })
  it('says the vault was updated only when it is writing', async () => {
    wrap(base)
    expect(await screen.findByText(/vault has been updated/)).toBeTruthy()
  })
  it('says nothing of the vault when it is failing', async () => {
    vaultError = 'Folder missing'
    wrap(base)
    await screen.findByText(/Due next/)
    expect(screen.queryByText(/vault has been updated/)).toBeNull()
  })
  it('carries on with a custom session for any length', async () => {
    const picks = { topics: ['t1'], tracks: [] }
    wrap({
      ...base,
      custom: { title: 'Hashing', picks, minutes: 45, style: 'quick', goal_done: 1, goal_total: 2, dropped: [], path_left: 3, minutes_left: 60, next: null },
    })
    const box = screen.getByRole('spinbutton', { name: 'Minutes for Hashing' })
    expect((box as HTMLInputElement).value).toBe('45')
    fireEvent.change(box, { target: { value: '70' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start Hashing' }))
    const sent = () => vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/sessions/custom'))
    await waitFor(() => expect(sent()).toBeTruthy())
    expect(JSON.parse(String(sent()![1]!.body))).toEqual({ ...picks, minutes: 70, style: 'quick' })
  })
})

describe('due next', () => {
  it('counts reviews waiting now first, then tomorrow', () => {
    expect(dueNextText({ due_reviews: 1, due_tomorrow: 4 })).toBe('Due next: 1 review waiting now.')
    expect(dueNextText({ due_reviews: 0, due_tomorrow: 0 })).toMatch(/nothing tomorrow/)
    expect(dueNextText(undefined)).toBeNull()
  })
})
