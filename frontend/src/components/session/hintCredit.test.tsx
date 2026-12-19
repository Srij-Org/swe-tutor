// What help before answering cost, said under a right answer's marks.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { AnswerResult } from '../../api'
import { FeedbackView } from './ItemStep'

const show = (over: Partial<AnswerResult>) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <FeedbackView
          result={{ score: 0.84, mastery: null, newly_mastered: false, knocked_out: [], feedback: { verdict: 'correct', feedback: 'Yes.' }, ...over } as unknown as AnswerResult}
          kind="scenario" level={4} topic={{ id: 'agt-coding-with-agents', track_id: 'agentic' }} onContinue={() => {}} diagnostic={false} />
      </MemoryRouter>
    </QueryClientProvider>,
  )

describe('what a hint cost', () => {
  it('says a right answer counted for less', () => {
    show({ tutor_help: 1 })
    expect(screen.getByText(/counted for a little less: it took 1 hint\./)).toBeTruthy()
    expect(screen.queryByText(/too many/)).toBeNull()
  })

  it('says when there were too many to show the idea', () => {
    show({ tutor_help: 3, led: true })
    expect(screen.getByText(/it took 3 hints\..*too many/)).toBeTruthy()
  })

  it('says nothing without help, or about a miss', () => {
    show({ tutor_help: 0 })
    show({ tutor_help: 2, score: 0.5 })
    expect(screen.queryByText(/counted for a little less/)).toBeNull()
  })
})
