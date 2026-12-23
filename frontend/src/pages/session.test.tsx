// The session page: header, going back a step, ending a session and its recap, and a session that doesn't exist.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemPayload, PastStep, Step } from '../api'
import { parkedKey, readDraft, writeDraft } from '../drafts'
import { expectAccessible } from '../test/axe'
import { item, itemStep, result } from '../test/fixtures'
import { noteWait } from '../waits'
import { NotFoundPage } from './NotFound'
import { SessionPage } from './Session'

type Handler = (url: string, init?: RequestInit) => unknown
let routes: [RegExp, Handler][]

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  routes = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const hit = routes.find(([re]) => re.test(url))
    if (!hit) return json({})
    const out = await hit[1](url, init)
    return out instanceof Response ? out : json(out)
  }))
})

function open(path = '/session/1', client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/session/:id" element={<SessionPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const step: Step = itemStep(item('mcq'))

/** Opens the header's More menu (Not now, Bad question, shortcuts) and returns what it offers. */
async function more() {
  fireEvent.click(await screen.findByRole('button', { name: 'More' }))
  return within(screen.getByRole('menu')).queryAllByRole('menuitem').map((m) => m.textContent ?? '')
}
const closeMore = () => fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })

describe('the session header', () => {
  it('says the time left, not a step count that moves as misses queue retries', async () => {
    routes.push([/\/current$/, () => step])
    open()
    expect(await screen.findByText('About 20 min left')).toBeTruthy()
    expect(screen.queryByText(/of ~10/)).toBeNull()
  })

  it('keeps Back and End in the header, and the rest in a menu that says what each does', async () => {
    routes.push([/\/current$/, () => step])
    open()
    const offered = await more()
    expect(offered).toHaveLength(3)
    expect(offered[0]).toMatch(/^Not now.*waits for another time/)
    expect(offered[1]).toMatch(/^Bad question/)
    expect(offered[2]).toMatch(/^Keyboard shortcuts/)
    expect(document.activeElement?.textContent).toMatch(/^Not now/) // the menu takes the keyboard
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toMatch(/^Bad question/)
    closeMore()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More' }))
  })

  it('says which codebase topic a prerequisite step is on the way to', async () => {
    routes.push([/\/current$/, () => ({ ...step, step: { ...step.step, towards: { id: 'rp-x-architecture', name: 'News Analyser architecture' } } })])
    open()
    expect(await screen.findByText(/on the way to/)).toBeTruthy()
    expect(screen.getByText('News Analyser architecture')).toBeTruthy()
  })

  it("opens a timed mock with its own banner, not an open-ended drill's", async () => {
    const soon = new Date(Date.now() + 60 * 60_000).toISOString()
    routes.push([/\/current$/, () => ({ ...step, progress: { done: 0, total: 6, minutes_left: 60, mock: { minutes: 60, deadline: soon, started_at: new Date().toISOString() } } })])
    open()
    expect(await screen.findByText(/> mock interview 1 · 60 min · ready/)).toBeTruthy()
  })

  it('counts one step as one', async () => {
    routes.push([/\/current$/, () => ({ ...step, progress: { done: 0, total: 1, minutes_left: 0 } })])
    open()
    expect(await screen.findByText(/> session 1 · 1 step · ready/)).toBeTruthy()
  })

  it('offers skipping only until you answer', async () => {
    routes.push([/\/current$/, () => step], [/\/answer$/, () => result(1)])
    open()
    expect((await more()).some((t) => t.startsWith('Not now'))).toBe(true)
    closeMore()
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText('Correct')
    expect((await more()).some((t) => t.startsWith('Not now'))).toBe(false)
  })

  it('holds skipping and going back while an answer is being marked', async () => {
    const mid: Step = { ...step, progress: { ...step.progress, past: 1 } }
    routes.push([/\/current$/, () => mid], [/\/answer$/, () => new Promise(() => {})])
    open()
    expect(await screen.findByText('Back')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText(/Marking your answer/)
    const offered = await more()
    expect(offered.some((t) => t.startsWith('Not now') || t.startsWith('Bad question'))).toBe(false)
    expect(screen.queryByText('Back')).toBeNull()
  })
})

describe('the running count beside the progress bar', () => {
  it('carries on from what the session has added up to when you come back to it', async () => {
    routes.push([/\/current$/, () => ({ ...step, progress: { ...step.progress, tally: { right: 3, learned: 1 } } })])
    open()
    expect((await screen.findByText(/This session so far/)).parentElement?.textContent).toMatch(/^3 right1 level learned/)
  })

  it("takes the session's count from the answer's reply", async () => {
    routes.push([/\/current$/, () => ({ ...step, progress: { ...step.progress, tally: { right: 3, learned: 1 } } })],
      [/\/answer$/, () => result(1, { tally: { right: 4, learned: 2 } })])
    open()
    await screen.findByRole('button', { name: 'More' })
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText('Correct')
    expect(screen.getByText(/This session so far/).parentElement?.textContent).toMatch(/^4 right2 levels learned/)
  })
})

describe('what is left: the level countdown and the rest of the session', () => {
  const outlook = [
    { kind: 'practice', topic_id: 'sh-redirection', name: 'Redirection', level: 2, questions: 2, lesson: false, minutes: 8 },
    { kind: 'review', topic_id: null, name: null, level: null, questions: 5, lesson: false, minutes: 10 },
    { kind: 'new', topic_id: 'sh-pipes', name: 'Pipes', level: 1, questions: 3, lesson: true, minutes: 20 },
  ] as const
  const withPlan: Step = { ...step, progress: { ...step.progress, level: { level: 2, needed: 2, streak: 0, gate: null }, outlook: [...outlook] } }

  it('says what comes next in one line, and the whole plan on P', async () => {
    routes.push([/\/current$/, () => withPlan])
    open()
    expect(await screen.findByText(/Next: 2 more questions on Redirection L2 · then 5 reviews …/)).toBeTruthy()
    expect(screen.getByText('2 more right answers')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'p' })
    const plan = await screen.findByRole('dialog', { name: 'The rest of this session' })
    expect(plan.textContent).toMatch(/3 stretches · 10 questions · about 38 min after this step/)
    const rows = within(plan).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      'Next · PracticeL2Redirection2 more questions~8 min8 min in',
      'Review5 reviewstopics due again~10 min18 min in',
      'NewL1Pipeslesson + 3 questions~20 min38 min in',
    ])
    await expectAccessible()
    fireEvent.keyDown(document.activeElement!, { key: 'p' }) // P closes it again
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('in a custom session, counts its goal in levels and plans all of it', async () => {
    const next = [
      { kind: 'check', topic_id: 'sh-pipes', name: 'Pipes', level: 2, questions: 2, lesson: false, minutes: 8 },
      { kind: 'new', topic_id: 'sh-pipes', name: 'Pipes', level: 1, questions: 4, lesson: true, minutes: 90 },
    ] as const
    routes.push([/\/current$/, () => ({ ...step, progress: { ...step.progress, done: 6, total: 10, minutes_left: 160, goal: { total: 10, left: 9 }, outlook: [...next] } })])
    open()
    expect(await screen.findByText('1 of 10 levels learned · about 2 h 40 min left')).toBeTruthy()
    expect(screen.getByText(/Next: Quick check on Pipes · then New: Pipes L1/)).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'p' })
    const plan = await screen.findByRole('dialog', { name: 'The rest of this session' })
    expect(plan.textContent).toMatch(/about 1 h 40 min after this step/)
    expect(plan.textContent).toMatch(/runs until these are learned, or you end it/)
    await expectAccessible()
  })

  it('leaves P alone while you type an answer', async () => {
    routes.push([/\/current$/, () => ({ ...withPlan, item: item('short') })])
    open()
    const box = await screen.findByRole('textbox')
    fireEvent.keyDown(box, { key: 'p' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('recounts both from the answer, before you continue', async () => {
    routes.push([/\/current$/, () => withPlan],
      [/\/answer$/, () => result(1, { progress: { done: 4, total: 11, minutes_left: 30, level: { level: 2, needed: 1, streak: 1, gate: null },
        outlook: [{ kind: 'retry', topic_id: 'sh-pipes', name: 'Pipes', level: 1, questions: 1, lesson: false, minutes: 3 }] } })])
    open()
    await screen.findByRole('button', { name: 'More' })
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText('Correct')
    expect(screen.getByText('1 more right answer')).toBeTruthy()
    expect(screen.getByText(/Next: Retry Pipes L1/)).toBeTruthy()
    expect(screen.getByText('About 20 min left')).toBeTruthy() // the time left moves on Continue
    // P works with a button focused (Continue is, after answering): only typing keeps it.
    screen.getByRole('button', { name: /Continue/ }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'p' })
    expect(await screen.findByRole('dialog', { name: 'The rest of this session' })).toBeTruthy()
  })
})

describe('Enter after an answer', () => {
  it('continues from the page, but on a button it presses that button', async () => {
    const moved = vi.fn(() => step)
    routes.push([/\/current$/, () => step], [/\/answer$/, () => result(1)], [/\/next$/, moved])
    open()
    await screen.findByRole('button', { name: 'More' })
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText('Correct')
    // On another control (here the More button), Enter is that control's own.
    fireEvent.keyDown(screen.getByRole('button', { name: 'More' }), { key: 'Enter' })
    expect(moved).not.toHaveBeenCalled()
    // The answer's key handler is installed just after the verdict paints: press until it's there
    // (a person can't press that fast, but a test can, and once in a while got there first).
    await waitFor(() => {
      fireEvent.keyDown(document.body, { key: 'Enter' })
      expect(moved).toHaveBeenCalled()
    })
  })
})

describe('moving on', () => {
  const answered: Step = { ...step, step: { ...step.step, answered: true }, answer: { response: { choice: 1 }, result: result(1) } } as Step
  const after: Step = itemStep(item('mcq', { id: 8, prompt: 'Which redirect appends?' }))

  it('goes from one question to the next with nothing in between when the next is ready', async () => {
    let arrive: (s: Step) => void = () => {}
    routes.push([/\/current$/, () => answered], [/\/next$/, () => new Promise<Step>((ok) => (arrive = ok))])
    open()
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }))
    expect(screen.queryByText(/Writing your next question/)).toBeNull() // no flash of the waiting screen
    expect(screen.getByText('What happens?')).toBeTruthy()
    arrive(after)
    expect(await screen.findByText('Which redirect appends?')).toBeTruthy()
    expect(screen.queryByText('What happens?')).toBeNull()
  })

  it('asks the same question again from the start, not as you left it', async () => {
    const again = { ...itemStep(item('mcq')), progress: { ...itemStep(item('mcq')).progress, done: 4 } } as Step
    routes.push([/\/current$/, () => step], [/\/answer$/, () => result(1)], [/\/next$/, () => again])
    open()
    await screen.findByText(/How sure are you/)
    for (const key of ['b', '3', '3']) fireEvent.keyDown(document.body, { key })
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }))
    expect(await screen.findByText(/How sure are you/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull()
  })

  it('says it is writing the question once that takes a moment', async () => {
    routes.push([/\/current$/, () => answered], [/\/next$/, () => new Promise(() => {})])
    open()
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }))
    expect(await screen.findByText('Writing your next question…')).toBeTruthy()
    expect(screen.queryByText('What happens?')).toBeNull()
  })

  it('says how long that usually takes, by the ones you waited for', async () => {
    for (const took of [30, 14_000, 40, 16_000, 15_000]) noteWait('next-step', took)
    routes.push([/\/current$/, () => answered], [/\/next$/, () => new Promise(() => {})])
    open()
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }))
    expect(await screen.findByText('Writing your next question, usually about 15 seconds.')).toBeTruthy()
  })

  it('moves on once, however many times you press Continue', async () => {
    const next = vi.fn(() => new Promise(() => {}))
    routes.push([/\/current$/, () => answered], [/\/next$/, next])
    open()
    const button = await screen.findByRole('button', { name: /Continue/ })
    fireEvent.click(button)
    fireEvent.click(button)
    fireEvent.keyDown(document.body, { key: 'Enter' })
    await waitFor(() => expect(next).toHaveBeenCalled())
    expect(next).toHaveBeenCalledTimes(1)
  })
})

