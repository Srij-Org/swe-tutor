// Half-written answers survive clicking away: type, leave (the step unmounts: another page, a
// reload), come back (it mounts again) and the answer is filled in; submit and it's gone. Every kind
// of answer box, the interview exchange turn by turn, and a draft never shows on another question.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InterviewInfo, ItemPayload, Lesson, Step } from '../../api'
import { fakeServer } from '../../test/fakeServer'
import { item, itemStep, result, TOPIC } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { InterviewStep } from './InterviewStep'
import { ItemStep } from './ItemStep'
import { ExplainStep, LessonBody } from './LessonStep'

vi.mock('../CodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Code" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))
vi.mock('../MermaidDiagram', () => ({ MermaidDiagram: ({ code }: { code: string }) => <pre>drawn: {code}</pre> }))

let server: ReturnType<typeof fakeServer>
let replies: unknown[]

beforeEach(() => {
  replies = []
  server = fakeServer([[/\/answer$/, () => replies.shift() ?? result(1)]])
})

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: false, setOpen: vi.fn() } as unknown as TutorThread

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )

type Where = { session?: number; done?: number }

function showItem(it: ItemPayload, { session = 1, done = 3 }: Where = {}) {
  const data = { ...itemStep(it), progress: { done, total: 10, minutes_left: 20 } }
  return wrap(<ItemStep data={data} sessionId={session} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />)
}

const kept = () => {
  const out: string[] = []
  for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)!.startsWith('tutor.draft:')) out.push(localStorage.key(i)!)
  return out
}
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const valueOf = (el: HTMLElement) => (el as HTMLTextAreaElement).value
const key = (k: string) => fireEvent.keyDown(document.body, { key: k })
/** Submit as "Fairly sure": two presses. */
const submit = () => {
  key('3')
  key('3')
}

describe('a typed answer', () => {
  it('comes back after leaving, and is gone once submitted', async () => {
    const first = showItem(item('short'))
    type(screen.getByRole('textbox'), 'Because > truncates the file first')
    first.unmount() // another page, or a reload

    const again = showItem(item('short'))
    expect(valueOf(screen.getByRole('textbox'))).toBe('Because > truncates the file first')
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    await screen.findByText('Correct')
    expect(server.sent(/\/answer$/)[0]).toMatchObject({ response: { text: 'Because > truncates the file first' }, confidence: 3 })
    expect(kept()).toEqual([])
    again.unmount()

    showItem(item('short'))
    expect(valueOf(screen.getByRole('textbox'))).toBe('')
  })

  it("stays if submitting fails, so nothing's lost", async () => {
    server.routes.unshift([/\/answer$/, () => new Response('{"detail":"down"}', { status: 500 })])
    const first = showItem(item('short'))
    type(screen.getByRole('textbox'), 'An answer worth keeping')
    submit()
    await waitFor(() => expect(server.sent(/\/answer$/)).toHaveLength(1))
    first.unmount()
    showItem(item('short'))
    expect(valueOf(screen.getByRole('textbox'))).toBe('An answer worth keeping')
  })

  it("never shows on a different question: another item, session, or the same item later in the session", () => {
    const first = showItem(item('short'))
    type(screen.getByRole('textbox'), 'For item 7, step 4 of session 1')
    first.unmount()
    for (const [it, where] of [
      [item('short', { id: 8 }), {}],
      [item('short'), { session: 2 }],
      [item('short'), { done: 5 }],
    ] as [ItemPayload, Where][]) {
      const other = showItem(it, where)
      expect(valueOf(screen.getByRole('textbox'))).toBe('')
      other.unmount()
    }
    showItem(item('short'))
    expect(valueOf(screen.getByRole('textbox'))).toBe('For item 7, step 4 of session 1')
  })
})

