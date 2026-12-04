// A written answer's rubric points: a point mostly met shows as met (its note says what to add),
// apart from one only partly met.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { AnswerResult } from '../../api'
import { FeedbackView } from './ItemStep'

describe('rubric points', () => {
  it('shows a point mostly met as met, and one partly met as half', () => {
    const result = {
      score: 0.925, mastery: null, newly_mastered: false, knocked_out: [],
      feedback: { verdict: 'correct', feedback: 'Right.', points: [
        { point: 'Names a collision', met: 'yes', note: '' },
        { point: 'Says how keys share a slot', met: 'mostly', note: 'name chaining or probing' },
        { point: 'Says why it stays fast', met: 'partly', note: 'vague' },
      ] },
    } as unknown as AnswerResult
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <FeedbackView result={result} kind="short" level={2} topic={{ id: 'dsa-arrays-hashing', track_id: 'dsa' }}
            onContinue={() => {}} diagnostic={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByLabelText('Met')).toBeTruthy()
    expect(screen.getByLabelText('Mostly met')).toBeTruthy()
    expect(screen.getByLabelText('Partly met')).toBeTruthy()
    expect(screen.getByText(/name chaining or probing/)).toBeTruthy()
  })
})