describe('going back a step', () => {
  // The question you're on, with two earlier steps to go back to.
  const now: Step = { ...itemStep(item('mcq', { id: 8, prompt: 'Which redirect appends?' })), progress: { done: 2, total: 6, minutes_left: 9, past: 2 } }
  const missed: PastStep = {
    index: 1,
    count: 2,
    type: 'item',
    step: { type: 'practice', topic_id: 'tool-shell', level: 2 },
    context: 'practice',
    topic: itemStep(item('mcq')).topic,
    item: item('mcq'),
    response: { choice: 0 },
    result: { attempt_id: 41, score: 0, feedback: { verdict: 'incorrect', explanation: '`>` overwrites the file.', correct_choice: 1 },
      note_prompts: ['`>` truncates first'] },
  }
  const earlier: PastStep = { ...missed, index: 0, item: item('mcq', { id: 6, prompt: 'Where does stderr go?' }) }
  let answers: number

  beforeEach(() => {
    answers = 0
    routes.push([/\/current$/, () => now], [/\/past\/1$/, () => missed], [/\/past\/0$/, () => earlier])
    routes.push([/\/answer$/, () => (answers++, result(1))])
  })

  it('shows the last question as you answered it, with its feedback and the note box, then returns to the one you were on', async () => {
    open()
    await screen.findByText('Which redirect appends?')
    fireEvent.keyDown(document.body, { key: 'b' }) // half-answered: picked, not submitted
    fireEvent.click(screen.getByText('Back'))
    expect(await screen.findByText('What happens?')).toBeTruthy()
    expect(screen.getByText('step 2 of 2')).toBeTruthy()
    expect(screen.getByText('Not quite')).toBeTruthy()
    expect(screen.getByText(/overwrites the file/)).toBeTruthy()
    expect(screen.getByText('Note it in your own words')).toBeTruthy()
    expect(screen.queryByText('Some of this was new to me')).toBeNull()
    expect((await more()).some((t) => t.startsWith('Not now'))).toBe(false)
    closeMore()

    // Number keys belong to the hidden question: they mustn't answer it while you look back.
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    expect(answers).toBe(0)

    fireEvent.click(screen.getAllByText('Back to current question')[0])
    expect(screen.queryByText('Looking back')).toBeNull()
    expect(screen.getByText('Which redirect appends?')).toBeTruthy()
    const picked = screen.getByText('It overwrites').closest('button')!
    expect(picked.className).toMatch(/border-accent/) // your pick is still there
  })

  it('moves with ⌥← then the arrow keys and Esc', async () => {
    open()
    await screen.findByText('Which redirect appends?')
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true })
    await screen.findByText('step 2 of 2')
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(await screen.findByText('Where does stderr go?')).toBeTruthy()
    expect(screen.getByText('step 1 of 2')).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    await screen.findByText('step 2 of 2')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByText('Looking back')).toBeNull()
  })

  it('is not where an arrow key on an option takes you', async () => {
    open()
    await screen.findByText('Which redirect appends?')
    const [first, , , last] = screen.getAllByRole('radio')
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(last) // the option before the first is the last
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(screen.queryByText('Looking back')).toBeNull()
  })

  it('waits while the plan or the list of keys is open', async () => {
    open()
    await screen.findByText('Which redirect appends?')
    fireEvent.keyDown(document.body, { key: '?' })
    const keys = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
    for (const k of ['a', '3', '3']) fireEvent.keyDown(keys, { key: k })
    fireEvent.keyDown(keys, { key: 'ArrowLeft', altKey: true })
    expect(answers).toBe(0)
    expect(screen.queryByText('Looking back')).toBeNull()
    fireEvent.keyDown(keys, { key: '?' }) // the same key puts it away
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('offers no way back at the start of a session', async () => {
    routes.unshift([/\/current$/, () => step]) // no past steps yet
    open()
    await screen.findByRole('button', { name: 'More' })
    expect(screen.queryByText('Back')).toBeNull()
  })
})

