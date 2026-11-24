// The debugging lab's question: the real failure, the failing test, a package to fix in tabs, Run
// tests (doesn't submit) and the root cause; and the git lab's repository shown after a shell task.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemPayload } from '../../api'
import { kindLabel } from '../../labels'
import { hasAnswer, ItemInput, ShellOutput, toResponse, type Draft } from './ItemInputs'

vi.mock('../CodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Editor" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))

const item = {
  id: 5, kind: 'debug', prompt: 'summary([1, 2, 3]) says mean=1.0.', level: 2, difficulty: 2,
  files: { 'calc/stats.py': 'def mean(xs):\n    return sum(xs) / len(xs) - 1\n', 'calc/report.py': 'from calc.stats import mean\n' },
  test_file: "def test_summary():\n    assert summary([1, 2, 3]) == 'mean=2.0'\n",
  traceback: "E   AssertionError: assert 'mean=1.0' == 'mean=2.0'",
} as unknown as ItemPayload
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
let sent: Record<string, unknown> | undefined

beforeEach(() => {
  sent = undefined
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/debug/run')) {
      sent = JSON.parse(String(init?.body))
      return json({ ran: true, passed: true, returncode: null, timed_out: false, output: '1 passed', error: '', diff: '-    return sum(xs) / len(xs) - 1' })
    }
    return json({})
  }))
})

function Harness() {
  const [draft, setDraft] = useState<Draft>({})
  return (
    <>
      <ItemInput item={item} draft={draft} setDraft={setDraft} disabled={false} />
      <p data-testid="ready">{String(hasAnswer(item, draft))}</p>
      <p data-testid="response">{JSON.stringify(toResponse(item, draft))}</p>
    </>
  )
}

describe('a debugging question', () => {
  it('shows the real failure, takes a fix and a root cause, and runs the tests without submitting', async () => {
    render(<Harness />)
    expect(kindLabel('debug')).toBe('Find and fix the bug')
    expect(screen.getByText(/assert 'mean=1.0' == 'mean=2.0'/)).toBeTruthy()
    expect(screen.getByText(/The failing test/)).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'calc/stats.py' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.change(await screen.findByLabelText('Editor'), { target: { value: 'def mean(xs):\n    return sum(xs) / len(xs)\n' } })
    expect(screen.getByTestId('ready').textContent).toBe('false') // a fix without a root cause isn't an answer yet
    fireEvent.change(screen.getByLabelText(/The root cause/), { target: { value: 'mean subtracts 1' } })
    expect(screen.getByTestId('ready').textContent).toBe('true')
    expect(JSON.parse(screen.getByTestId('response').textContent!)).toEqual({
      files: { 'calc/stats.py': 'def mean(xs):\n    return sum(xs) / len(xs)\n' }, root_cause: 'mean subtracts 1',
    })
    fireEvent.click(screen.getByRole('button', { name: /Run tests/ }))
    await waitFor(() => expect(screen.getByText('Tests passed')).toBeTruthy())
    expect(sent).toEqual({ item_id: 5, files: { 'calc/stats.py': 'def mean(xs):\n    return sum(xs) / len(xs)\n' } })
  })
})

describe('the git lab', () => {
  it('shows the repository after a shell task', () => {
    render(<ShellOutput run={{ stdout: '', stderr: '', files: 'a.txt', repo: '* 1a2b3c4 (HEAD -> feature) First commit' }} />)
    expect(screen.getByText(/The repository afterwards/)).toBeTruthy()
    expect(screen.getByText(/HEAD -> feature/)).toBeTruthy()
  })
})
