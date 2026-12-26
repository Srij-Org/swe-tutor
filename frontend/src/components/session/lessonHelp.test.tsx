// "Help me get this" on a lesson part, as you use it: open the menu (click or H), pick a kind (or its
// number), read the card in the side sheet, keep it, ask for it again when it's still not clear, and
// ask the tutor about it, against a faked server.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HelpCard, ItemPayload, Lesson, Step } from '../../api'
import { expectAccessible } from '../../test/axe'
import { fakeServer } from '../../test/fakeServer'
import { item, itemStep, result, TOPIC } from '../../test/fixtures'
import { ItemStep } from './ItemStep'
import type { TutorThread } from '../Tutor'
import { ReteachStep } from './LessonHelp'
import { LessonStep } from './LessonStep'

const lesson: Lesson = {
  title: 'Redirection',
  hook: 'Logs pile up.',
  parts: [
    { skill: 'Appending with >>', explanation_md: 'It adds to the end.', worked_example: { problem: 'Append', steps: [], final_answer: '' } },
    { skill: 'Truncating with >', explanation_md: 'It empties the file first.', worked_example: { problem: 'Replace', steps: [], final_answer: '' } },
  ],
  key_takeaways: [],
  common_mistakes: [],
}

const data: Extract<Step, { type: 'lesson' }> = {
  type: 'lesson',
  step: { type: 'lesson', topic_id: TOPIC.id, level: 1, part: 1 },
  topic: TOPIC,
  lesson,
  lesson_id: 42,
  style: 'worked',
  progress: { done: 1, total: 6, minutes_left: 10 },
}

let made = 0
const card = (over: Partial<HelpCard> = {}): HelpCard => ({
  id: 100 + made, topic_id: TOPIC.id, level: 1, part: 'Truncating with >', kind: 'example', focus: '', round: 0,
  item_id: null, kept: false, expires_at: '2027-01-05T00:00:00Z', created_at: '2026-12-06T00:00:00Z', fits: true,
  better_kind: '', title: 'Another example', body_md: 'Writing `> out.txt` twice keeps only the second line.',
  trace: null, chart: null, check: null, checked: null, part_requests: 1, rewrite_offer: false, ...over,
})

const mcq: ItemPayload = { id: 900, kind: 'mcq', prompt: 'What does `> out.txt` do first?', level: 1, difficulty: 1,
  choices: ['Appends', 'Empties the file'] }

let server: ReturnType<typeof fakeServer>
let stored: HelpCard[]

beforeEach(() => {
  made = 0
  stored = []
  server = fakeServer([
    [/\/topics\/.*\/help\?level=1/, () => stored],
    [/\/lessons\/42\/help/, (body) => {
      made += 1
      const previous = stored.find((c) => c.id === body?.previous_id)
      return card({
        kind: body?.kind as HelpCard['kind'],
        focus: String(body?.focus ?? ''),
        round: previous ? previous.round + 1 : 0,
        check: body?.kind === 'compare' ? mcq : null,
        title: previous ? `Take ${previous.round + 2}` : 'Another example',
        trace: body?.kind === 'trace'
          ? { title: 'Two writes', columns: ['log.txt'], steps: [
              { label: 'start', state: { 'log.txt': 'a' }, note: 'One line.', predict: '' },
              { label: '> b', state: { 'log.txt': 'b' }, note: 'Emptied, then written.', predict: '' }] }
          : null,
      })

    }],
    [/\/lesson-help\/\d+\/check/, (body) =>
      body?.dont_know
        ? { attempt_id: 6, score: 0, feedback: { verdict: 'dont_know', correct_choice: 1, explanation: '`>` truncates first.' }, mastery: null, newly_mastered: false, knocked_out: [] }
        : { attempt_id: 5, score: 1, feedback: { verdict: 'correct', correct_choice: 1, explanation: '`>` truncates first.' }, mastery: null, newly_mastered: false, knocked_out: [] }],
    [/\/lesson-help\/\d+/, (body, url) => ({ ...card({ id: Number(url.split('/').pop()) }), ...body, expires_at: body?.kept ? null : 'x' })],
    [/\/lesson-breakdown\/42/, () => ({ concepts: [{ name: 'File descriptors', what: 'Where output goes', phrase: '' }] })],
  ])
})

function show() {
  const onAsk = vi.fn()
  const onWide = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <LessonStep data={data} sessionId={1} onContinue={vi.fn()} onAsk={onAsk} onWide={onWide} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onAsk, onWide }
}

const helpPanel = () => screen.getByRole('complementary', { name: 'Help with this part' })

