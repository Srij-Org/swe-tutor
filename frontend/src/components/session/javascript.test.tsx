// A JavaScript question: the editor gets JavaScript, Run runs it as JavaScript, and the model
// answer is highlighted as JavaScript.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult, ItemPayload } from '../../api'
import { ItemInput } from './ItemInputs'
import { FeedbackView } from './ItemStep'

vi.mock('../CodeEditor', () => ({
  default: ({ value, language }: { value: string; language?: string }) => (
    <textarea aria-label="Editor" data-language={language} value={value} readOnly />
  ),
}))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
  json({ mode: 'run', stdout: '[ 2, 4 ]\n', stderr: '', returncode: 0, timed_out: false }))

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

const wrap = (ui: ReactNode) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{ui}</MemoryRouter>
  </QueryClientProvider>
)

const code = {
  id: 9, kind: 'code', prompt: 'Double each number.', level: 2, difficulty: 1,
  starter_code: 'export function double(xs) {\n}', language: 'javascript',
} as unknown as ItemPayload

describe('a JavaScript question', () => {
  it('edits and runs the code as JavaScript', async () => {
    render(<ItemInput item={code} draft={{ code: code.starter_code }} setDraft={() => {}} disabled={false} />)
    expect((await screen.findByLabelText('Editor')).getAttribute('data-language')).toBe('javascript')
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toMatch(/\/code\/run$/)
    expect(JSON.parse(String(init?.body))).toMatchObject({ language: 'javascript' })
    expect(await screen.findByText(/\[ 2, 4 \]/)).toBeTruthy()
  })

  it('shows the model answer as JavaScript', () => {
    const result = {
      score: 0, mastery: null, newly_mastered: false, knocked_out: [],
      feedback: { verdict: 'incorrect', passed: 0, total: 1, tests: [], explanation: 'Map over the array.',
        reference_answer: 'export const double = xs => xs.map(x => x * 2)' },
    } as unknown as AnswerResult
    const { container } = render(wrap(<FeedbackView result={result} kind="code" language="javascript" level={2}
      topic={{ id: 'js-functions', track_id: 'javascript' }} onContinue={() => {}} diagnostic={false} />))
    expect(container.querySelector('code.language-javascript')).toBeTruthy()
  })
})