describe('every kind of answer box', () => {
  // Typed answers: the box to type in, found the way you'd find it.
  const typed: [ItemPayload['kind'], () => HTMLElement][] = [
    ['short', () => screen.getByRole('textbox')],
    ['scenario', () => screen.getByRole('textbox')],
    ['design', () => screen.getByRole('textbox')],
    ['review_diff', () => screen.getByRole('textbox')],
    ['numeric', () => screen.getByRole('textbox')],
    ['predict_output', () => screen.getByRole('textbox')],
    ['locate', () => screen.getByLabelText('Where in the code')],
    ['code', () => screen.getByLabelText('Code')],
  ]
  it.each(typed)('%s', async (kind, box) => {
    const first = showItem(item(kind))
    if (kind === 'code') await screen.findByLabelText('Code')
    type(box(), 'my half-written answer')
    first.unmount()
    showItem(item(kind))
    if (kind === 'code') await screen.findByLabelText('Code')
    expect(valueOf(box())).toBe('my half-written answer')
  })

  it('multiple choice: the pick comes back, and is what gets submitted', async () => {
    const first = showItem(item('mcq'))
    key('b')
    first.unmount()
    showItem(item('mcq'))
    submit()
    await waitFor(() => expect(server.sent(/\/answer$/)).toHaveLength(1))
    expect(server.sent(/\/answer$/)[0]).toMatchObject({ response: { choice: 1 } })
  })

  it('two-tier: the answer comes back, and the letter keys go on to pick the reason', async () => {
    const first = showItem(item('two_tier'))
    key('b')
    first.unmount()
    showItem(item('two_tier'))
    expect(screen.getByText(/Keys A–E now pick the reason/)).toBeTruthy()
    key('c')
    submit()
    await waitFor(() => expect(server.sent(/\/answer$/)).toHaveLength(1))
    expect(server.sent(/\/answer$/)[0]).toMatchObject({ response: { choice: 1, reason: 2 } })
  })

  it.each(['parsons', 'trace'] as const)('%s: the order so far comes back', async (kind) => {
    const it = item(kind)
    const [one, two] = it.lines!
    const first = showItem(it)
    fireEvent.click(screen.getByRole('button', { name: two }))
    first.unmount()
    showItem(it)
    expect(within(screen.getByRole('list', { name: /in order|happen in/ })).getByRole('button').textContent).toBe(two)
    fireEvent.click(screen.getByRole('button', { name: one }))
    submit()
    await waitFor(() => expect(server.sent(/\/answer$/)).toHaveLength(1))
    expect(server.sent(/\/answer$/)[0]).toMatchObject({ response: { lines: [two, one] } })
  })

  it('planted bug: the line picked and the explanation both come back', () => {
    const first = showItem(item('planted_bug'))
    fireEvent.click(screen.getByRole('radio', { name: 'Line 11' }))
    type(screen.getByRole('textbox'), 'Off by two')
    first.unmount()
    showItem(item('planted_bug'))
    expect(screen.getByRole('radio', { name: 'Line 11' }).getAttribute('aria-checked')).toBe('true')
    expect(valueOf(screen.getByRole('textbox'))).toBe('Off by two')
  })
})

describe('hints taken', () => {
  const answering = (ok: boolean) =>
    ({ ...tutor, send: vi.fn((_m: string, o?: { onDone?: (ok: boolean) => void }) => (setTimeout(() => o?.onDone?.(ok), 0), true)) }) as unknown as TutorThread
  const show = (t: TutorThread) =>
    wrap(<ItemStep data={{ ...itemStep(item('short')), progress: { done: 3, total: 10, minutes_left: 20 } }} sessionId={1} tutor={t}
      onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />)

  it('still count after leaving and coming back (a reload is no way round them)', async () => {
    const first = show(answering(true))
    fireEvent.click(screen.getByRole('button', { name: /Hint/ }))
    expect(screen.getByRole('button', { name: /Hint \(1\/4\)/ })).toBeTruthy()
    first.unmount()
    show(answering(true))
    expect(screen.getByRole('button', { name: /Hint \(1\/4\)/ })).toBeTruthy()
  })

  it("don't count when the hint never arrived", async () => {
    show(answering(false))
    fireEvent.click(screen.getByRole('button', { name: /Hint/ }))
    await waitFor(() => expect(screen.queryByText(/\(1\/4\)/)).toBeNull())
  })
})