describe('ending a session', () => {
  it('takes two clicks, says it is ending, and recaps what was learned', async () => {
    let finish!: (r: Response) => void
    routes.push([/\/current$/, () => step], [/\/end$/, () => new Promise<Response>((r) => (finish = r))])
    routes.push([/\/graph$/, () => ({ tracks: [], edges: [], topics: [{ id: 'tool-shell', name: 'Terminal and shell basics' }] })])
    open()
    const end = await screen.findByText('End session')
    fireEvent.click(end)
    expect(screen.getByText('Click again to end')).toBeTruthy()
    fireEvent.click(screen.getByText('Click again to end'))
    expect(await screen.findByText(/Ending the session/)).toBeTruthy()
    expect(screen.queryByText(/Writing your next question/)).toBeNull()
    finish(json({ summary: { questions: 4, correct: 3, topics: ['tool-shell'], minutes: 12,
      learned: [{ topic_id: 'tool-shell', level: 2 }], confirmed: [] } }))
    expect(await screen.findByText('1 level learned')).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/Terminal and shell basics · L2/)).toBeTruthy())
  })
})

describe('when something fails', () => {
  it('Try again after a failed End ends the session, rather than moving to the next question', async () => {
    let ends = 0
    const next = vi.fn(() => step)
    routes.push([/\/current$/, () => step], [/\/next$/, next])
    routes.push([/\/end$/, () => (++ends === 1 ? json({ detail: 'The database is busy.' }, 503) : { summary: { questions: 1, correct: 1, topics: [], minutes: 3 } })])
    routes.push([/\/graph$/, () => ({ tracks: [], edges: [], topics: [] })])
    open()
    fireEvent.click(await screen.findByText('End session'))
    fireEvent.click(screen.getByText('Click again to end'))
    expect(await screen.findByText('The database is busy.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(ends).toBe(2))
    expect(next).not.toHaveBeenCalled()
  })

  it('a hint asked for while the tutor is still replying is not counted against the answer', async () => {
    let sent: { hints_used?: number } = {}
    routes.push([/\/current$/, () => step], [/\/tutor\/chat$/, () => new Promise<Response>(() => {})]) // a reply that never ends
    routes.push([/\/answer$/, (_url, init) => ((sent = JSON.parse(String(init?.body))), result(1))])
    open()
    await screen.findByRole('button', { name: 'More' })
    fireEvent.keyDown(document.body, { key: 'h' })
    fireEvent.keyDown(document.body, { key: 'h' })
    fireEvent.keyDown(document.body, { key: 'h' })
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText('Correct')
    expect(sent.hints_used).toBe(1)
  })
})

describe('while an answer is marked', () => {
  it('says so, and only the button you pressed shows it', async () => {
    let finish!: (r: Response) => void
    routes.push([/\/current$/, () => step], [/\/answer$/, () => new Promise<Response>((r) => (finish = r))])
    open()
    await screen.findByRole('button', { name: 'More' })
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    expect(await screen.findByText('Marking your answer…')).toBeTruthy()
    expect(document.querySelectorAll('.animate-spin')).toHaveLength(1)
    finish(json(result(1)))
    await screen.findByText('Correct')
  })
})

describe('half-written answers', () => {
  it('a skipped question takes its draft with it', async () => {
    const next: Step = { ...itemStep(item('short', { id: 8, prompt: 'What does 2>&1 do?' })), progress: { done: 4, total: 10, minutes_left: 18 } }
    routes.push([/\/current$/, () => itemStep(item('short'))], [/\/skip$/, () => next])
    open()
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Not sure this question makes sense' } })
    expect(readDraft('s1:3:item7')).toEqual({ text: 'Not sure this question makes sense' })
    await more()
    fireEvent.click(screen.getByText('Bad question'))
    fireEvent.click(screen.getByText('Press again to remove it'))
    expect(await screen.findByText('What does 2>&1 do?')).toBeTruthy()
    expect(readDraft('s1:3:item7')).toBeUndefined()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('')
  })

  it('"Not now" moves on in one click and keeps the question for another time', async () => {
    const next: Step = { ...itemStep(item('short', { id: 8, prompt: 'What does 2>&1 do?' })), progress: { done: 4, total: 10, minutes_left: 18 } }
    let kept = false
    routes.push(
      [/\/current$/, () => itemStep(item('short'))],
      [/\/skip\?retire=false$/, () => ((kept = true), next)],
      [/\/skip$/, () => next],
    )
    open()
    await more()
    fireEvent.click(screen.getByText('Not now'))
    expect(await screen.findByText('What does 2>&1 do?')).toBeTruthy()
    expect(kept).toBe(true)
  })

  it('"Not now" keeps a half-written answer for when the question comes back', async () => {
    const next: Step = { ...itemStep(item('short', { id: 8, prompt: 'What does 2>&1 do?' })), progress: { done: 4, total: 10, minutes_left: 18 } }
    writeDraft('s1:3:item7', { text: 'half an answer' })
    routes.push([/\/current$/, () => itemStep(item('short'))], [/\/skip\?retire=false$/, () => next])
    open()
    await more()
    fireEvent.click(screen.getByText('Not now'))
    expect(await screen.findByText('What does 2>&1 do?')).toBeTruthy()
    expect(readDraft('s1:3:item7')).toBeUndefined()
    expect(readDraft(parkedKey(7))).toEqual({ text: 'half an answer' })
  })

  it('a parked answer is back in the box when its question is asked again, in any session', async () => {
    writeDraft(parkedKey(7), { text: 'half an answer' })
    routes.push([/\/current$/, () => itemStep(item('short'))])
    open('/session/2')
    await waitFor(() => expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('half an answer'))
    expect(readDraft(parkedKey(7))).toBeUndefined()
  })

  it('ending a session keeps the half-written answer of the step it ended on', async () => {
    writeDraft('s1:3:item7', { text: 'still thinking' })
    routes.push(
      [/\/current$/, () => itemStep(item('short'))],
      [/\/end$/, () => ({ summary: { questions: 3, correct: 2, topics: [], minutes: 9 } })],
      [/\/graph$/, () => ({ tracks: [], edges: [], topics: [] })],
    )
    open()
    fireEvent.click(await screen.findByText('End session'))
    fireEvent.click(await screen.findByText('Click again to end'))
    await waitFor(() => expect(readDraft('s1:3:item7')).toBeUndefined())
    expect(readDraft(parkedKey(7))).toEqual({ text: 'still thinking' })
  })

  it("a finished session's drafts go, and other sessions' stay", async () => {
    writeDraft('s1:2:item5', { text: 'left behind' })
    writeDraft('s2:0:item5', { text: 'another session' })
    routes.push([/\/current$/, () => ({ type: 'complete', summary: { questions: 4, correct: 3, topics: [], minutes: 12 } })])
    routes.push([/\/graph$/, () => ({ tracks: [], edges: [], topics: [] })])
    open()
    await waitFor(() => expect(readDraft('s1:2:item5')).toBeUndefined())
    expect(readDraft('s2:0:item5')).toEqual({ text: 'another session' })
  })
})

describe("a session that doesn't exist", () => {
  it('says so and offers the way back, not a retry that can never work', async () => {
    routes.push([/\/current$/, () => json({ detail: 'Session not found' }, 404)])
    open('/session/999')
    expect(await screen.findByText('Session not found')).toBeTruthy()
    expect(screen.getByText('Back to Today')).toBeTruthy()
    expect(screen.queryByText('Try again')).toBeNull()
  })
})

describe('an address the app does not have', () => {
  it('shows a page saying so instead of nothing', () => {
    open('/nowhere/at/all')
    expect(screen.getByText("There's no page here")).toBeTruthy()
  })
})

describe('the layout follows the step', () => {
  const wide = (on: boolean) =>
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) => ({ matches: on && query === '(min-width: 1024px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
    )

  it('reads a short answer in a narrow column, the tutor put away until asked for', async () => {
    wide(true)
    routes.push([/\/current$/, () => itemStep(item('short'))])
    open()
    await screen.findByText('About 20 min left')
    expect(document.querySelector('[data-layout]')?.getAttribute('data-layout')).toBe('reading')
    expect(screen.getByRole('button', { name: /Tutor/ })).toBeTruthy() // closed: the button to open it shows
  })

  it('puts you in the tutor when you open it, and back at your answer when you close it', async () => {
    wide(true)
    routes.push([/\/current$/, () => itemStep(item('short'))])
    open()
    const answer = await screen.findByRole('textbox')
    fireEvent.click(screen.getByRole('button', { name: 'Tutor' }))
    const ask = screen.getByPlaceholderText('Ask the tutor…')
    expect(document.activeElement).toBe(ask)
    fireEvent.keyDown(ask, { key: 'Escape' })
    expect(screen.queryByPlaceholderText('Ask the tutor…')).toBeNull()
    expect(document.activeElement).toBe(answer)
  })

  it('works on a design question in a wide workspace', async () => {
    wide(true)
    routes.push([/\/current$/, () => itemStep(item('design'))])
    open()
    await screen.findByText('About 20 min left')
    expect(document.querySelector('[data-layout]')?.getAttribute('data-layout')).toBe('workspace')
  })
})

describe('the tutor', () => {
  const screenIs = (isWide: boolean) => {
    const heard = new Set<(e: MediaQueryListEvent) => void>()
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          get matches() {
            return isWide && query === '(min-width: 1024px)'
          },
          media: query,
          addEventListener: (_: string, on: (e: MediaQueryListEvent) => void) => query === '(min-width: 1024px)' && heard.add(on),
          removeEventListener: (_: string, on: (e: MediaQueryListEvent) => void) => heard.delete(on),
        }) as unknown as MediaQueryList,
    )
    return (now: boolean) =>
      act(() => {
        isWide = now
        heard.forEach((on) => on({ matches: now } as MediaQueryListEvent))
      })
  }
  const panel = () => screen.queryByPlaceholderText('Ask the tutor…')
  /** A session of these questions: Continue goes to the next. */
  const questions = (...kinds: ItemPayload['kind'][]) => {
    let at = 0
    const step = () => itemStep(item(kinds[at], { id: 7 + at, prompt: `Question ${at + 1}` }))
    routes.push([/\/current$/, step], [/\/next$/, () => (at++, step())], [/\/answer$/, () => result(1, { item_id: 7 + at })])
  }
  const goOn = async (to: number) => {
    fireEvent.keyDown(document.body, { key: '0' })
    fireEvent.keyDown(document.body, { key: '0' })
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }))
    await screen.findByText(`Question ${to}`)
  }

  it('never opens by itself, whatever the question', async () => {
    screenIs(true)
    questions('code', 'design')
    open()
    await screen.findByText('Question 1')
    expect(panel()).toBeNull()
    await goOn(2)
    expect(panel()).toBeNull()
  })

  it('stays as you left it from one question to the next, and the next time you study', async () => {
    screenIs(true)
    questions('design', 'short', 'sql', 'design')
    open()
    await screen.findByText('Question 1')
    fireEvent.click(screen.getByRole('button', { name: 'Tutor' }))
    await goOn(2) // one you read: it stays there too, beside the question
    expect(panel()).toBeTruthy()
    expect(panel()!.closest('aside')!.className).not.toMatch(/(^| )fixed/)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your answer' }))) // and the question has the keyboard
    cleanup()
    open()
    await screen.findByText('Question 2')
    expect(panel()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close tutor' }))
    await goOn(3)
    expect(panel()).toBeNull()
  })

  it('opens for a hint, for that question only', async () => {
    screenIs(true)
    questions('mcq', 'mcq')
    open()
    await screen.findByText('Question 1')
    fireEvent.keyDown(document.body, { key: 'h' })
    expect(panel()).toBeTruthy()
    await goOn(2)
    expect(panel()).toBeNull()
  })

  it('goes from over the question in a narrow window, and is back once there is room', async () => {
    const resize = screenIs(true)
    questions('design', 'design')
    open()
    await screen.findByText('Question 1')
    fireEvent.click(screen.getByRole('button', { name: 'Tutor' }))
    resize(false)
    expect(panel()).toBeNull()
    await goOn(2)
    expect(panel()).toBeNull()
    resize(true)
    expect(panel()).toBeTruthy()
  })

  it('offers H for a hint only where that is what it does', async () => {
    screenIs(true)
    routes.push([/\/current$/, () => itemStep(item('short'))])
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Tutor' }))
    expect(screen.getByText(/for a hint/).textContent).toBe('Stuck? Ask a question or press H for a hint. The tutor guides you step by step instead of giving the answer away: working it out is what makes it stick.')
    cleanup()
    routes.unshift([/\/current$/, () => itemStep(item('short'), 'diagnostic')]) // it measures you: no hints
    open()
    await screen.findByText('What happens?')
    if (!panel()) fireEvent.click(screen.getByRole('button', { name: 'Tutor' }))
    expect(screen.getByText(/^Stuck\?/).textContent).toMatch(/^Stuck\? Ask a question\. The tutor guides you/)
  })
})

