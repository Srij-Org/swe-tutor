// A drill's question as you use it: answer, the interviewer's follow-up, one mark for the whole
// exchange with the model answer; coding's extra boxes and Run per the company's format; the
// design diagram's preview; the soft timer.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AnswerResult, InterviewInfo, ItemPayload, LadderInfo, Step, StepInfo } from '../../api'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { InterviewStep, provenanceLabel } from './InterviewStep'

vi.mock('../CodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Code" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}))
vi.mock('../MermaidDiagram', () => ({ MermaidDiagram: ({ code }: { code: string }) => <pre>drawn: {code}</pre> }))

let replies: AnswerResult[]
let sent: Record<string, unknown>[]
let runs: Record<string, unknown>[]
let brokenDown: Record<string, unknown>[]

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  replies = []
  sent = []
  runs = []
  brokenDown = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/answer')) {
      sent.push(JSON.parse(String(init?.body)))
      return json(replies.shift())
    }
    if (url.endsWith('/break-down')) {
      brokenDown.push(JSON.parse(String(init?.body)))
      return json({ type: 'item', next: 'the first small question' })
    }
    if (url.endsWith('/code/run')) {
      runs.push(JSON.parse(String(init?.body)))
      return json({ mode: 'tests', passed: 1, total: 1, error: '', tests: [{ name: 'test_example', passed: true, message: '' }], timed_out: false })
    }
    return json([])
  }))
})
afterEach(() => vi.useRealTimers())

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(() => true), open: false, setOpen: vi.fn() } as unknown as TutorThread

const info = (extra: Partial<InterviewInfo> = {}): InterviewInfo => ({
  round: 'knowledge', round_name: 'Role knowledge', company: 'Acme AI', provenance: 'style', source: {}, minutes: 5,
  round_minutes: 5, can_run_code: true, ai_allowed: false, has_examples: false, primer: null, follow_ups: [],
  max_follow_ups: 1, stage: null, stage_name: null, linkout: null, strictness: 1, resolve: false, ladder: null, ...extra,
})

function show(it: ItemPayload, i: InterviewInfo, step: Partial<StepInfo> = {}, answer: Extract<Step, { type: 'item' }>['answer'] = null) {
  const onAnswered = vi.fn()
  const onContinue = vi.fn()
  const onReplaced = vi.fn()
  const data = itemStep(it, 'interview')
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <InterviewStep data={{ ...data, step: { ...data.step, ...step }, interview: i, answer }} sessionId={1} tutor={tutor} onAnswered={onAnswered}
          onContinue={onContinue} onDraftChange={vi.fn()} onReplaced={onReplaced} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onAnswered, onContinue, onReplaced }
}

