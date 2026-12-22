// Trying an answer without submitting it (Run, Run tests, Try it): the last result stays while you fix
// what it showed, says once it's from before your change, and a run that fails says so by its button.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { AiRoundInfo, InterviewInfo, ItemPayload } from '../../api'
import { fakeServer, json } from '../../test/fakeServer'
import { item, itemStep, TOPIC } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { AiRoundAnswer } from './AiRound'
import { InterviewStep } from './InterviewStep'
import { initialDraft, ItemInput, RunOutput, ShellOutput, type Draft } from './ItemInputs'

vi.mock('../CodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

const OLD = /From before your last change/

function Asked({ it: asked }: { it: ItemPayload }) {
  const [draft, setDraft] = useState<Draft>(() => ({ ...initialDraft(asked), ...(asked.kind === 'change' && { stage: 'code' as const }) }))
  return <ItemInput item={asked} draft={draft} setDraft={setDraft} disabled={false} topic={TOPIC} />
}

const FILES = { 'app/calc.py': 'return a - b' }
const tests = { mode: 'tests', passed: 0, total: 1, error: '', tests: [{ name: 'test_add', passed: false, message: 'got 1' }], timed_out: false }
const change = { ran: true, passed: false, returncode: 1, timed_out: false, output: '1 failed', error: '', diff: '' }

type Case = { name: string; it: ItemPayload; box: string | RegExp; press: RegExp; url: RegExp; reply: unknown; shows: string | RegExp }
const CASES: Case[] = [
  { name: 'code', it: item('code'), box: 'Editor', press: /Run tests/, url: /\/code\/run$/, reply: tests, shows: 'test_add' },
  { name: 'shell', it: item('shell'), box: /Your commands/, press: /Try it/, url: /\/shell\/run$/, reply: { stdout: 'one.txt', stderr: '', returncode: 0, timed_out: false, files: 'one.txt (4 bytes)' }, shows: 'one.txt' },
  { name: 'SQL', it: item('sql', { starter_code: 'CREATE TABLE t (n);' }), box: /Your query/, press: /Run it/, url: /\/sql\/run$/, reply: { columns: ['n'], rows: [[41]], error: '', truncated: false }, shows: '41' },
  { name: 'a prompt', it: item('prompt'), box: /Your prompt/, press: /Try it on the examples/, url: /\/prompt\/run$/, reply: { results: [{ input: 'x', expected: 'y', output: 'nope', passed: false }] }, shows: 'nope' },
  { name: 'a change', it: item('change', { files: FILES }), box: 'Editor', press: /Run tests/, url: /\/codebases\/change\/7\/run$/, reply: change, shows: 'Tests failed' },
  { name: 'a debugging fix', it: item('debug', { files: FILES }), box: 'Editor', press: /Run tests/, url: /\/debug\/run$/, reply: change, shows: 'Tests failed' },
]

describe.each(CASES)('running $name', ({ it: asked, box, press, url, reply, shows }) => {
  it('keeps the result while you fix it, and says it is from before your change', async () => {
    fakeServer([[url, () => reply]])
    render(<Asked it={asked} />)
    const answer = await screen.findByLabelText(box)
    fireEvent.change(answer, { target: { value: 'first try' } })
    fireEvent.click(screen.getByRole('button', { name: press }))
    expect(await screen.findByText(shows)).toBeTruthy()
    expect(screen.queryByText(OLD)).toBeNull()

    fireEvent.change(screen.getByLabelText(box), { target: { value: 'second try' } })
    expect(screen.getByText(OLD)).toBeTruthy()
    expect(screen.getByText(shows)).toBeTruthy() // still there to read while you fix it

    fireEvent.change(screen.getByLabelText(box), { target: { value: 'first try' } }) // undone: it's right again
    expect(screen.queryByText(OLD)).toBeNull()
  })

  it('says beside the button when it could not run', async () => {
    fakeServer([[url, () => json({ detail: 'The runner is busy' }, 503)]])
    render(<Asked it={asked} />)
    fireEvent.change(await screen.findByLabelText(box), { target: { value: 'first try' } })
    fireEvent.click(screen.getByRole('button', { name: press }))
    expect(await screen.findByText(/The runner is busy/)).toBeTruthy()
  })
})

describe('in an interview', () => {
  const info: InterviewInfo = {
    round: 'coding', round_name: 'Coding', company: 'Acme AI', provenance: 'style', source: {}, minutes: 30, round_minutes: 45,
    can_run_code: true, ai_allowed: false, has_examples: true, primer: null, follow_ups: [], max_follow_ups: 1, stage: null,
    stage_name: null, linkout: null, strictness: 1, resolve: false, ladder: null,
  }
  const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: false, setOpen: vi.fn() } as unknown as TutorThread

  it('a run of the examples goes out of date too, but not for a note about complexity', async () => {
    fakeServer([[/\/code\/run$/, () => tests]])
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <InterviewStep data={{ ...itemStep(item('code'), 'interview'), interview: info }} sessionId={1} tutor={tutor}
            onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.change(await screen.findByLabelText('Editor'), { target: { value: 'def f(): return 1' } })
    fireEvent.click(screen.getByRole('button', { name: /Run the examples/ }))
    expect(await screen.findByText('test_add')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Complexity'), { target: { value: 'O(n)' } })
    expect(screen.queryByText(OLD)).toBeNull()
    fireEvent.change(screen.getByLabelText('Editor'), { target: { value: 'def f(): return 2' } })
    expect(screen.getByText(OLD)).toBeTruthy()
  })

  it('so does a run in an AI-allowed round, when a file or a test of yours changes', async () => {
    fakeServer([[/\/ai-round\/run$/, () => ({ ran: true, passed: false, timed_out: false, output: '1 failed', error: '', count: { passed: 2, total: 3 }, runs: 1 })]])
    function Round() {
      const [draft, setDraft] = useState<Draft & { own_tests?: string }>({})
      return <AiRoundAnswer item={item('code')} info={{ files: FILES, example_tests: '' } as unknown as AiRoundInfo} sessionId={1} draft={draft} setDraft={setDraft} disabled={false} />
    }
    render(<Round />)
    fireEvent.click(await screen.findByRole('button', { name: /Run tests/ }))
    expect(await screen.findByText('2/3 passed')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Your explanation'), { target: { value: 'I split it.' } })
    expect(screen.queryByText(OLD)).toBeNull()
    fireEvent.change(screen.getByLabelText('Your own tests'), { target: { value: 'def test_x(): ...' } })
    expect(screen.getByText(OLD)).toBeTruthy()
  })
})

describe('a program that failed quietly', () => {
  it('says the code it exited with', () => {
    render(<RunOutput result={{ mode: 'run', stdout: '', stderr: '', returncode: 3, timed_out: false }} />)
    expect(screen.getByText('Exit code 3: it stopped with an error.')).toBeTruthy()
  })
  it('says nothing of a clean exit, or of one it timed out of', () => {
    render(
      <>
        <RunOutput result={{ mode: 'run', stdout: 'hi', stderr: '', returncode: 0, timed_out: false }} />
        <RunOutput result={{ mode: 'run', stdout: '', stderr: 'Timed out after 5s (infinite loop?)', returncode: -1, timed_out: true }} />
      </>,
    )
    expect(screen.queryByText(/Exit code/)).toBeNull()
  })
  it('so does a shell script', () => {
    render(<ShellOutput run={{ stdout: '', stderr: '', files: '(empty)', returncode: 1, timed_out: false }} />)
    expect(screen.getByText(/Exit code 1/)).toBeTruthy()
  })
})
