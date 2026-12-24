// A written answer's rubric points: a point mostly met shows as met (its note says what to add),
// apart from one only partly met. And why a near miss has the mark it has: it was marked twice.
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
        { point: 'Says how keys share a slot', met: 'mostly', note: 'name `chaining` or probing' },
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
    const note = screen.getByText('chaining', { selector: 'code' }) // code in it is drawn as code
    expect(note.closest('li')!.textContent).toContain('Says how keys share a slot · name chaining or probing')
  })
})

describe('a near miss marked twice', () => {
  const show = (score: number, marks?: [number, number]) =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <FeedbackView result={{ score, mastery: null, newly_mastered: false, knocked_out: [], feedback: { feedback: 'Close.', marks } } as unknown as AnswerResult}
            kind="short" level={2} topic={{ id: 'dsa-arrays-hashing', track_id: 'dsa' }} onContinue={() => {}} diagnostic={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    )

  it('says so, with both marks', () => {
    show(0.838, [0.75, 0.925])
    expect(screen.getByText('Close to right, so it was marked twice: 75% and 93%. Your mark is the average.')).toBeTruthy()
  })

  it('says when they agreed, and nothing about an answer marked once', () => {
    const { unmount } = show(0.75, [0.75, 0.75])
    expect(screen.getByText('Close to right, so it was marked twice: 75% both times.')).toBeTruthy()
    unmount()
    show(0.55)
    expect(screen.queryByText(/marked twice/)).toBeNull()
  })
})
