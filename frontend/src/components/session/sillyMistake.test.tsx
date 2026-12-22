// "Silly mistake": a miss you misread, erased while its result is on screen, and the session moves on.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult } from '../../api'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { ItemStep } from './ItemStep'

let answer: AnswerResult
let calls: string[]
let slipStatus: number

const erased = { slips: 2 }

beforeEach(() => {
  answer = result(0)
  calls = []
  slipStatus = 200
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url)
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.endsWith('/answer')) return json(answer)
    if (url.endsWith('/attempts/99/slip'))
      return slipStatus === 200 ? json(erased) : json({ detail: 'Only the answer on screen can be marked as a silly mistake.' }, slipStatus)
    return json([])
  }))
})

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: true, setOpen: vi.fn() } as unknown as TutorThread

async function answerWith(context = 'practice') {
  const onSlipped = vi.fn<() => void>()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ItemStep data={itemStep(item('mcq'), context)} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()}
          onDraftChange={vi.fn()} onSlipped={onSlipped} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.keyDown(document.body, { key: 'b' })
  fireEvent.keyDown(document.body, { key: '3' })
  fireEvent.keyDown(document.body, { key: '3' })
  await waitFor(() => expect(calls.some((u) => u.endsWith('/answer'))).toBe(true))
  return onSlipped
}

describe('marking a miss as a silly mistake', () => {
  it('is offered on a miss, erases it, then moves on', async () => {
    const onSlipped = await answerWith()
    fireEvent.click(await screen.findByRole('button', { name: 'Silly mistake' }))
    await waitFor(() => expect(onSlipped).toHaveBeenCalled())
    expect(calls).toContainEqual(expect.stringMatching(/\/attempts\/99\/slip$/))
  })

  it('is one stop for the Tab key, and says what it does there', async () => {
    await answerWith()
    const button = await screen.findByRole('button', { name: 'Silly mistake' })
    expect(button.parentElement?.closest('[tabindex="0"]')).toBeNull()
    expect(button.parentElement?.querySelector('[role="tooltip"]')?.textContent).toMatch(/Misread it/)
  })

  it('is offered on a review and a partly right answer too', async () => {
    answer = result(0.7, { feedback: { verdict: 'partially_correct' } })
    await answerWith('review')
    expect(await screen.findByRole('button', { name: 'Silly mistake' })).toBeTruthy()
  })

  it('is not offered on a right answer', async () => {
    answer = result(1)
    await answerWith()
    await screen.findByText('Correct')
    expect(screen.queryByRole('button', { name: 'Silly mistake' })).toBeNull()
  })

  it("is not offered after I don't know", async () => {
    answer = result(0, { feedback: { verdict: 'dont_know' } })
    await answerWith()
    await screen.findByText(/here's the answer/)
    expect(screen.queryByRole('button', { name: 'Silly mistake' })).toBeNull()
  })

  it('is not offered on a diagnostic question', async () => {
    await answerWith('diagnostic')
    await waitFor(() => expect(calls.some((u) => u.endsWith('/answer'))).toBe(true))
    expect(screen.queryByRole('button', { name: 'Silly mistake' })).toBeNull()
  })

  it('shows why it failed beside the button, and stays put', async () => {
    slipStatus = 400
    const onSlipped = await answerWith()
    fireEvent.click(await screen.findByRole('button', { name: 'Silly mistake' }))
    expect(await screen.findByText(/Only the answer on screen/)).toBeTruthy()
    expect(onSlipped).not.toHaveBeenCalled()
  })
})
