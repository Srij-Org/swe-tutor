// Disputing a written answer's grade: Opus marks it again, and the screen then shows the new mark
// (its feedback, and the level it learned) as if it had been marked so from the start.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult } from '../../api'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { ItemStep } from './ItemStep'

let regraded: Record<string, unknown>

const missed = result(0.3, { feedback: { verdict: 'incorrect', feedback: 'Misses the second point.' } })
const replayed = result(0.9, {
  feedback: { verdict: 'correct', feedback: 'Both points covered.' },
  mastery: { level: 2, p: 0.86, mastered: true },
  newly_mastered: true,
})

beforeEach(() => {
  regraded = { score: 0.9, previous: 0.3, feedback: replayed.feedback, reply: replayed }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    if (url.endsWith('/answer')) return json(missed)
    if (url.endsWith('/attempts/99/dispute')) return json(regraded)
    return json([])
  }))
})

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: true, setOpen: vi.fn() } as unknown as TutorThread

async function answerAndDispute(whileWriting?: () => void) {
  const onAnswered = vi.fn<(r: AnswerResult) => void>()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ItemStep data={itemStep(item('short'))} sessionId={1} tutor={tutor} onAnswered={onAnswered} onContinue={vi.fn()}
          onDraftChange={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: 'It overwrites, and the old text is gone' } })
  fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
  fireEvent.keyDown(document.body, { key: '3' })
  fireEvent.keyDown(document.body, { key: '3' })
  fireEvent.click(await screen.findByRole('button', { name: 'Dispute grade' }))
  whileWriting?.()
  fireEvent.change(screen.getByLabelText('Why you think the grade is wrong'), { target: { value: 'I said both' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask for a re-grade' }))
  await screen.findByText(/Re-graded: 30% → 90%/)
  return onAnswered
}

describe('disputing a grade', () => {
  it('shows the new mark, and tells the page what the answer now counts for', async () => {
    const onAnswered = await answerAndDispute()
    expect(await screen.findByText('Both points covered.')).toBeTruthy()
    expect(screen.queryByText('Misses the second point.')).toBeNull()
    expect(onAnswered).toHaveBeenLastCalledWith(replayed) // the level it learned, the countdown
  })

  it('says the note points to the answer, and can’t add to it', async () => {
    await answerAndDispute(() => {
      expect(screen.getByText(/marked again exactly as you wrote it/).textContent).toMatch(/anything new here can’t earn marks/)
      expect(screen.getByRole('textbox', { name: 'Why you think the grade is wrong' }).getAttribute('placeholder')).toMatch(/Where does your answer say it/)
    })
  })

  it('shows the new feedback for an answer that could only be corrected, without counting it again', async () => {
    regraded = { ...regraded, reply: null }
    const onAnswered = await answerAndDispute()
    expect(await screen.findByText('Both points covered.')).toBeTruthy()
    expect(onAnswered).toHaveBeenCalledTimes(1) // only the first mark
  })
})
