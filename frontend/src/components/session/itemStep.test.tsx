// The question screen as you use it: keys to pick and submit (two presses), the feedback, and
// continuing, against a faked server.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult, ItemPayload } from '../../api'
import { item, itemStep, result } from '../../test/fixtures'
import { noteWait, usualWait } from '../../waits'
import type { TutorThread } from '../Tutor'
import { ItemStep, MISS_HOLD_MS } from './ItemStep'

let answer: AnswerResult
let sent: Record<string, unknown>[]

beforeEach(() => {
  answer = result(1.0)
  sent = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/answer')) {
      sent.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
})

afterEach(() => vi.useRealTimers())

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: true, setOpen: vi.fn() } as unknown as TutorThread

function show(it: ItemPayload, context = 'practice') {
  const onAnswered = vi.fn()
  const onContinue = vi.fn()
  const onTestout = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ItemStep data={itemStep(it, context)} sessionId={1} tutor={tutor} onAnswered={onAnswered} onContinue={onContinue}
          onTestout={onTestout} onDraftChange={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onAnswered, onContinue, onTestout }
}

const key = (k: string, target: Element = document.body, extra: KeyboardEventInit = {}) =>
  fireEvent.keyDown(target, { key: k, ...extra })

describe('answering a multiple-choice question by keyboard', () => {
  it('needs two presses to submit, sends the choice and confidence, then Enter continues', async () => {
    const { onAnswered, onContinue } = show(item('mcq'))
    key('b')
    key('3')
    expect(sent).toHaveLength(0) // the first press only highlights
    expect(screen.getByText(/press it again to confirm/)).toBeTruthy()
    key('3')
    await waitFor(() => expect(onAnswered).toHaveBeenCalled())
    expect(sent[0]).toMatchObject({ response: { choice: 1 }, confidence: 3, dont_know: false })
    await screen.findByText('Correct')
    key('Enter')
    expect(onContinue).toHaveBeenCalled()
  })

  it('offers a test-out after a lesson that all went right, and Enter still just continues', async () => {
    answer = result(1, { testout_offer: { level: 3 } })
    const { onContinue, onTestout } = show(item('mcq'), 'check')
    key('b')
    key('3')
    key('3')
    expect(await screen.findByText(/two harder level 3 questions/)).toBeTruthy()
    key('Enter')
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onTestout).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Test out' }))
    expect(onTestout).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ card: true, questions: 2 }, /explained another way, with 2 easier questions, and then it's left until tomorrow/],
    [{ card: false, questions: 0 }, /It comes back tomorrow, and your session moves on/],
    [{ done: true as const }, /That's enough on this for today/],
  ])('says why a level is being left for today (%o)', async (pause, words) => {
    answer = result(0, { pause })
    show(item('mcq'))
    key('b')
    key('3')
    key('3')
    expect(await screen.findByText(words)).toBeTruthy()
  })

  it("can't submit before an answer is picked", () => {
    show(item('mcq'))
    key('3')
    key('3')
    expect(sent).toHaveLength(0)
  })

  it("I don't know, twice, sends no answer", async () => {
    answer = result(0, { feedback: { verdict: 'dont_know' } })
    show(item('mcq'))
    key('0')
    key('0')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ dont_know: true, confidence: null, response: {} })
  })

  it("I don't know, pressed once, suggests a hint first; a hint taken disarms it", () => {
    vi.mocked(tutor.send).mockReturnValueOnce(true) // the tutor takes the hint request
    show(item('mcq'))
    key('0')
    expect(screen.getByText(/or H for a hint first/)).toBeTruthy()
    key('h')
    expect(screen.queryByText(/press it again to confirm/)).toBeNull()
    key('0') // armed again after a hint: no second suggestion
    expect(screen.getByText(/press it again to confirm/)).toBeTruthy()
    expect(screen.queryByText(/hint first/)).toBeNull()
    expect(sent).toHaveLength(0)
  })

  it("doesn't suggest a hint where there are none (the diagnostic)", () => {
    show(item('mcq'), 'diagnostic')
    key('0')
    expect(screen.getByText(/press it again to confirm/)).toBeTruthy()
    expect(screen.queryByText(/hint first/)).toBeNull()
  })

  it('a wrong answer says so, without blaming', async () => {
    answer = result(0)
    show(item('mcq'))
    key('a')
    key('2')
    key('2')
    await screen.findByText('Not quite')
    expect(document.querySelector('.animate-shake')).toBeNull()
  })
})

describe('a two-tier question', () => {
  it('letters pick the answer, then the reason; Esc goes back to the answer', async () => {
    show(item('two_tier'))
    key('b') // answer B
    key('a') // reason A
    key('Escape')
    key('c') // answer C, not a reason
    key('d') // reason D
    key('4')
    key('4')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ response: { choice: 2, reason: 3 }, confidence: 4 })
  })
})

describe('typing an answer', () => {
  it("number keys type in the box, and ⌘↵ leaves it so they submit", async () => {
    show(item('numeric'))
    const box = screen.getByRole('textbox')
    fireEvent.change(box, { target: { value: '120' } })
    key('3', box)
    key('3', box)
    expect(sent).toHaveLength(0) // typing, not submitting
    key('Enter', box, { metaKey: true })
    expect(screen.getByText(/Press 1–4, then the same key again/)).toBeTruthy()
    key('2')
    key('2')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ response: { text: '120' }, confidence: 2 })
  })

  it('says what earns the marks before you answer', () => {
    show(item('predict_output'))
    expect(screen.getByText(/Only the output is marked/)).toBeTruthy()
  })

  it('says why an output with the right values is only partly right', async () => {
    answer = result(0.75, {
      feedback: { verdict: 'partially_correct', expected_output: '1.0\n', output_note: 'Right values, with a small slip.' },
    })
    show(item('predict_output'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '1' } })
    key('3')
    key('3')
    expect(await screen.findByText('Right values, with a small slip.')).toBeTruthy()
    expect(screen.getByText('Actual output')).toBeTruthy()
  })
})

