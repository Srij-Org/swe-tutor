// The security lab: a fix question says hidden tests try the attack, a debug package asks for the
// vulnerability rather than a root cause, feedback says whether the attack still works, and the
// Labs page has its card.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult, ItemPayload } from '../../api'
import { LabsPage } from '../../pages/Labs'
import { ItemInput } from './ItemInputs'
import { FeedbackView } from './ItemStep'

vi.mock('../CodeEditor', () => ({
  default: ({ value }: { value: string }) => <textarea aria-label="Editor" value={value} readOnly />,
}))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/labs')) {
      return json({ labs: [{ id: 'security', name: 'Security', questions: 0, ready: false, topics: [
        { id: 'sec-web-vulns', name: 'Common web vulnerabilities', edge: 0, target: 3 },
      ] }] })
    }
    return json({})
  }))
})

const wrap = (ui: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
)

const fix = {
  id: 7, kind: 'fix', prompt: 'find_user can be made to return every account. Make it safe.', level: 2, difficulty: 2,
  starter_code: 'def find_user(db, name): ...', security: true,
} as unknown as ItemPayload

describe('a security question', () => {
  it('says hidden tests try the attack, and a package asks for the vulnerability', () => {
    render(<ItemInput item={fix} draft={{ code: fix.starter_code }} setDraft={() => {}} disabled={false} />)
    expect(screen.getByText(/Hidden tests try the attack on your code/)).toBeTruthy()
    const pkg = { ...fix, id: 8, kind: 'debug', files: { 'docs/store.py': 'def read(base, name): ...' }, test_file: '', traceback: '' }
    render(<ItemInput item={pkg as unknown as ItemPayload} draft={{}} setDraft={() => {}} disabled={false} />)
    expect(screen.getByLabelText(/The vulnerability: what let the attack through/)).toBeTruthy()
  })

  it('says when the attack still works, however many tests passed', () => {
    const result = {
      score: 0.5, mastery: null, newly_mastered: false, knocked_out: [],
      feedback: { verdict: 'incorrect', exploit: 'open', passed: 3, total: 4, tests: [
        { name: 'test_finds_a_user', passed: true, message: '' },
        { name: 'test_exploit_or_true_returns_nobody', passed: false, message: 'assert [(1, ...)] == []' },
      ] },
    } as unknown as AnswerResult
    render(wrap(<FeedbackView result={result} kind="fix" level={2} topic={{ id: 'sec-injection', track_id: 'security' }}
      onContinue={() => {}} diagnostic={false} />))
    expect(screen.getByText('The attack still works')).toBeTruthy()
  })
})

describe('Practice -> Labs', () => {
  it('has a security lab card', async () => {
    render(wrap(<Routes><Route path="*" element={<LabsPage />} /></Routes>))
    expect(await screen.findByRole('heading', { name: 'Security lab' })).toBeTruthy()
    expect(screen.getByText(/Exploit tests try the attack for real, offline/)).toBeTruthy()
  })
})