describe('an interview exchange', () => {
  const info = (extra: Partial<InterviewInfo> = {}): InterviewInfo => ({
    round: 'knowledge', round_name: 'Role knowledge', company: 'Acme AI', provenance: 'style', source: {}, minutes: 5,
    round_minutes: 5, can_run_code: true, ai_allowed: false, has_examples: false, primer: null, follow_ups: [],
    max_follow_ups: 1, stage: null, stage_name: null, linkout: null, strictness: 1, resolve: false, ladder: null, ...extra,
  })
  const showDrill = (it: ItemPayload, i: InterviewInfo) =>
    wrap(<InterviewStep data={{ ...itemStep(it, 'interview'), interview: i }} sessionId={1} tutor={tutor} onAnswered={vi.fn()}
      onContinue={vi.fn()} onDraftChange={vi.fn()} />)
  const asked = { n: 0, text: 'When would Postgres ignore it?' }

  it('keeps each turn: the answer until sent, then the reply to the follow-up', async () => {
    replies = [{ ...result(0), score: null, feedback: {}, followup: { n: 0, number: 1, max: 1, question: asked.text } }, result(0.9)]
    const first = showDrill(item('short'), info())
    type(screen.getByLabelText('Your answer'), 'A sorted B-tree')
    first.unmount()

    const second = showDrill(item('short'), info())
    expect(valueOf(screen.getByLabelText('Your answer'))).toBe('A sorted B-tree')
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    await screen.findByText(asked.text)
    expect(kept()).toEqual([]) // the answer was sent
    type(screen.getByLabelText('Answer to follow-up 1'), 'When most rows match')
    second.unmount()

    // Back to it: the server has the follow-up asked, and the reply comes back under it.
    const third = showDrill(item('short'), info({ follow_ups: [asked] }))
    expect(valueOf(screen.getByLabelText('Answer to follow-up 1'))).toBe('When most rows match')
    expect(valueOf(screen.getByLabelText('Your answer'))).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Answer the follow-up' }))
    await screen.findByText('A strong answer')
    expect(server.sent(/\/answer$/)[1]).toMatchObject({ response: { text: 'When most rows match' } })
    expect(kept()).toEqual([])
    third.unmount()
  })

  it('a coding answer keeps the approach, code, complexity and edge cases', async () => {
    const coding = info({ round: 'coding', round_name: 'Coding' })
    const it = item('code', { starter_code: 'def two_sum(nums, target):\n    pass\n' })
    const first = showDrill(it, coding)
    type(screen.getByLabelText('Approach'), 'Hash map of seen values')
    type(await screen.findByLabelText('Code'), 'def two_sum(n, t): return [0, 1]')
    type(screen.getByLabelText('Complexity'), 'O(n)')
    type(screen.getByLabelText('Edge cases and tests'), 'No pair')
    first.unmount()
    showDrill(it, coding)
    expect(valueOf(screen.getByLabelText('Approach'))).toBe('Hash map of seen values')
    expect(valueOf(await screen.findByLabelText('Code'))).toBe('def two_sum(n, t): return [0, 1]')
    expect(valueOf(screen.getByLabelText('Complexity'))).toBe('O(n)')
    expect(valueOf(screen.getByLabelText('Edge cases and tests'))).toBe('No pair')
  })

  it('a design answer keeps its diagram', () => {
    const design = info({ round: 'design', round_name: 'System design' })
    const first = showDrill(item('short'), design)
    type(screen.getByLabelText('Your answer'), 'An API in front of a KV store')
    type(screen.getByLabelText('Diagram (Mermaid)'), 'flowchart LR\n  api --> kv')
    first.unmount()
    showDrill(item('short'), design)
    expect(valueOf(screen.getByLabelText('Your answer'))).toBe('An API in front of a KV store')
    expect(valueOf(screen.getByLabelText('Diagram (Mermaid)'))).toBe('flowchart LR\n  api --> kv')
  })
})

describe('explaining it back', () => {
  const data: Extract<Step, { type: 'explain' }> = {
    type: 'explain', step: { type: 'explain', topic_id: TOPIC.id, level: 2 }, topic: TOPIC,
    prompt: 'Explain redirection.', progress: { done: 4, total: 10, minutes_left: 15 },
  }
  const words = Array.from({ length: 24 }, (_, i) => `word${i}`).join(' ')

  it('comes back after leaving, and is gone once submitted', async () => {
    server.routes.unshift([/\/answer$/, () => ({ score: 0.9, feedback: { feedback: 'Clear.', missing: [], misconceptions: [] } })])
    const first = wrap(<ExplainStep data={data} sessionId={1} onContinue={vi.fn()} />)
    type(screen.getByRole('textbox'), words)
    first.unmount()
    const again = wrap(<ExplainStep data={data} sessionId={1} onContinue={vi.fn()} />)
    expect(valueOf(screen.getByRole('textbox'))).toBe(words)
    fireEvent.click(screen.getByRole('button', { name: 'Submit explanation' }))
    await screen.findByText(/Score: 90%/)
    expect(kept()).toEqual([])
    again.unmount()
    wrap(<ExplainStep data={data} sessionId={1} onContinue={vi.fn()} />)
    expect(valueOf(screen.getByRole('textbox'))).toBe('')
  })
})

describe("a lesson's exercise", () => {
  const lesson: Lesson = {
    title: 'Redirection', hook: '', explanation_md: 'How `>` works.', key_takeaways: [], common_mistakes: [],
    faded_example: { problem: 'Append to log.txt', partial_solution: 'echo hi ____ log.txt', solution: 'echo hi >> log.txt' },
  }

  it('keeps the blanks filled in until checked', () => {
    const first = wrap(<LessonBody lesson={lesson} topic={TOPIC} />)
    type(screen.getByPlaceholderText(/Fill in the ____ parts/), '>>')
    first.unmount()
    const again = wrap(<LessonBody lesson={lesson} topic={TOPIC} />)
    expect(valueOf(screen.getByPlaceholderText(/Fill in the ____ parts/))).toBe('>>')
    fireEvent.click(screen.getByRole('button', { name: 'Check against the solution' }))
    expect(kept()).toEqual([])
    again.unmount()
    wrap(<LessonBody lesson={{ ...lesson, faded_example: { ...lesson.faded_example!, problem: 'Another one' } }} topic={TOPIC} />)
    expect(valueOf(screen.getByPlaceholderText(/Fill in the ____ parts/))).toBe('')
  })
})