describe('a slow marking', () => {
  it('says it is still marking after 10 s, and after a minute that the answer is kept', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
    show(item('mcq'))
    key('a')
    key('3')
    key('3')
    await act(() => vi.advanceTimersByTimeAsync(0)) // act: what the last tick changed is on the page before we look
    expect(screen.getByText('Marking your answer…')).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByText(/Still marking: longer answers and close calls take a little while/)).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(50_000))
    expect(screen.getByText(/Still marking\. Your answer is kept here/)).toBeTruthy()
    vi.useRealTimers()
  })

  it('says how long yours usually take, by the kind of question, and learns from this one', async () => {
    for (const took of [7000, 7000, 20_000, 20_000]) noteWait('mark:short', took)
    vi.useFakeTimers({ shouldAdvanceTime: false })
    vi.mocked(fetch).mockImplementation(() => new Promise((ok) => setTimeout(() => ok(new Response(JSON.stringify(result(1)))), 6000)))
    show(item('short'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'It overwrites the file.' } })
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    expect(screen.getByText('Marking your answer, usually about 20 seconds.')).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(6100))
    expect(screen.getByText('Correct')).toBeTruthy()
    expect(usualWait('mark:short')).toBe(7)
  })

  it("says nothing of how long for an \"I don't know\", which nobody marks", async () => {
    for (let i = 0; i < 3; i++) noteWait('mark:short', 8000)
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
    show(item('short'))
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /I don't know/ }))
    expect(screen.getByText('Marking your answer…')).toBeTruthy()
  })

  it('after a minute, sends the same answer again and shows the mark that comes back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
    const usual = vi.mocked(fetch).getMockImplementation()!
    const sent: { body: string; signal?: AbortSignal | null }[] = []
    vi.mocked(fetch).mockImplementation((url, init) => {
      if (!String(url).endsWith('/answer')) return usual(url, init)
      sent.push({ body: String(init?.body), signal: init?.signal })
      // The first never comes back (until given up); the second is marked.
      if (sent.length === 1)
        return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
      return usual(url, init)
    })
    show(item('mcq'))
    key('a')
    key('3')
    key('3')
    await act(() => vi.advanceTimersByTimeAsync(59_000))
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull() // not before a minute
    await act(() => vi.advanceTimersByTimeAsync(2_000))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(screen.getByText('Marking your answer…')).toBeTruthy() // counting again
    for (let i = 0; i < 5 && !screen.queryByText('Correct'); i++) await vi.advanceTimersByTimeAsync(1)
    expect(screen.getByText('Correct')).toBeTruthy()
    expect(sent).toHaveLength(2)
    expect(sent[1].body).toBe(sent[0].body) // the very same answer
    expect(sent[0].signal?.aborted).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull() // giving up on the first isn't an error
    vi.useRealTimers()
  })
})

describe('the moment the mark arrives', () => {
  it('puts focus on the verdict, and after a miss Enter waits a moment before moving on', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false })
    answer = result(0.2, { feedback: { verdict: 'incorrect', explanation: '`>` overwrites the file.' } })
    const { onContinue } = show(item('mcq'))
    key('a')
    key('3')
    key('3')
    for (let i = 0; i < 5 && !screen.queryByText('Not quite'); i++) await vi.advanceTimersByTimeAsync(1)
    const verdict = screen.getByText('Not quite').closest('[tabindex="-1"]') as HTMLElement
    expect(verdict).toBeTruthy()
    expect(document.activeElement).toBe(verdict)
    key('Enter', verdict)
    expect(onContinue).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: /Continue/ }) as HTMLButtonElement).disabled).toBe(true)
    await act(() => vi.advanceTimersByTimeAsync(MISS_HOLD_MS + 50))
    expect((screen.getByRole('button', { name: /Continue/ }) as HTMLButtonElement).disabled).toBe(false)
    key('Enter', verdict)
    expect(onContinue).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it.each([
    [{ passed: true, level: 4, waits: false }, /levels 1–4 count as known, and reviews will bring them back/],
    [{ passed: true, level: 2, waits: true }, /level 1 counts as known.*Level 2 .* one more right answer on a later day/],
  ])('says what a passed test-out made known: %o', async (testout, said) => {
    answer = { ...result(1.0), testout }
    show(item('mcq'), 'testout')
    key('a')
    key('3')
    key('3')
    expect(await screen.findByText(said)).toBeTruthy()
  })

  it.each([
    [{ capped: true }, true],
    [{}, false],
  ])('says why code with a failing test stops at 75%%: %o', async (extra, says) => {
    const tests = Array.from({ length: 10 }, (_, i) => ({ name: `test_${i}`, passed: i > 0, message: '' }))
    answer = result(0.75, { feedback: { verdict: 'partially_correct', tests, passed: 9, total: 10, ...extra } })
    show(item('mcq'))
    key('a')
    key('3')
    key('3')
    expect(await screen.findByText('9/10 tests passed')).toBeTruthy()
    expect(!!screen.queryByText(/A failing test means it isn’t right yet, so the mark stops at 75%/)).toBe(says)
  })

  it('moves straight on from a right answer', async () => {
    const { onContinue } = show(item('mcq'))
    key('a')
    key('3')
    key('3')
    await screen.findByText('Correct')
    // The verdict takes focus once it's drawn: Enter from there moves on at once.
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/Correct/))
    key('Enter', document.activeElement!)
    expect(onContinue).toHaveBeenCalledTimes(1)
  })
})
