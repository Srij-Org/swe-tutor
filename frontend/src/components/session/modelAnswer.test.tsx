// A model answer that's code is stored as bare code: wherever it's shown it keeps its lines, in its
// own language, and an answer in words stays words.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { AnswerResult, InterviewInfo, ItemPayload } from '../../api'
import { fakeServer } from '../../test/fakeServer'
import { item, itemStep, result, TOPIC } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { InterviewMarks } from './InterviewStep'
import { FeedbackView, ItemStep } from './ItemStep'

const PYTHON = 'def total(xs):\n    # add them up\n    return sum(xs)'
const inApp = (page: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  )

function feedback(kind: string, reference_answer: string, extra: Partial<AnswerResult['feedback']> = {}, language?: string) {
  fakeServer()
  const missed = result(0, { feedback: { verdict: 'incorrect', reference_answer, ...extra } })
  return inApp(<FeedbackView result={missed} kind={kind} language={language} level={2} topic={TOPIC} onContinue={vi.fn()} diagnostic={false} />).container
}

const blocks = (page: Element) =>
  [...page.querySelectorAll('.code-block')].map((b) => ({
    language: b.querySelector('.code-block-bar span')?.textContent,
    code: b.querySelector('pre')?.textContent?.replace(/\n$/, ''),
  }))

describe('the model answer after a miss', () => {
  it.each([
    ['code', PYTHON, 'python'],
    ['modify', PYTHON, 'python'],
    ['fix', PYTHON, 'python'],
    ['shell', 'mkdir logs\nmv *.log logs/', 'bash'],
    ['sql', 'SELECT name\nFROM customers\nWHERE city IS NULL', 'sql'],
  ])('%s: keeps its lines, in its language', (kind, answer, language) => {
    expect(blocks(feedback(kind, answer))).toEqual([{ language, code: answer }])
  })

  it("is in the question's own language", () => {
    const js = 'export function total(xs) {\n  return xs.length\n}'
    expect(blocks(feedback('fix', js, {}, 'javascript'))).toEqual([{ language: 'javascript', code: js }])
  })

  it('stays as written when it already lays out its code', () => {
    const page = feedback('code', 'Sort first:\n\n```python\nxs.sort()\nprint(xs)\n```')
    expect(blocks(page)).toEqual([{ language: 'python', code: 'xs.sort()\nprint(xs)' }])
    expect(screen.getByText('Sort first:')).toBeTruthy()
  })

  it('in words, stays words', () => {
    const page = feedback('scenario', 'Use a queue: the *slow* part waits.')
    expect(page.querySelector('.code-block')).toBeNull()
    expect(page.querySelector('em')?.textContent).toBe('slow')
  })

  it("isn't the right order all over again", () => {
    const lines = ['total = 0', 'for x in xs:', '    total += x']
    const page = feedback('parsons', lines.join('\n'), { correct_lines: lines, explanation: 'Start from nothing.' })
    expect(screen.getByText('Correct order')).toBeTruthy()
    expect(screen.queryByText('Model answer')).toBeNull()
    expect(page.textContent?.match(/for x in xs:/g)).toHaveLength(1)
    expect(screen.getByText('Start from nothing.')).toBeTruthy()
  })
})

describe('the solution shown while you work', () => {
  const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: () => true, open: true, setOpen: vi.fn() } as unknown as TutorThread
  const show = async (it: ItemPayload, reference_answer: string) => {
    fakeServer([[/\/reveal$/, () => ({ reference_answer, explanation: '' })]])
    const { container } = inApp(
      <ItemStep data={itemStep(it)} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />,
    )
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: /^Hint/ })) // the last hint offers it
    fireEvent.click(screen.getByRole('button', { name: 'Show solution' }))
    fireEvent.click(screen.getByRole('button', { name: 'Click again to show it' }))
    await screen.findByText(/^Model answer/)
    return container
  }

  it('keeps the lines of a command', async () => {
    const page = await show(item('shell'), 'mkdir logs\nmv *.log logs/')
    expect(blocks(page)).toEqual([{ language: 'bash', code: 'mkdir logs\nmv *.log logs/' }])
  })

  it('keeps the lines of an order', async () => {
    const page = await show(item('parsons'), 'a = 1\nprint(a)')
    expect(blocks(page)).toEqual([{ language: 'python', code: 'a = 1\nprint(a)' }])
  })
})

describe("an interview question's model answer", () => {
  it("is in the question's language", () => {
    const js = 'function total(xs) {\n  return xs.length\n}'
    const { container } = inApp(
      <InterviewMarks result={result(0, { feedback: { verdict: 'incorrect', reference_answer: js } })} kind="code" language="javascript"
        info={{ round: 'coding' } as InterviewInfo} onContinue={vi.fn()} />,
    )
    expect(blocks(container)).toEqual([{ language: 'javascript', code: js }])
  })
})