describe('an explain-style question', () => {
  it('left with its marks showing, comes back with your answer and the marks', () => {
    show(item('short', { prompt: 'Why does an index help?' }), info(), { answered: true },
      { response: { text: 'A sorted B-tree, no scan.' }, result: result(1) })
    expect(screen.getByDisplayValue('A sorted B-tree, no scan.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Next question/ })).toBeTruthy()
    expect(screen.queryByText(/its marks are in your history/)).toBeNull()
  })

  it('asks a follow-up, then marks the whole exchange with the model answer', async () => {
    replies = [
      { ...result(0), score: null, feedback: {}, followup: { n: 0, number: 1, max: 1, question: 'When would Postgres ignore it?' } },
      result(0.9, {
        feedback: {
          verdict: 'correct', feedback: 'Clear and precise.', reference_answer: 'An index is a sorted structure…',
          follow_up_answers: [{ question: 'When would Postgres ignore it?', answer: 'Low selectivity.' }],
          points: [
            { point: 'Sorted lookups', met: 'yes', note: '', tier: 1, counted: true, under: null },
            { point: 'Selectivity', met: 'no', note: '', tier: 3, counted: false, under: null },
            { point: 'Scan is cheaper', met: 'yes', note: '', tier: 2, counted: true, under: 0 },
          ],
        },
        interview: { stage: 1, raised: false, round: 'knowledge', next_resolve: '2026-11-20T10:00:00Z' },
      }),
    ]
    const { onAnswered, onContinue } = show(item('short', { prompt: 'Why does an index help?' }), info({ primer: '**How it is marked**' }))
    expect(screen.getByText('In Acme AI\'s style')).toBeTruthy()
    expect(screen.getByText('How it is marked')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'A sorted B-tree, no scan.' } })
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    expect(await screen.findByText('When would Postgres ignore it?')).toBeTruthy()
    expect(onAnswered).not.toHaveBeenCalled() // nothing is marked mid-exchange
    expect(sent[0]).toMatchObject({ response: { text: 'A sorted B-tree, no scan.' }, confidence: 3 })

    fireEvent.change(screen.getByLabelText('Answer to follow-up 1'), { target: { value: 'When most rows match.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Answer the follow-up' }))
    expect(await screen.findByText('A strong answer')).toBeTruthy()
    expect(sent[1]).toMatchObject({ response: { text: 'When most rows match.' }, confidence: 3 })
    expect(onAnswered).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Model answer')).toBeTruthy()
    expect(screen.getByText('Low selectivity.')).toBeTruthy()
    expect(screen.getByText(/the role's bar · later/)).toBeTruthy() // shown, not counted yet
    expect(screen.getAllByText('follow-up 1')).toHaveLength(2) // the question asked, and its marks
    expect(screen.getByText(/Back to re-solve from scratch/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Next question/ }))
    expect(onContinue).toHaveBeenCalled()
  })

  it('draws code in a point, and in its note, as code', () => {
    const points = [{ point: 'Says `dict` finds a key by its hash', met: 'mostly' as const, note: 'Name `hash()` too', tier: 1, counted: true, under: null }]
    show(item('short'), info(), { answered: true }, { response: { text: 'By hashing it.' }, result: result(1, { feedback: { verdict: 'correct', points } }) })
    expect(screen.getByText('dict', { selector: 'code' }).closest('li')!.textContent).toBe('Says dict finds a key by its hashName hash() toocore')
    expect(screen.getByText('hash()', { selector: 'code' })).toBeTruthy()
  })

  it('says what comes after a miss', async () => {
    replies = [result(0.2, { feedback: { verdict: 'incorrect', points: [] }, teaching: { topic_id: 'db-indexes', level: 2, name: 'Indexes' } })]
    show(item('mcq'), info())
    fireEvent.click(screen.getByText('It appends'))
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    expect(await screen.findByText('Not yet')).toBeTruthy()
    expect(screen.getByText('Indexes')).toBeTruthy()
    expect(sent[0]).toMatchObject({ response: { choice: 0 } })
  })
})

describe('a coding question', () => {
  it('sends the approach, complexity and edge cases with the code, and runs only the examples', async () => {
    replies = [result(1.0, { feedback: { verdict: 'correct', points: [], tests: [{ name: 't', passed: true, message: '' }], passed: 3, total: 3,
      reference_answer: 'def two_sum(nums, target):\n    seen = {}\n    return seen' } })]
    show(item('code', { starter_code: 'def two_sum(nums, target):\n    pass\n' }), info({ round: 'coding', round_name: 'Coding', has_examples: true, minutes: 25 }))
    fireEvent.change(screen.getByLabelText('Approach'), { target: { value: 'Hash map of seen values' } })
    fireEvent.change(await screen.findByLabelText('Code'), { target: { value: 'def two_sum(n, t): return [0, 1]' } })
    fireEvent.change(screen.getByLabelText('Complexity'), { target: { value: 'O(n) time, O(n) space' } })
    fireEvent.change(screen.getByLabelText('Edge cases and tests'), { target: { value: 'No pair; duplicates' } })
    fireEvent.click(screen.getByRole('button', { name: /Run the examples/ }))
    await waitFor(() => expect(runs).toHaveLength(1))
    expect(runs[0]).toEqual({ code: 'def two_sum(n, t): return [0, 1]', item_id: 7 })
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    await screen.findByText('A strong answer')
    expect(screen.getByRole('region', { name: 'Model answer' }).textContent).toContain('def two_sum(nums, target):\n    seen = {}')
    expect(screen.getByRole('region', { name: 'Yours' }).textContent).toContain('def two_sum(n, t): return [0, 1]')
    expect(sent[0].response).toEqual({ code: 'def two_sum(n, t): return [0, 1]', approach: 'Hash map of seen values',
      complexity: 'O(n) time, O(n) space', edge_cases: 'No pair; duplicates' })
  })

  it("has no Run button when the company's interviews don't run code", () => {
    show(item('code'), info({ round: 'coding', round_name: 'Coding', can_run_code: false }))
    expect(screen.queryByRole('button', { name: /Run/ })).toBeNull()
    expect(screen.getByText(/don't run code/)).toBeTruthy()
  })

  it('points a reported LeetCode problem out to LeetCode, never copying it', () => {
    show(item('linkout', { prompt: '[Two Sum](https://leetcode.com/problems/two-sum/) on LeetCode.' }),
      info({ round: 'coding', round_name: 'Coding', provenance: 'reported', source: { reported_on: '2026-09' },
        linkout: { slug: 'two-sum', title: 'Two Sum', url: 'https://leetcode.com/problems/two-sum/' } }))
    expect(screen.getByText('Reported at Acme AI, 2026-09')).toBeTruthy()
    expect(screen.getByRole('link', { name: /Open Two Sum on LeetCode/ }).getAttribute('href')).toBe('https://leetcode.com/problems/two-sum/')
    expect(screen.queryByRole('button', { name: /Run/ })).toBeNull()
  })
})

describe('a system design stage', () => {
  it('previews the Mermaid diagram as you write it, and sends it with the answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    replies = [result(0.9, { feedback: { verdict: 'correct', points: [] } })]
    show(item('short'), info({ round: 'design', round_name: 'System design', stage: 3, stage_name: 'High-level design', minutes: 10 }))
    expect(screen.getByText('Stage 4 of 5 · High-level design')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'An API in front of a KV store' } })
    fireEvent.change(screen.getByLabelText('Diagram (Mermaid)'), { target: { value: 'flowchart LR\n  api --> kv' } })
    await act(async () => void vi.advanceTimersByTime(700))
    expect(screen.getByText(/drawn: flowchart LR/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    await screen.findByText('A strong answer')
    expect(sent[0].response).toEqual({ text: 'An API in front of a KV store', diagram: 'flowchart LR\n  api --> kv' })
  })
})

describe('the soft timer', () => {
  it('turns amber past the usual time and never stops you', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    show(item('short'), info({ minutes: 1 }))
    expect(screen.getByText('0 / 1 min')).toBeTruthy()
    await act(async () => void vi.advanceTimersByTime(75_000))
    const timer = screen.getByText('1 / 1 min')
    expect(timer.className).toContain('text-warn')
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).disabled).toBe(false)
  })
})

