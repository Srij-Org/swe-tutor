// A daily session's LeetCode problem as you use it: open it on LeetCode, paste the accepted
// solution, read the review, continue; or "Not today".
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LeetCodeProblem, Step, StepInfo } from '../../api'
import { writeDraft } from '../../drafts'
import { expectAccessible } from '../../test/axe'
import { fakeServer } from '../../test/fakeServer'
import { LeetCodeStep } from './LeetCodeStep'

const problem: LeetCodeProblem = {
  slug: 'contains-duplicate', title: 'Contains Duplicate', difficulty: 'Easy', pattern: 'Arrays & Hashing',
  topic_id: 'dsa-arrays-hashing', premium: false, status: 'todo', url: 'https://leetcode.com/problems/contains-duplicate/',
  review: {}, unlocked: true, unlocks_at: 1, due: null, solved_at: null,
}
const review = { score: 0.9, feedback: 'Clean use of a set.', verdict: 'correct' }

function step(extra: Partial<StepInfo> = {}): Extract<Step, { type: 'leetcode' }> {
  return {
    type: 'leetcode',
    step: { type: 'leetcode', topic_id: problem.topic_id, level: 3, slug: problem.slug, resolve: false, ...extra },
    topic: { id: problem.topic_id, name: 'Arrays and hashing', track: 'dsa' } as never,
    problem,
    progress: { done: 0, total: 1, minutes_left: 25, past: 0 } as never,
  }
}

function show(data = step()) {
  const onContinue = vi.fn()
  const onSkip = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LeetCodeStep data={data} sessionId={4} onContinue={onContinue} onSkip={onSkip} />
    </QueryClientProvider>,
  )
  return { onContinue, onSkip }
}

describe('LeetCodeStep', () => {
  it('points out to LeetCode, takes the pasted solution and shows its review', async () => {
    const server = fakeServer([
      [/\/sessions\/4\/leetcode$/, () => step({ review, next_resolve: '2026-12-05T10:00:00Z' })],
    ])
    const { onContinue } = show()
    expect(screen.getByRole('link', { name: /Open Contains Duplicate on LeetCode/ }).getAttribute('href')).toBe(problem.url)
    await expectAccessible()
    const review_ = screen.getByRole('button', { name: 'Get review' })
    expect((review_ as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Your solution'), { target: { value: 'return len(set(nums)) < len(nums)' } })
    fireEvent.change(screen.getByLabelText('Minutes taken'), { target: { value: '12' } })
    fireEvent.click(review_)
    expect(await screen.findByText('Score: 90%')).toBeTruthy()
    expect(screen.getByText('Clean use of a set.')).toBeTruthy()
    expect(server.sent(/\/leetcode$/)).toEqual([{ code: 'return len(set(nums)) < len(nums)', minutes: 12, used_help: false }])
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onContinue).toHaveBeenCalled()
  })

  it('keeps all you filled in when you leave and come back, until it is reviewed', async () => {
    fakeServer([[/\/sessions\/4\/leetcode$/, () => step({ review, next_resolve: '2026-12-05T10:00:00Z' })]])
    show()
    fireEvent.change(screen.getByLabelText('Your solution'), { target: { value: 'return set(nums)' } })
    fireEvent.change(screen.getByLabelText('Minutes taken'), { target: { value: '25' } })
    fireEvent.click(screen.getByLabelText(/I looked at/))
    cleanup()
    show()
    expect((screen.getByLabelText('Your solution') as HTMLTextAreaElement).value).toBe('return set(nums)')
    expect((screen.getByLabelText('Minutes taken') as HTMLInputElement).value).toBe('25')
    expect((screen.getByLabelText(/I looked at/) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Get review' }))
    await screen.findByText('Score: 90%')
    cleanup()
    show()
    expect((screen.getByLabelText('Minutes taken') as HTMLInputElement).value).toBe('')
  })

  it('still finds a solution kept by an older version of the app', () => {
    writeDraft(`leetcode:${problem.slug}`, 'return True')
    fakeServer()
    show()
    expect((screen.getByLabelText('Your solution') as HTMLTextAreaElement).value).toBe('return True')
  })

  it('says to re-solve from scratch when it comes back', () => {
    fakeServer()
    show(step({ resolve: true }))
    expect(screen.getByText(/Re-solve it from scratch/)).toBeTruthy()
  })

  it('shows the review again when the step is reopened after answering', () => {
    fakeServer()
    show(step({ review, next_resolve: '2026-12-05T10:00:00Z' }))
    expect(screen.getByText('Score: 90%')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Get review' })).toBeNull()
  })

  it('"Not today" skips it', () => {
    fakeServer()
    const { onSkip } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Not today' }))
    expect(onSkip).toHaveBeenCalled()
  })
})
