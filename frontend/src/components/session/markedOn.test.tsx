// A case question says what it's marked on before you answer; a point it never asked for isn't marked.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { AnswerResult, ItemPayload } from '../../api'
import { fakeServer } from '../../test/fakeServer'
import { item, itemStep } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { FeedbackView, ItemStep } from './ItemStep'

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: false, setOpen: vi.fn() } as unknown as TutorThread
const page = (children: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>,
  )
const ask = (it: ItemPayload) =>
  page(<ItemStep data={itemStep(it)} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />)

describe('marked on', () => {
  it('is shown under a case question that has it, and nowhere else', () => {
    fakeServer()
    ask(item('scenario', { marked_on: ['what that costs you', 'when you’d run the eval'] }))
    expect(screen.getByText('Marked on: what that costs you · when you’d run the eval')).toBeTruthy()
  })

  it('keeps the general line for a question without it', () => {
    fakeServer()
    ask(item('short'))
    expect(screen.queryByText(/Marked on: /)).toBeNull()
  })

  it('shows a point the question never asked for as not marked', () => {
    page(
      <FeedbackView
        result={{ score: 1, mastery: null, newly_mastered: false, knocked_out: [], feedback: { verdict: 'correct', feedback: 'Yes.', points: [
          { point: 'Finds it', met: 'yes', note: '', asked: true }, { point: 'Undoes it', met: 'no', note: '', asked: false }] } } as unknown as AnswerResult}
        kind="scenario" level={4} topic={{ id: 'agt-coding-with-agents', track_id: 'agentic' }} onContinue={() => {}} diagnostic={false} />,
    )
    expect(screen.getByLabelText('Not marked')).toBeTruthy()
    expect(screen.queryByLabelText('Missed')).toBeNull()
    expect(screen.getByText(/didn’t ask for this/)).toBeTruthy()
  })
})