describe('the interview ladder', () => {
  const guide = {
    name: 'Estimates', goal: 'Rough numbers that decide the design.', skeleton: ['Assumptions', 'Requests per second'],
    checklist: ['Every number starts from an assumption'], pitfalls: ['Precise arithmetic'],
  }
  const ladder = (extra: Partial<LadderInfo> = {}): LadderInfo => ({
    kind: 'design', rung: 1, name: 'One section at a time', timed: false, pausable: true, tutor: true, full: false,
    help: 'guide', guide, checklist: guide.checklist, context: [], givens: '', section: 1, section_name: 'Estimates',
    mode: null, sitting: null, ...extra,
  })
  const design = (l: LadderInfo) => info({ round: 'design', round_name: 'System design', minutes: 6, ladder: l })

  it('puts the guide to the section beside a one-section question, with what is already settled', () => {
    show(item('short'), design(ladder({ givens: 'Requirements: 1M pastes a day.' })))
    expect(screen.getByText('Rung 1 of 4 · One section at a time')).toBeTruthy()
    expect(screen.getByText('already settled')).toBeTruthy()
    expect(screen.getByText('Requirements: 1M pastes a day.')).toBeTruthy()
    expect(screen.getByText('Guide: Estimates')).toBeTruthy()
    expect(screen.getByText('Requests per second')).toBeTruthy()
    expect(screen.getByText('Every number starts from an assumption')).toBeTruthy()
    expect(screen.getByText('Precise arithmetic')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Hint/ })).toBeTruthy()
  })

  it('gives the earlier sections as settled at the guided rungs, and only a checklist at rung 3', () => {
    show(item('short'), design(ladder({
      rung: 3, name: 'Whole question, with a checklist', help: 'checklist', guide: null,
      context: [{ name: 'Requirements', text: 'Your requirements answer', yours: true }],
    })))
    expect(screen.getByText('Checklist')).toBeTruthy()
    expect(screen.queryByText(/Guide:/)).toBeNull()
    expect(screen.getByText('Earlier sections (your answers)')).toBeTruthy()
  })

  it('is one sitting on one clock at the top rung, with no hints', () => {
    const started = new Date(Date.now() - 12 * 60_000).toISOString()
    show(item('short'), design(ladder({
      rung: 4, name: 'Whole question, timed, no help', timed: true, pausable: false, tutor: false, help: null, guide: null,
      checklist: [], sitting: { started_at: started, minutes: 45 },
    })))
    expect(screen.getByText('12 / 45 min, whole question')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Hint/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Ask the interviewer/ })).toBeTruthy() // clarifying is still allowed
  })

  it('puts you in the box to ask the interviewer, and back where you were when you close it', () => {
    show(item('short'), design(ladder()))
    const ask = screen.getByRole('button', { name: /Ask the interviewer/ })
    ask.focus()
    fireEvent.click(ask)
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Ask a clarifying question…'))
    fireEvent.click(screen.getByRole('button', { name: 'Close interviewer' }))
    return waitFor(() => expect(document.activeElement).toBe(ask))
  })

  it('asks a coding question for the plan only: no code, and both boxes before submitting', async () => {
    replies = [result(0.9, { feedback: { verdict: 'correct', points: [], plan_only: true } })]
    const plan = ladder({ kind: 'coding', name: 'Plan only, no code', section: null, section_name: null, mode: 'plan',
      guide: { ...guide, name: 'Plan only' } })
    show(item('code', { starter_code: 'def f():\n    pass\n' }), info({ round: 'coding', round_name: 'Coding', ladder: plan }))
    expect(screen.queryByLabelText('Code')).toBeNull()
    expect(screen.queryByRole('button', { name: /Run/ })).toBeNull()
    fireEvent.change(screen.getByLabelText('Approach'), { target: { value: 'Brute force, then a hash map' } })
    expect((screen.getByRole('button', { name: /Fairly sure/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Complexity'), { target: { value: 'O(n)' } })
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    await screen.findByText('A strong answer')
    expect(sent[0].response).toEqual({ approach: 'Brute force, then a hash map', complexity: 'O(n)' })
  })

  it('submits on a second press of the same button, not a stray first click', async () => {
    replies = [result(0.9, { feedback: { verdict: 'correct', points: [] } })]
    show(item('short'), info())
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'A sorted B-tree, no scan.' } })
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    expect(sent).toHaveLength(0)
    expect(screen.getByRole('button', { name: /Certain/ }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    await waitFor(() => expect(sent).toHaveLength(1))
  })

  it('says when you move up a rung, and that a question left part-way picks up later', async () => {
    replies = [result(0.9, { feedback: { verdict: 'correct', points: [] },
      ladder: { kind: 'design', result: 0.9, moved: 'up', rung: 2, name: 'A few sections together' } })]
    show(item('short'), design(ladder()), { unit_end: false })
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: '100 writes a second' } })
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    expect(await screen.findByText(/Up a rung: a few sections together from now on \(rung 2 of 4\)/)).toBeTruthy()
    expect(screen.getByText(/picks up from the next section/)).toBeTruthy()
  })
})

