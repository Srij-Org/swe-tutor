// A model answer that's code is stored as bare code: wherever it's shown it keeps its lines, in its
// own language, and an answer in words stays words.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { AnswerResult, InterviewInfo, ItemPayload, PastStep, Step } from '../../api'
import { expectAccessible } from '../../test/axe'
import { fakeServer } from '../../test/fakeServer'
import { item, itemStep, result, TOPIC } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { InterviewMarks } from './InterviewStep'
import { FeedbackView, ItemStep } from './ItemStep'
import { PastStepView } from './PastStep'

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

/** Each side of a comparison, as its lines: `*` where one is marked. */
const sides = () =>
  Object.fromEntries(
    screen.getAllByRole('region').map((side) => [
      side.getAttribute('aria-label'),
      [...side.querySelectorAll('code > *')].map((l) => `${l.matches('mark') ? '*' : ''}${l.textContent!.replace(/\n$/, '')}`),
    ]),
  )

describe('your code beside the model answer', () => {
  const MINE = 'def total(xs):\n    # add them up\n    return max(xs)'
  const TOGETHER = {
    Yours: ['def total(xs):', '    # add them up', '*    return max(xs)'],
    'Model answer': ['def total(xs):', '    # add them up', '*    return sum(xs)'],
  }
  const show = (kind: string, response: Record<string, unknown> | undefined, reference_answer = PYTHON) => {
    const missed = result(0, { feedback: { verdict: 'incorrect', reference_answer } })
    return inApp(<FeedbackView result={missed} response={response} kind={kind} level={2} topic={TOPIC} onContinue={vi.fn()} diagnostic={false} />).container
  }

  it('shows both, with the lines that differ marked and in colour', async () => {
    const page = show('fix', { code: MINE })
    expect(sides()).toEqual(TOGETHER)
    expect(screen.getByText(/The lines that differ are marked/)).toBeTruthy()
    expect(screen.queryByText('Model answer', { selector: 'p' })).toBeNull() // each side has its own title
    expect(page.querySelector('mark .hljs-keyword')?.textContent).toBe('return')
    await expectAccessible(page)
  })

  it('sets the lines they share level', () => {
    show('fix', { code: 'def total(xs):\n    print(xs)\n    # add them up\n    return sum(xs)' })
    const rows = (name: string) => [...screen.getByRole('region', { name }).querySelectorAll<HTMLElement>('code > *')].map((l) => l.style.gridRow)
    expect(rows('Yours')).toEqual(['1', '2', '3', '4'])
    expect(rows('Model answer')).toEqual(['1', '3', '4'])
  })

  it('works for a command and a query, which are sent as text', () => {
    show('sql', { text: 'select name\nfrom customers' }, 'SELECT name\nFROM customers\nWHERE city IS NULL')
    expect(sides()).toEqual({ Yours: ['select name', 'from customers'], 'Model answer': ['SELECT name', 'FROM customers', '*WHERE city IS NULL'] })
  })

  it('says so when yours is the same, and shows it once', () => {
    const page = show('code', { code: `${PYTHON}\n\n` })
    expect(screen.getByText('Model answer: the same as yours, line for line')).toBeTruthy()
    expect(blocks(page)).toEqual([{ language: 'python', code: PYTHON }])
    expect(screen.queryByRole('region')).toBeNull()
  })

  it.each([
    ["you didn't know", 'fix', {}, PYTHON],
    ['it is in words', 'scenario', { text: 'A queue.' }, 'Use a queue: the slow part waits.'],
    ['it lays out code of its own', 'code', { code: MINE }, 'Sort first:\n\n```python\nxs.sort()\n```'],
  ])('leaves the model answer on its own when %s', (_, kind, response, reference) => {
    show(kind, response, reference)
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.getByText('Model answer')).toBeTruthy()
  })

  it('is there once you answer, when you come back to it, and when you look back', async () => {
    const it = item('sql', { prompt: 'Who has no city?', starter_code: undefined })
    const missed = result(0, { feedback: { verdict: 'incorrect', reference_answer: 'SELECT name\nFROM customers' } })
    const both = { Yours: ['*SELECT city', 'FROM customers'], 'Model answer': ['*SELECT name', 'FROM customers'] }
    const response = { text: 'SELECT city\nFROM customers' }
    const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: () => true, open: true, setOpen: vi.fn() } as unknown as TutorThread
    const step = (answer?: Extract<Step, { type: 'item' }>['answer']) => (
      <ItemStep data={{ ...itemStep(it), step: { ...itemStep(it).step, answered: !!answer }, answer }} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />
    )
    const server = fakeServer([[/\/answer$/, () => missed]])
    inApp(step())
    fireEvent.change(screen.getByLabelText(/Your query/), { target: { value: response.text } })
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    await screen.findByText(/lines that differ/)
    expect(server.sent(/\/answer$/)[0]).toMatchObject({ response })
    expect(sides()).toEqual(both)
    cleanup()

    inApp(step({ response, result: missed }))
    expect(sides()).toEqual(both)
    cleanup()

    const past = { ...itemStep(it), type: 'item', context: 'practice', response, result: missed } as unknown as PastStep
    inApp(<PastStepView data={past} backLabel="Back" onCurrent={vi.fn()} />)
    expect(sides()).toEqual(both)
  })

  it('is there in an interview', () => {
    inApp(
      <InterviewMarks result={result(0, { feedback: { verdict: 'incorrect', reference_answer: PYTHON } })} kind="code" response={{ code: MINE, approach: 'Loop.' }}
        info={{ round: 'coding' } as InterviewInfo} onContinue={vi.fn()} />,
    )
    expect(sides()).toEqual(TOGETHER)
  })
})

describe('the solution shown while you work', () => {
  const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: () => true, open: true, setOpen: vi.fn() } as unknown as TutorThread
  const show = async (it: ItemPayload, reference_answer: string) => {
    fakeServer([[/\/reveal$/, () => ({ reference_answer, explanation: '' })]])
    const { container } = inApp(
      <ItemStep data={itemStep(it)} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />,
    )
    for (let i = 0; i < 4; i++) fireEvent.click(screen.getByRole('button', { name: /^H Hint/ })) // the last hint offers it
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
