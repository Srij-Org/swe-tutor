// How an answer is sent, the same for a question you're learning and one in an interview: four buttons alike for how
// sure you are, with what else you can do on a quiet line under them.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InterviewInfo, ItemPayload } from '../../api'
import { expectAccessible } from '../../test/axe'
import { fakeServer } from '../../test/fakeServer'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { LEAVE_ANSWER } from '../ui'
import { InterviewStep } from './InterviewStep'
import { ItemStep } from './ItemStep'

let server: ReturnType<typeof fakeServer>
let tutor: TutorThread
let mark: () => unknown

beforeEach(() => {
  mark = () => result(1)
  server = fakeServer([[/\/answer$/, () => mark()]])
  tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(() => true), open: false, setOpen: vi.fn() } as unknown as TutorThread
})

const interview: InterviewInfo = {
  round: 'knowledge', round_name: 'Role knowledge', company: 'Acme AI', provenance: 'style', source: {}, minutes: 5,
  round_minutes: 5, can_run_code: true, ai_allowed: false, has_examples: false, primer: null, follow_ups: [],
  max_follow_ups: 1, stage: null, stage_name: null, linkout: null, strictness: 1, resolve: false, ladder: null,
}

function show(it: ItemPayload, info?: InterviewInfo) {
  const step = { ...itemStep(it, info ? 'interview' : 'practice'), interview: info }
  const props = { data: step, sessionId: 1, tutor, onAnswered: vi.fn(), onContinue: vi.fn(), onDraftChange: vi.fn() }
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{info ? <InterviewStep {...props} /> : <ItemStep {...props} />}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const key = (k: string, target: Element = document.body, extra: KeyboardEventInit = {}) => fireEvent.keyDown(target, { key: k, ...extra })
const sure = () => within(screen.getByRole('group', { name: 'How sure are you?' })).getAllByRole('button')
const says = (b: HTMLElement) => b.textContent!.replace(/\s+/g, ' ').trim()
const after = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe.each([['a question', undefined], ['an interview question', interview]] as const)('sending an answer to %s', (_, info) => {
  it('offers four ways to say how sure you are, all alike', async () => {
    const { container } = show(item('mcq'), info)
    expect(sure().map(says)).toEqual(['1 Guessing', '2 Unsure', '3 Fairly sure', '4 Certain'])
    expect(new Set(sure().map((b) => b.className)).size).toBe(1) // nothing nudges you towards claiming more
    await expectAccessible(container)
  })

  it('keeps the rest on a line below, each with its key', () => {
    show(item('mcq'), info)
    const others = [/I don't know/, ...(info ? [] : [/New to me/]), /Hint/].map((name) => screen.getByRole('button', { name }))
    expect(others.map(says)).toEqual(['0 I don\'t know', ...(info ? [] : ['N New to me']), 'H Hint'])
    for (const [i, b] of others.entries()) expect(after(i ? others[i - 1] : sure()[3], b)).toBe(true)
  })

  it('says what the first press armed, and shows only the one that sent it as busy', async () => {
    mark = () => new Promise(() => {})
    show(item('mcq'), info)
    key('b')
    key('4')
    expect(screen.getByText(/Submit as “Certain”: press it again to confirm/)).toBeTruthy()
    expect(sure().map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true'])
    key('4')
    await screen.findByText(info ? 'The interviewer is thinking…' : 'Marking your answer…')
    const busy = screen.getAllByRole('button').filter((b) => b.querySelector('.animate-spin'))
    expect(busy).toEqual([sure()[3]])
    for (const b of [...sure(), screen.getByRole('button', { name: /I don't know/ })]) expect((b as HTMLButtonElement).disabled).toBe(true)
    expect(server.sent(/\/answer$/)).toHaveLength(1)
  })

  it('lights the row once ⌘↵ has taken you out of the answer box, until you go back to it', () => {
    show(item('short'), info)
    const box = screen.getByRole('textbox', { name: 'Your answer' })
    fireEvent.change(box, { target: { value: 'It overwrites the file.' } })
    expect(screen.getByText(/takes you here/)).toBeTruthy()
    act(() => box.focus())
    key('Enter', box, { metaKey: true })
    expect(screen.getByText(/Press 1–4, then the same key again/)).toBeTruthy()
    act(() => box.focus())
    expect(screen.queryByText(/Press 1–4/)).toBeNull()
    act(() => box.blur())
    act(() => void window.dispatchEvent(new Event(LEAVE_ANSWER))) // the code editor, which keeps its keys to itself
    expect(screen.getByText(/Press 1–4, then the same key again/)).toBeTruthy()
  })

  it('comes into view when a key arms it, or ⌘↵ takes you to it: it can be below the window', () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    show(item('short'), info)
    const box = screen.getByRole('textbox', { name: 'Your answer' })
    fireEvent.change(box, { target: { value: 'It overwrites the file.' } })
    expect(scrolled).not.toHaveBeenCalled()
    act(() => box.focus())
    key('Enter', box, { metaKey: true })
    const bar = () => scrolled.mock.contexts.filter((el) => (el as Element).contains(sure()[0])).length
    expect(bar()).toBe(1)
    key('2')
    expect(bar()).toBe(2)
  })

  it('counts the hints you take, and says what they cost', () => {
    show(item('mcq'), info)
    expect(screen.queryByText(/counts for a little less with a hint/)).toBeNull()
    for (let i = 0; i < 6; i++) key('h')
    expect(tutor.send).toHaveBeenCalledTimes(4)
    const hint = screen.getByRole('button', { name: /Hint \(4\/4\)/ }) as HTMLButtonElement
    expect(hint.disabled).toBe(true)
    expect(screen.getByText(/counts for a little less with a hint/)).toBeTruthy()
  })
})

describe('a follow-up in an interview', () => {
  it('keeps its hint beside the answer, where the row is gone', async () => {
    show(item('short'), { ...interview, follow_ups: [{ n: 0, text: 'When would it be ignored?' }] })
    expect(screen.queryByRole('group', { name: 'How sure are you?' })).toBeNull()
    const hint = screen.getByRole('button', { name: /Hint/ })
    expect(hint.closest('div')!.textContent).toContain('Answer the follow-up')
    fireEvent.click(hint)
    await waitFor(() => expect(tutor.send).toHaveBeenCalledWith('Give me a hint.', expect.anything()))
  })
})
