// A codebase's timed mock in the session: the timer, an answer recorded with its mark held
// back, and the debrief at the end.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CORRECT_SCORE, PARTLY_SCORE, type MockDebrief as Debrief } from '../../api'
import { item, itemStep } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { ItemStep } from './ItemStep'
import { clockText } from '../../text'
import { MockClock, MockDebrief } from './Mock'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const body = url.endsWith('/answer')
      ? { attempt_id: 5, item_id: 7, held: true, score: null, feedback: {}, mastery: null, newly_mastered: false, knocked_out: [] }
      : []
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
})

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: false, setOpen: vi.fn() } as unknown as TutorThread

describe('a timed mock', () => {
  it('counts down one timer, and says when time is up', () => {
    const deadline = '2026-11-20T10:30:00Z'
    const { rerender } = render(<MockClock mock={{ minutes: 45, deadline, started_at: '' }} now={Date.parse('2026-11-20T10:06:30Z')} />)
    expect(screen.getByRole('timer').textContent).toContain('23:30 left of 45 min')
    rerender(<MockClock mock={{ minutes: 45, deadline, started_at: '' }} now={Date.parse('2026-11-20T10:31:00Z')} />)
    expect(screen.getByRole('timer').textContent).toContain("Time's up")
    expect(clockText(3_725_000)).toBe('1:02:05')
  })

  it('records an answer without saying how it went, with no hints on offer', async () => {
    const onContinue = vi.fn()
    const step = itemStep(item('mcq'))
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ItemStep data={{ ...step, progress: { ...step.progress, mock: { minutes: 30, deadline: '2099-01-01T00:00:00Z', started_at: '' } } }} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={onContinue} onDraftChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('button', { name: /Hint/ })).toBeNull()
    fireEvent.keyDown(document.body, { key: 'b' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    expect(await screen.findByText(/Answer recorded/)).toBeTruthy()
    expect(screen.queryByText('Correct')).toBeNull()
    const next = screen.getByRole('button', { name: 'Next question' })
    await waitFor(() => expect(document.activeElement).toBe(next)) // Enter moves on, as it does from a marked answer
    fireEvent.click(next)
    await waitFor(() => expect(onContinue).toHaveBeenCalled())
  })

  it('debriefs every question: its mark, feedback, time, and the ones not reached', () => {
    const debrief: Debrief = {
      minutes: 45, took: 46.5, out_of_time: true, score: 0.42, right: 1, dropped: ['refactor'],
      questions: [
        { task: 'orient', item_id: 1, kind: 'locate', prompt: 'Where is an order saved?', score: 1, verdict: 'correct', feedback: '', missing: [], minutes: 2, budget: 3, reached: true, tests: null },
        { task: 'bugfix', item_id: 2, kind: 'change', prompt: 'Fix add.', score: 0.5, verdict: 'partial', feedback: 'The fix works; the plan named no test.', missing: ['Names a test'], minutes: 31, budget: 25, reached: true, tests: true },
        { task: 'defend', item_id: 3, kind: 'scenario', prompt: 'Defend the dataclass.', score: 0, verdict: null, feedback: '', missing: [], minutes: 0, budget: 8, reached: false, tests: null },
      ],
    }
    render(<MockDebrief debrief={debrief} />)
    expect(screen.getByText(/1 of 3 right · 46.5 of 45 min · ran out of time/)).toBeTruthy()
    expect(screen.getByText('Left out: Refactor.')).toBeTruthy()
    expect(screen.getByText('Tests passed')).toBeTruthy()
    expect(screen.getByText('The fix works; the plan named no test.')).toBeTruthy()
    expect(screen.getByText('Not reached')).toBeTruthy()
    expect(screen.getByText(/31 of 25 min/).className).toContain('text-warn') // over its budget
  })

  it('colours a mark as the rest of the app does: right, partly right, or missed', () => {
    const q = (score: number, item_id: number) => ({ task: 'knowledge', item_id, kind: 'short', prompt: 'Why?', score, verdict: null, feedback: '', missing: [], minutes: 2, budget: null, reached: true, tests: null })
    render(<MockDebrief debrief={{ minutes: 30, took: 6, out_of_time: false, score: 0.65, right: 1, dropped: [], questions: [q(CORRECT_SCORE, 1), q(PARTLY_SCORE, 2), q(PARTLY_SCORE - 0.05, 3)] }} />)
    expect(['80%', '60%', '55%'].map((t) => /text-(good|warn|bad)/.exec(screen.getByText(t).className)?.[1])).toEqual(['good', 'warn', 'bad'])
  })
})