describe('help on a lesson part', () => {
  it('opens with H, writes the kind you pick by its number, and shows the card in the side sheet', async () => {
    const { onWide } = show()
    await act(async () => {})
    fireEvent.keyDown(document.body, { key: 'h' })
    const panel = helpPanel()
    expect(onWide).toHaveBeenLastCalledWith(true) // the page moves the lesson over to make room for the sheet
    expect(within(panel).getByRole('button', { name: /Picture it/ })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: '2' })
    expect(await within(panel).findByText('Another example', { selector: 'h3' })).toBeTruthy()
    expect(within(panel).getByText(/keeps only the second line/)).toBeTruthy()
    expect(server.sent(/\/lessons\/42\/help/)).toEqual([{ part: 1, kind: 'example', focus: '', unclear: '', previous_id: null }])
    await expectAccessible()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('complementary', { name: 'Help with this part' })).toBeNull()
    expect(onWide).toHaveBeenLastCalledWith(false)
  })

  it('spreads the sheet over the whole window and back, remembered for next time', async () => {
    localStorage.removeItem('tutor.helpFull')
    show()
    fireEvent.click(screen.getByRole('button', { name: /Help me get this/ }))
    const whole = within(helpPanel()).getByRole('button', { name: 'Help on the whole window' })
    expect(whole.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(whole)
    expect(whole.getAttribute('aria-pressed')).toBe('true')
    expect(localStorage.getItem('tutor.helpFull')).toBe('1')
    fireEvent.click(within(helpPanel()).getByRole('button', { name: 'Close help' }))
    fireEvent.click(screen.getByRole('button', { name: /Help me get this/ }))
    expect(within(helpPanel()).getByRole('button', { name: 'Help on the whole window' }).getAttribute('aria-pressed')).toBe('true')
    localStorage.removeItem('tutor.helpFull')
  })

  it('asks about the text you selected in the part', async () => {
    show()
    const text = screen.getByText('It empties the file first.')
    const range = document.createRange()
    range.selectNodeContents(text)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    fireEvent.click(screen.getByRole('button', { name: /Help me get this/ }))

    const focus = within(helpPanel()).getByRole('textbox', { name: /Focus on/ }) as HTMLTextAreaElement
    expect(focus.value).toBe('It empties the file first.')
    fireEvent.click(within(helpPanel()).getByRole('button', { name: /Go deeper/ }))
    await within(helpPanel()).findByText('Another example', { selector: 'h3' })
    expect(server.sent(/\/lessons\/42\/help/)[0]).toMatchObject({ kind: 'deeper', focus: 'It empties the file first.' })
  })

  it('keeps a card, rewrites it twice when still not clear, then offers a catch-up', async () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: /Help me get this/ }))
    fireEvent.click(within(helpPanel()).getByRole('button', { name: /Another example/ }))
    const panel = helpPanel()
    await within(panel).findByText('Another example', { selector: 'h3' })
    stored = [card({ id: 101 })]

    fireEvent.click(within(panel).getByRole('button', { name: /^Keep/ }))
    expect(await within(panel).findByText(/Kept under this part/)).toBeTruthy()
    expect(server.sent(/\/lesson-help\/101/)).toEqual([{ kept: true }])

    fireEvent.click(within(panel).getByRole('button', { name: /Still not clear/ }))
    fireEvent.change(within(panel).getByRole('textbox', { name: /What's still unclear/ }), { target: { value: 'why only the second?' } })
    fireEvent.click(within(panel).getByRole('button', { name: /Explain it another way/ }))
    await within(panel).findByText('Take 2', { selector: 'h3' })
    expect(server.sent(/\/lessons\/42\/help/)[1]).toEqual({ part: 1, kind: 'example', focus: '', unclear: 'why only the second?', previous_id: 101 })
    stored.push(card({ id: 102, round: 1 }))

    fireEvent.click(within(panel).getByRole('button', { name: /Still not clear/ }))
    fireEvent.click(within(panel).getByRole('button', { name: /Explain it another way/ }))
    await within(panel).findByText('Take 3', { selector: 'h3' })
    expect(within(panel).getAllByRole('tab')).toHaveLength(3) // each version is its own tab

    fireEvent.click(within(panel).getByRole('button', { name: /Try a catch-up instead/ }))
    expect(await screen.findByRole('button', { name: /File descriptors/ })).toBeTruthy() // "New to me" opened
  })

  it("shows this part's earlier cards, not other parts', and removes one on the second press", async () => {
    stored = [card({ id: 7, title: 'Pictured', kind: 'picture' }), card({ id: 8, part: 'Appending with >>', title: 'Other part' })]
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Help me get this \(1\)/ }))
    const panel = helpPanel()
    expect(within(panel).getByText('Pictured', { selector: 'h3' })).toBeTruthy()
    expect(within(panel).queryByText('Other part')).toBeNull()
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove' }))
    expect(server.sent(/\/lesson-help\/7/)).toEqual([]) // it took a call to write, and nothing brings it back
    fireEvent.click(within(panel).getByRole('button', { name: 'Press again to remove it' }))
    await vi.waitFor(() => expect(server.sent(/\/lesson-help\/7/)).toEqual([{ archived: true }]))
    await vi.waitFor(() => expect(within(panel).queryByText('Pictured')).toBeNull())
  })

  it('steps through a trace, asked for with its number key', async () => {
    show()
    await act(async () => {})
    fireEvent.keyDown(document.body, { key: 'h' })
    expect(within(helpPanel()).getAllByRole('button', { name: /Step through it|Chart it/ })).toHaveLength(2)
    fireEvent.keyDown(document.body, { key: '7' })
    const table = await within(helpPanel()).findByRole('table', { name: 'Two writes' })
    expect(server.sent(/\/lessons\/42\/help/)[0]).toMatchObject({ kind: 'trace' })
    fireEvent.click(within(helpPanel()).getByRole('button', { name: /Next/ }))
    expect(within(table).getAllByRole('row')).toHaveLength(3)
  })

  it('draws a chart, whose code comes when there is one to draw', async () => {
    stored = [card({ id: 7, kind: 'chart', title: 'How it grows', chart: { kind: 'line', x_label: 'n', y_label: 'steps', log_y: false,
      series: [{ name: 'O(n)', points: [[1, 1], [10, 10]] }], notice: 'Ten times the input, ten times the steps.' } })]
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Help me get this \(1\)/ }))
    expect(await within(helpPanel()).findByRole('img', { name: /steps against n: O\(n\)/ })).toBeTruthy()
    expect(within(helpPanel()).getByText('Ten times the input, ten times the steps.')).toBeTruthy()
  })

  it('asks the tutor about a card, with the card in the message', async () => {

    const { onAsk } = show()
    fireEvent.click(screen.getByRole('button', { name: /Help me get this/ }))
    fireEvent.click(within(helpPanel()).getByRole('button', { name: /Another example/ }))
    const panel = helpPanel()
    await within(panel).findByText('Another example', { selector: 'h3' })
    fireEvent.change(within(panel).getByRole('textbox', { name: /Ask the tutor about this/ }), { target: { value: 'And with >>?' } })
    fireEvent.click(within(panel).getByRole('button', { name: /^Ask$/ }))
    expect(onAsk).toHaveBeenCalledTimes(1)
    const message = onAsk.mock.calls[0][0] as string
    expect(message).toContain('Another example')
    expect(message).toContain('keeps only the second line')
    expect(message).toContain('And with >>?')
  })

  it('asks its check question straight after the card, and marks your answer', async () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: /Help me get this/ }))
    fireEvent.click(within(helpPanel()).getByRole('button', { name: /Compare it/ }))
    const check = await within(helpPanel()).findByRole('group', { name: 'Quick check' })
    expect(within(check).getByText(/do first\?/)).toBeTruthy()
    const mark = within(check).getByRole('button', { name: /^Check$/ }) as HTMLButtonElement
    expect(mark.disabled).toBe(true) // nothing picked yet
    fireEvent.click(within(check).getByRole('radio', { name: /Empties the file/ }))
    fireEvent.click(mark)
    expect(await within(check).findByText('Correct')).toBeTruthy()
    expect(within(check).getByText(/truncates first/)).toBeTruthy()
    expect(server.sent(/\/lesson-help\/\d+\/check/)).toEqual([{ response: { choice: 1 }, dont_know: false, session_id: 1 }])
    await expectAccessible()
  })

  it("lets you skip the check question, or say you don't know", async () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: /Help me get this/ }))
    fireEvent.click(within(helpPanel()).getByRole('button', { name: /Compare it/ }))
    const panel = helpPanel()
    fireEvent.click(within(await within(panel).findByRole('group', { name: 'Quick check' })).getByRole('button', { name: /Skip/ }))
    expect(within(panel).queryByRole('group', { name: 'Quick check' })).toBeNull()
    expect(server.sent(/\/check/)).toEqual([]) // nothing recorded
    fireEvent.click(within(panel).getByRole('button', { name: /Check yourself/ })) // back when you want it
    const check = within(panel).getByRole('group', { name: 'Quick check' })
    fireEvent.click(within(check).getByRole('button', { name: /Don't know/ }))
    expect(await within(check).findByText(/here's the answer/)).toBeTruthy()
    expect(server.sent(/\/check/)[0]).toMatchObject({ dont_know: true })
  })

  it('shows how you did on a check question answered before', async () => {
    stored = [card({ id: 9, check: mcq, checked: { attempt_id: 3, score: 0, feedback: { verdict: 'incorrect', correct_choice: 1 },
      mastery: null, newly_mastered: false, knocked_out: [] } })]
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Help me get this \(1\)/ }))
    const check = within(helpPanel()).getByRole('group', { name: 'Quick check' })
    expect(within(check).getByText('Not quite')).toBeTruthy()
    expect(within(check).queryByRole('button', { name: /^Check$/ })).toBeNull()
  })
})