describe('an interview drill', () => {
  const drill = (ladder: Record<string, unknown> | null): Step => ({
    ...itemStep(item('short'), 'interview'),
    progress: { done: 8, total: 10, minutes_left: 20, questions: 2 },
    interview: {
      round: 'design', round_name: 'System design', company: 'Acme AI', provenance: 'general', source: {}, minutes: 45,
      round_minutes: 45, can_run_code: false, ai_allowed: false, has_examples: false, primer: null, follow_ups: [],
      max_follow_ups: 0, stage: 0, stage_name: 'Requirements', linkout: null, strictness: 1, resolve: false,
      ladder: ladder as never,
    },
  })

  it('counts its questions, not the technique lessons in between', async () => {
    routes.push([/\/current$/, () => drill(null)])
    open()
    expect(await screen.findByText(/Interview drill · question 3/)).toBeTruthy()
  })

  it('has no tutor at the top rung until the question is answered', async () => {
    const top = { kind: 'design', rung: 4, name: 'Whole question, timed, no help', timed: true, pausable: false, tutor: false,
      full: false, help: null, guide: null, checklist: [], context: [], givens: '', section: 0, section_name: 'Requirements',
      mode: null, sitting: { started_at: new Date().toISOString(), minutes: 45 } }
    routes.push([/\/current$/, () => drill(top)])
    open()
    await screen.findByText(/Rung 4 of 4/)
    expect(screen.queryByRole('button', { name: /Tutor/ })).toBeNull()
  })

  it('keeps the tutor on the lower rungs', async () => {
    routes.push([/\/current$/, () => drill(null)])
    open()
    expect(await screen.findByRole('button', { name: /Tutor/ })).toBeTruthy()
  })
})

