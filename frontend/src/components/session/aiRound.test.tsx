// An AI-allowed coding round as you use it: the AI assistant beside the project (the `pair:` thread,
// sent your files, never a hint), editing a file, running the tests (kept for the marker), then
// submitting your changes with your explanation; and the assistant in a company's AI-allowed drill.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult, InterviewInfo, ItemPayload } from '../../api'
import { expectAccessible } from '../../test/axe'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { InterviewStep } from './InterviewStep'

vi.mock('../CodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Code" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

const FILES = {
  'client/__init__.py': '',
  'client/fetch.py': 'def fetch(url, transport):\n    return transport.get(url)\n',
}

let chats: Record<string, unknown>[]
let runs: Record<string, unknown>[]
let sent: Record<string, unknown>[]
let replies: AnswerResult[]

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const streamed = (text: string) => new Response(new TextEncoder().encode(`data: ${JSON.stringify({ text })}\n\n`), { status: 200 })

beforeEach(() => {
  chats = []
  runs = []
  sent = []
  replies = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/tutor/chat')) {
      chats.push(JSON.parse(String(init?.body)))
      return streamed('Catch TransientError only, then sleep base_delay * 2**attempt.')
    }
    if (url.endsWith('/ai-round/run')) {
      runs.push(JSON.parse(String(init?.body)))
      return json({ ran: true, passed: false, timed_out: false, output: '1 failed', error: '', count: { passed: 0, total: 1 }, runs: runs.length })
    }
    if (url.endsWith('/answer')) {
      sent.push(JSON.parse(String(init?.body)))
      return json(replies.shift())
    }
    return json([])
  }))
})

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: false, setOpen: vi.fn() } as unknown as TutorThread

const info = (extra: Partial<InterviewInfo> = {}): InterviewInfo => ({
  round: 'coding', round_name: 'Coding', company: 'Practice', provenance: 'general', source: {}, minutes: 40,
  round_minutes: 40, can_run_code: true, ai_allowed: true, has_examples: true, primer: null, follow_ups: [],
  max_follow_ups: 0, stage: null, stage_name: null, linkout: null, strictness: 1, resolve: false, ladder: null,
  ai_round: { files: FILES, example_tests: 'def test_example():\n    assert True\n', runs: 0 }, ...extra,
})

function show(it: ItemPayload, i: InterviewInfo) {
  const onAnswered = vi.fn()
  const data = itemStep(it, 'interview')
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <InterviewStep data={{ ...data, interview: i }} sessionId={3} tutor={tutor} onAnswered={onAnswered}
          onContinue={vi.fn()} onDraftChange={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onAnswered, container: view.container }
}

describe('an AI-allowed round', () => {
  it('asks the assistant with your project, runs the tests, and submits your changes with your explanation', async () => {
    replies = [result(0.85, { feedback: { verdict: 'correct', feedback: 'You steered it well.', points: [
      { point: 'Checked the work yourself: ran tests, tried edge cases, read the code', met: 'yes', note: 'two runs', tier: 1, counted: true, under: null },
    ], tests: [{ name: 'test_backoff', passed: true, message: '' }], passed: 7, total: 7 } })]
    const { onAnswered, container } = show(item('code', { id: 7, prompt: 'Make fetch retry transient failures.' }), info())
    expect(screen.queryByRole('button', { name: /Hint/ })).toBeNull() // the assistant replaces hints here

    // Edit the project, then ask the assistant: it's sent the whole project, on the pair thread.
    expect(screen.getByRole('tab', { name: 'client/fetch.py' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'def fetch(url, transport):\n    pass  # mine\n' } })
    fireEvent.click(screen.getByRole('button', { name: /AI assistant/ }))
    expect(screen.getByText(/never a hint/)).toBeTruthy()
    expect(screen.getByText(/Your coding assistant for this round/)).toBeTruthy() // not the tutor's "press H for a hint"
    expect(screen.getByRole('button', { name: 'Close ai assistant' })).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText(/Ask the AI assistant/), { target: { value: 'Which errors should retry?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(chats).toHaveLength(1))
    expect(chats[0]).toMatchObject({ thread: 'pair:7', message: 'Which errors should retry?', hint_level: 0 })
    expect(chats[0].draft).toContain('# client/fetch.py\ndef fetch(url, transport):\n    pass  # mine')
    expect(await screen.findByText(/Catch TransientError only/)).toBeTruthy()

    // Run the tests with one of your own: only changed files go, and the run is counted.
    fireEvent.change(screen.getByLabelText('Your own tests'), { target: { value: 'def test_mine():\n    assert False\n' } })
    fireEvent.click(screen.getByRole('button', { name: /Run tests/ }))
    expect(await screen.findByText('0/1 passed')).toBeTruthy()
    expect(runs[0]).toEqual({ files: { 'client/fetch.py': 'def fetch(url, transport):\n    pass  # mine\n' }, tests: 'def test_mine():\n    assert False\n' })
    expect(screen.getByText('Run 1 this round')).toBeTruthy()

    // Submitting needs your explanation; then the files you changed go with it.
    const sure = screen.getByRole('button', { name: 'Fairly sure' }) as HTMLButtonElement
    expect(sure.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Your explanation'), { target: { value: 'Retry transient errors only; checked the cap.' } })
    expect(sure.disabled).toBe(false)
    fireEvent.click(sure)
    fireEvent.click(sure)
    expect(await screen.findByText('A strong answer')).toBeTruthy()
    expect(sent[0]).toMatchObject({
      response: { files: { 'client/fetch.py': 'def fetch(url, transport):\n    pass  # mine\n' }, text: 'Retry transient errors only; checked the cap.' },
      confidence: 3,
      hints_used: 0,
    })
    expect(onAnswered).toHaveBeenCalledTimes(1)
    expect(screen.getByText('two runs')).toBeTruthy()
    await expectAccessible(container)
  })
})

describe('a company coding drill that allows AI', () => {
  it('opens the assistant beside the code, sent your code so far', async () => {
    show(item('code', { id: 9, starter_code: 'def f():\n    pass\n' }), info({ ai_round: null, minutes: 25 }))
    expect(screen.getByRole('button', { name: /Hint/ })).toBeTruthy() // the tutor's hints are still there
    fireEvent.click(screen.getByRole('button', { name: /AI assistant/ }))
    fireEvent.change(screen.getByPlaceholderText(/Ask the AI assistant/), { target: { value: 'Write a test for f' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(chats).toHaveLength(1))
    expect(chats[0]).toMatchObject({ thread: 'pair:9', draft: 'def f():\n    pass\n' })
  })

  it("isn't offered when the company's interviews don't allow AI", () => {
    show(item('code', { id: 9 }), info({ ai_round: null, ai_allowed: false }))
    expect(screen.queryByRole('button', { name: /AI assistant/ })).toBeNull()
  })
})