describe('key terms', () => {
  const bucket = { id: 'token-bucket', name: 'Token bucket', card: 'A bucket refills at a **steady rate**.', got: false }

  it('shows a new term\'s card first, then puts it away while you answer, and brings it back with the marks', async () => {
    show(item('short', { prompt: 'What does a token bucket do with a burst?' }), info({ key_term: bucket }))
    expect(screen.getByText('Key term · Token bucket')).toBeTruthy()
    expect(screen.getByText(/New key term:/)).toBeTruthy()
    expect(screen.getByText('steady rate')).toBeTruthy()
    expect(screen.queryByText('What does a token bucket do with a burst?')).toBeNull()
    expect(screen.queryByLabelText('Your answer')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Ask me the question' }))
    expect(screen.getByText('What does a token bucket do with a burst?')).toBeTruthy()
    expect(screen.queryByText('steady rate')).toBeNull()
    expect(screen.getByText(/comes back with your marks/)).toBeTruthy()

    replies.push(result(1))
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Lets it through up to the size' } })
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    fireEvent.click(screen.getByRole('button', { name: /Certain/ }))
    expect(await screen.findByText('steady rate')).toBeTruthy()
  })

  it('shows how this profile uses a shared term under its card', () => {
    show(item('short'), info({ key_term: { ...bucket, note: 'Each partner gets **its own** bucket.' } }))
    expect(screen.getByText('here')).toBeTruthy()
    expect(screen.getByText('its own')).toBeTruthy()
  })

  it('asks a term already got straight away, with its card put away', () => {
    show(item('short', { prompt: 'What does a token bucket do with a burst?' }), info({ key_term: { ...bucket, got: true } }))
    expect(screen.getByText('What does a token bucket do with a burst?')).toBeTruthy()
    expect(screen.queryByText('steady rate')).toBeNull()
  })

  it('lists a design question\'s terms beside it, saying which are not got yet', () => {
    const terms = [bucket, { id: 'http-429', name: 'HTTP 429', card: 'Too many requests.', got: true }]
    show(item('short'), info({ round: 'design', round_name: 'System design', key_terms: terms }))
    const list = screen.getByText('Key terms for this question').closest('details')!
    expect(list.open).toBe(true)
    expect(screen.getByText(/1 not got yet/)).toBeTruthy()
    expect(screen.getByLabelText('got')).toBeTruthy()
    expect(screen.getByLabelText('not got yet')).toBeTruthy()
  })
})

describe('break it down', () => {
  const design = () => info({ round: 'design', round_name: 'System design' })

  it('swaps a stuck design question for small questions on it, sending your draft to come back with it', async () => {
    const { onReplaced } = show(item('short', { prompt: 'Design the order pipeline: requirements.' }), design())
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'Card payments, 3PL' } })
    fireEvent.click(screen.getByRole('button', { name: /Break it down/ }))
    await waitFor(() => expect(onReplaced).toHaveBeenCalledWith({ type: 'item', next: 'the first small question' }))
    expect(brokenDown).toEqual([{ answer: { text: 'Card payments, 3PL' } }])
  })

  it('says what it is doing while they are written', async () => {
    vi.mocked(fetch).mockImplementation(() => new Promise(() => {}))
    show(item('short', { prompt: 'Design the order pipeline: requirements.' }), design())
    fireEvent.click(screen.getByRole('button', { name: /Break it down/ }))
    expect(screen.getByText('Writing smaller questions on this section…')).toBeTruthy()
  })

  it('is only for system design, and not at the top rung', () => {
    show(item('short'), info())
    expect(screen.queryByRole('button', { name: /Break it down/ })).toBeNull()
  })

  it('names the section a small question helps with', () => {
    show(item('short'), info({ breakdown: 'Requirements' }))
    expect(screen.getByText('Breaking it down · Requirements')).toBeTruthy()
  })

  it('brings the design question back with your draft after its small questions', () => {
    show(item('short'), design(), { held_answer: { text: 'Card payments, 3PL' }, broken_down: true })
    expect((screen.getByLabelText('Your answer') as HTMLTextAreaElement).value).toBe('Card payments, 3PL')
    expect(screen.getByText(/now put them together/)).toBeTruthy()
  })
})