describe('leaving while an answer is still showing its marks', () => {
  const question = itemStep(item('mcq'))
  const marked: Step = {
    ...question,
    step: { ...question.step, answered: true },
    answer: { response: { choice: 1 }, result: result(1) },
  }
  const shownMarked = () => {
    expect(screen.getByText('Correct')).toBeTruthy()
    expect(screen.getByText(/overwrites the file/)).toBeTruthy()
    expect(screen.queryByText(/How sure are you/)).toBeNull()
    expect(screen.getByRole('button', { name: /Continue/ })).toBeTruthy()
  }

  it('comes back to your answer and its marks, not a blank question', async () => {
    routes.push([/\/current$/, () => marked])
    open()
    await screen.findByText('What happens?')
    shownMarked()
    expect(screen.getByText('It overwrites').closest('button')!.hasAttribute('disabled')).toBe(true)
  })

  it('finds the brain with the heat the answer gave it, and its last week with what you learned, however short the session was', async () => {
    routes.push([/\/current$/, () => question], [/\/answer$/, () => result(1)])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['brain'], { topics: [] }) // from Today and the Map, moments ago
    client.setQueryData(['brain-history'], { events: [] })
    open('/session/1', client)
    await screen.findByText('What happens?')
    fireEvent.keyDown(document.body, { key: 'b' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText('Correct')
    for (const key of ['brain', 'brain-history']) expect(client.getQueryState([key])!.isInvalidated, key).toBe(true)
  })

  it('shows them at once, before the server has answered, and when it was left while being marked', async () => {
    let arrive: (v: unknown) => void = () => {}
    let asked = 0
    routes.push([/\/current$/, () => (asked++ ? new Promise(() => {}) : question)], [/\/answer$/, () => new Promise((ok) => (arrive = ok))])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const page = () => render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/session/1']}>
          <Routes><Route path="/session/:id" element={<SessionPage />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const first = page()
    await screen.findByText('What happens?')
    fireEvent.keyDown(document.body, { key: 'b' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await waitFor(() => expect(screen.getByText(/Marking/)).toBeTruthy())
    first.unmount()
    page() // back before the mark is in: it appears here when it arrives
    expect(screen.queryByText('Correct')).toBeNull()
    arrive(result(1))
    await screen.findByText('Correct')
    shownMarked()
  })
})