describe('the rewrite offer', () => {
  it('offers to rewrite a part after three requests, and rewrites it when asked', async () => {
    server.routes.unshift([/\/lessons\/42\/parts\/1\/rewrite/, () => ({ ...lesson.parts![1], explanation_md: 'New text' })])
    stored = [card({ id: 7, part_requests: 3, rewrite_offer: true }), card({ id: 8, part: 'Appending with >>', part_requests: 3 })]
    show()
    const offer = await screen.findByRole('button', { name: /Rewrite this part/ })
    expect(screen.getAllByRole('button', { name: /Rewrite this part/ })).toHaveLength(1) // only where it's offered
    expect(screen.getByText(/asked for help on this part 3 times/)).toBeTruthy()
    fireEvent.click(offer)
    await vi.waitFor(() => expect(server.sent(/\/parts\/1\/rewrite/)).toHaveLength(1))
    await expectAccessible()
  })
})

describe('the nudge after a missed lesson question', () => {
  it('opens the lesson above the question with the suggested help on that part', async () => {
    server.routes.unshift(
      [/\/sessions\/1\/answer/, () => result(0, { help_nudge: { part: 1, kind: 'trace' } })],
      [/\/lessons\/tool-shell\/1$/, () => ({ lesson, lesson_id: 42 })],
    )
    const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: false, setOpen: vi.fn() } as unknown as TutorThread
    const onHelpOpen = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ItemStep data={itemStep(item('mcq', { level: 1 }), 'check')} sessionId={1} tutor={tutor}
            onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} onHelpOpen={onHelpOpen} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    const nudge = await screen.findByRole('button', { name: /Step through it/ }) // a check step hides the lesson until answered
    fireEvent.click(nudge)
    expect(await screen.findByRole('table', { name: 'Two writes' })).toBeTruthy() // the trace, on part 2
    expect(server.sent(/\/lessons\/42\/help/)).toEqual([{ part: 1, kind: 'trace', focus: '', unclear: '', previous_id: null }])
    expect(screen.getByRole('complementary', { name: 'Help with this part' })).toBeTruthy()
    expect(onHelpOpen).toHaveBeenLastCalledWith(true) // the page moves the question over to make room for the sheet

    // One part's sheet at a time: opening part 1's help closes part 2's.
    fireEvent.click(screen.getAllByRole('button', { name: /Help me get this/ })[0])
    expect(screen.getAllByRole('complementary', { name: 'Help with this part' })).toHaveLength(1)
    expect(screen.queryByRole('table', { name: 'Two writes' })).toBeNull()
    expect(onHelpOpen).toHaveBeenLastCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: 'Close help' }))
    expect(screen.queryByRole('complementary', { name: 'Help with this part' })).toBeNull()
    expect(onHelpOpen).toHaveBeenLastCalledWith(false)
  })
})