describe('provenance', () => {
  it('names each source', () => {
    expect(provenanceLabel(info({ provenance: 'cv' }))).toBe('From your CV')
    expect(provenanceLabel(info({ provenance: 'cv', experience: 'Northwind Robotics' }))).toBe('About your work at Northwind Robotics')
    expect(provenanceLabel(info({ provenance: 'debrief' }))).toBe('From your debrief')
    expect(provenanceLabel(info({ provenance: 'general' }))).toBe('A common interview question')
    expect(provenanceLabel(info({ provenance: 'codebase', codebase: 'Tinyshop' }))).toBe('About Tinyshop')
    expect(provenanceLabel(info({ provenance: 'own' }))).toBe('Your question')
  })

  it('keeps your own wording of a question you added, when the prompt words it differently', () => {
    show({ ...item('short'), prompt: 'Design a URL shortener. Start with the requirements.' },
      info({ provenance: 'own', original: 'desing a url shortner' }))
    expect(screen.getByText('Your question')).toBeTruthy()
    fireEvent.click(screen.getByText('As you wrote it'))
    expect(screen.getByText('desing a url shortner')).toBeTruthy()
  })

  it("doesn't repeat your wording when the prompt is it", () => {
    show({ ...item('short'), prompt: 'What is a mutex?' }, info({ provenance: 'own', original: 'What is  a mutex?\n' }))
    expect(screen.queryByText('As you wrote it')).toBeNull()
  })
})

