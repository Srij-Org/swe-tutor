// A change task, driven like a user: plan it to the interviewer, answer their follow-up, edit the
// real file, run the repo's tests (without submitting), then the answer sent.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemPayload } from '../../api'
import { item, TOPIC } from '../../test/fixtures'
import { hasAnswer, initialDraft, ItemInput, toResponse, type Draft } from './ItemInputs'

vi.mock('../CodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange?: (v: string) => void }) => (
    <textarea aria-label="Code" value={value} onChange={(e) => onChange?.(e.target.value)} />
  ),
}))

const CALC = 'def add(a, b):\n    return a - b'
const TASK: ItemPayload = item('change', { files: { 'app/calc.py': CALC }, task: 'bugfix', minutes: 25 })

let calls: { url: string; body: Record<string, unknown> }[]
let plan: () => Response

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  calls = []
  let asked = false
  plan = () => {
    const next = asked ? null : 'How will you know it is fixed?'
    asked = true
    return json({ follow_up: next })
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    calls.push({ url, body })
    if (url.endsWith('/plan')) return plan()
    if (url.endsWith('/run')) return json({ ran: true, passed: true, returncode: 0, timed_out: false, output: 'OK', error: '', diff: '-    return a - b\n+    return a + b' })
    return json({ detail: 'unexpected' }, 404)
  }))
})

afterEach(() => vi.unstubAllGlobals())

let latest: Draft = {}

function Harness() {
  const [draft, setDraft] = useState<Draft>(initialDraft(TASK))
  latest = draft
  return <ItemInput item={TASK} draft={draft} setDraft={setDraft} disabled={false} topic={TOPIC} />
}

describe('a change task', () => {
  it('plans out loud, answers the follow-up, then changes the code and runs the tests', async () => {
    render(<Harness />)
    expect(screen.getByText('Fix a bug')).toBeTruthy()
    expect(screen.queryByLabelText('Code')).toBeNull() // no editor before the plan
    fireEvent.change(screen.getByLabelText(/Your plan/), { target: { value: 'add subtracts: make it add.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tell the interviewer' }))
    expect(await screen.findByText('How will you know it is fixed?')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Your answer to the interviewer'), { target: { value: 'A test of add.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }))
    const code = await screen.findByLabelText('Code')
    expect(calls[1].body).toEqual({ plan: 'add subtracts: make it add.', answered: [{ question: 'How will you know it is fixed?', answer: 'A test of add.' }] })
    expect(hasAnswer(TASK, latest)).toBe(false) // nothing changed yet
    fireEvent.change(code, { target: { value: CALC.replace('a - b', 'a + b') } })
    fireEvent.click(screen.getByRole('button', { name: /Run tests/ }))
    expect(await screen.findByText('Tests passed')).toBeTruthy()
    expect(calls[2].body).toEqual({ files: { 'app/calc.py': 'def add(a, b):\n    return a + b' } })
    expect(hasAnswer(TASK, latest)).toBe(true)
    expect(toResponse(TASK, latest)).toEqual({
      plan: 'add subtracts: make it add.',
      follow_ups: [{ question: 'How will you know it is fixed?', answer: 'A test of add.' }],
      files: { 'app/calc.py': 'def add(a, b):\n    return a + b' },
    })
  })

  it('adds a new file beside the ones it starts from', async () => {
    plan = () => json({ follow_up: null })
    render(<Harness />)
    fireEvent.change(screen.getByLabelText(/Your plan/), { target: { value: 'A helper module.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tell the interviewer' }))
    await screen.findByLabelText('Code')
    fireEvent.change(screen.getByLabelText('New file path'), { target: { value: 'app/util.py' } })
    fireEvent.click(screen.getByRole('button', { name: /Add file/ }))
    expect(screen.getByRole('tab', { name: /app\/util.py/, selected: true })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'X = 1' } })
    expect(toResponse(TASK, latest).files).toEqual({ 'app/util.py': 'X = 1' })
  })

  it('opens the editor even when the interviewer can’t be reached', async () => {
    plan = () => json({ detail: 'No API key' }, 503)
    render(<Harness />)
    fireEvent.change(screen.getByLabelText(/Your plan/), { target: { value: 'Fix add.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Tell the interviewer' }))
    await waitFor(() => expect(screen.getByLabelText('Code')).toBeTruthy())
  })
})