describe('a re-teach card', () => {
  it('explains the idea again with a quick check, and moves on with Continue or Enter', async () => {
    const onContinue = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ReteachStep
            data={{
              type: 'reteach_card', step: { type: 'reteach_card', topic_id: TOPIC.id, level: 1, of: 7 }, topic: TOPIC,
              card: card({ title: 'It empties first', check: mcq }), progress: { done: 1, total: 6, minutes_left: 10 },
            }}
            sessionId={4}
            onContinue={onContinue}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByRole('heading', { name: /Another way to see it/ })).toBeTruthy()
    expect(screen.getByText('It empties first')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Quick check' })).toBeTruthy()
    await expectAccessible()
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }))
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(onContinue).toHaveBeenCalledTimes(2)
  })

  it('says easier questions follow when three misses stopped the level', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ReteachStep
            data={{
              type: 'reteach_card', step: { type: 'reteach_card', topic_id: TOPIC.id, level: 1, of: 7, stopped: true }, topic: TOPIC,
              card: card({ check: null }), progress: { done: 1, total: 6, minutes_left: 10 },
            }}
            sessionId={4}
            onContinue={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByText(/then some easier questions, and it's left until tomorrow/)).toBeTruthy()
    expect(screen.queryByText(/twice running/)).toBeNull()
  })
})