describe('answering from the keyboard', () => {
  const key = (k: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key: k, ...extra })

  it('letters pick an option, and a number twice sends it with how sure you are', async () => {
    replies = [result(1)]
    show(item('mcq'), info())
    key('b')
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false'])
    key('3')
    expect(sent).toHaveLength(0)
    key('3')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ response: { choice: 1 }, confidence: 3 })
  })

  it('0 twice is "I don’t know", and H asks for a hint', async () => {
    replies = [result(0)]
    show(item('mcq'), info())
    key('h')
    expect(tutor.send).toHaveBeenCalledWith('Give me a hint.', expect.anything())
    key('0')
    key('0')
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ dont_know: true, hints_used: 1 })
  })

  it('counts a hint only if it arrives', () => {
    show(item('mcq'), info())
    key('h')
    expect(screen.getByRole('button', { name: /^H Hint \(1\/4\)/ })).toBeTruthy()
    const [, asked] = vi.mocked(tutor.send).mock.lastCall!
    act(() => asked!.onDone!(false))
    expect(screen.getByRole('button', { name: /^H Hint$/ })).toBeTruthy()
  })

  it('leaves them alone while you type, until ⌘↵ leaves the box', async () => {
    replies = [result(1)]
    show(item('short'), info())
    const box = screen.getByLabelText('Your answer')
    fireEvent.change(box, { target: { value: 'A sorted B-tree.' } })
    box.focus()
    key('3')
    key('3')
    expect(sent).toHaveLength(0)
    key('Enter', { metaKey: true })
    expect(document.activeElement).toBe(document.body)
    key('3')
    key('3')
    await waitFor(() => expect(sent).toHaveLength(1))
  })

  it('does nothing before there is an answer to send, or a hint where the rung allows none', () => {
    vi.mocked(tutor.send).mockClear()
    const checklist: string[] = []
    show(item('short'), info({ ladder: { kind: 'design', rung: 4, name: 'In full', tutor: false, full: true, guide: null, checklist, context: [], givens: '', mode: null, sitting: null } as unknown as LadderInfo }))
    key('3')
    key('3')
    key('h')
    expect(sent).toHaveLength(0)
    expect(tutor.send).not.toHaveBeenCalled()
  })
})

describe('the time taken', () => {
  it('carries on from where it was when you leave the question and come back', () => {
    vi.useFakeTimers()
    show(item('short'), info({ minutes: 20 }))
    act(() => void vi.advanceTimersByTime(7 * 60_000))
    expect(screen.getByText(/7 \/ 20 min/)).toBeTruthy()
    cleanup()
    vi.advanceTimersByTime(30 * 60_000) // away: not time on the question
    show(item('short'), info({ minutes: 20 }))
    expect(screen.getByText(/7 \/ 20 min/)).toBeTruthy()
  })
})
