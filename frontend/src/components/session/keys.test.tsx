// The question's keys: which presses are an answer, and which belong to something else (a key held
// down, a dialog over the page, a button you're on, an answer already being marked).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemPayload } from '../../api'
import { heldEnter } from '../../focus'
import { fakeServer, json } from '../../test/fakeServer'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { Dialog } from '../ui'
import { ItemStep } from './ItemStep'

let server: ReturnType<typeof fakeServer>
let tutor: TutorThread

beforeEach(() => {
  server = fakeServer([
    [/\/answer$/, () => result(1)],
    [/\/items\/7\/breakdown$/, () => ({ concepts: [{ name: 'File descriptors', what: 'Where output goes', phrase: '' }] })],
  ])
  tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(() => true), open: true, setOpen: vi.fn() } as unknown as TutorThread
})

function show(it: ItemPayload, extra: Partial<Parameters<typeof itemStep>[0]> & { has_notes?: boolean } = {}, over?: React.ReactNode) {
  const { has_notes = false } = extra
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ItemStep data={{ ...itemStep(it), has_notes }} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()} onDraftChange={vi.fn()} />
        {over}
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Presses a key; false when the page took it for itself (its default was prevented). */
const key = (k: string, target: Element = document.body, extra: KeyboardEventInit = {}) => fireEvent.keyDown(target, { key: k, ...extra })
const answers = () => server.sent(/\/answer$/)
const picked = () => screen.getAllByRole('radio').findIndex((r) => r.getAttribute('aria-checked') === 'true')

describe('a key that is not an answer', () => {
  it.each(['3', '0', 'n'])('%s held down only highlights: the second press is yours to make', (k) => {
    show(item('mcq'))
    key('b')
    key(k)
    for (let i = 0; i < 5; i++) key(k, document.body, { repeat: true })
    expect(screen.getByText(/press it again to confirm/)).toBeTruthy()
    expect(answers()).toHaveLength(0)
  })

  it('does nothing to a question behind a dialog', () => {
    show(item('mcq'), {}, <Dialog label="The plan" onClose={vi.fn()}>A plan</Dialog>)
    const dialog = screen.getByRole('dialog')
    for (const k of ['b', '3', '3', '0', '0', 'h']) key(k, dialog)
    expect(picked()).toBe(-1)
    expect(answers()).toHaveLength(0)
    expect(tutor.send).not.toHaveBeenCalled()
  })

  it('asks for no hint (a paid reply) while the answer is being marked', async () => {
    server.routes.unshift([/\/answer$/, () => new Promise(() => {})])
    show(item('mcq'))
    for (const k of ['b', '3', '3']) key(k)
    await screen.findByText('Marking your answer…')
    key('h')
    key('a')
    expect(tutor.send).not.toHaveBeenCalled()
    expect(picked()).toBe(1)
  })

  it('Enter held down on a button presses it once', () => {
    const press = (extra: KeyboardEventInit, target: Element = screen.getByRole('button', { name: /Fairly sure/ })) => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...extra })
      Object.defineProperty(e, 'target', { value: target })
      heldEnter(e)
      return !e.defaultPrevented // the browser goes on to press the button
    }
    show(item('mcq'))
    key('b')
    expect(press({})).toBe(true)
    expect(press({ repeat: true })).toBe(false)
    expect(press({ repeat: true }, document.body)).toBe(true)
  })
})

describe('the arrow keys on a list of options', () => {
  it('move through it, picking as they go', async () => {
    show(item('mcq'))
    const options = screen.getAllByRole('radio')
    expect(options.map((o) => o.tabIndex)).toEqual([0, -1, -1, -1]) // one Tab stop, like any group of radios
    options[0].focus()
    for (const [k, at] of [['ArrowDown', 1], ['ArrowRight', 2], ['ArrowUp', 1], ['ArrowLeft', 0], ['ArrowUp', 3], ['ArrowDown', 0]] as const) {
      key(k, document.activeElement!)
      expect([k, picked()]).toEqual([k, at])
      expect(document.activeElement).toBe(options[at])
    }
    expect(options.map((o) => o.tabIndex)).toEqual([0, -1, -1, -1])
    key('3', document.activeElement!)
    key('3', document.activeElement!)
    await waitFor(() => expect(answers()).toHaveLength(1))
    expect(answers()[0]).toMatchObject({ response: { choice: 0 }, confidence: 3 })
  })

  it('stay in the half of a two-part question they started in', () => {
    show(item('two_tier'))
    const [answer, reason] = [screen.getByRole('radiogroup', { name: 'Answer' }), screen.getByRole('radiogroup', { name: 'Reason' })]
    const last = answer.querySelectorAll<HTMLElement>('[role="radio"]')[3]
    last.focus()
    key('ArrowDown', last)
    expect(document.activeElement).toBe(answer.querySelector('[role="radio"]')) // round to the first answer
    expect(reason.querySelector('[aria-checked="true"]')).toBeNull()
  })

  it('leave ⌥ and ⌘ arrows alone', () => {
    show(item('mcq'))
    const [first] = screen.getAllByRole('radio')
    first.focus()
    key('ArrowLeft', first, { altKey: true })
    key('ArrowDown', first, { metaKey: true })
    expect(picked()).toBe(-1)
  })
})

describe('"New to me"', () => {
  const openPanel = async () => {
    server.routes.unshift([/\/answer$/, () => result(0, { feedback: { verdict: 'dont_know', unfamiliar: true } })])
    server.routes.unshift([/\/catchup$/, () => new Promise(() => {})])
    show(item('mcq'))
    key('n')
    key('n')
    const idea = await screen.findByRole('button', { name: /File descriptors/ })
    await act(async () => {}) // its key handler is attached once its effects have run
    return idea
  }

  it('Enter on a button of its own is that button, not "build"', async () => {
    const idea = await openPanel()
    key('1') // ticks the first idea
    expect(idea.getAttribute('aria-pressed')).toBe('true')
    expect(key('Enter', screen.getByRole('button', { name: 'Just show me the answer' }))).toBe(true)
    expect(server.sent(/\/catchup$/)).toHaveLength(0)
    key('Enter')
    expect(server.sent(/\/catchup$/)).toHaveLength(1)
  })

  it('an idea ticked with the mouse leaves Enter to build', async () => {
    const idea = await openPanel()
    expect(fireEvent.mouseDown(idea)).toBe(false) // it doesn't take the keyboard
  })

  it('Enter in its own box builds', async () => {
    await openPanel()
    const box = screen.getByPlaceholderText(/Something else/)
    fireEvent.change(box, { target: { value: 'what argmin means' } })
    key('Enter', box)
    expect(server.sent(/\/catchup$/)).toEqual([{ attempt_id: 99, unknown: [], extra: 'what argmin means' }])
  })
})

describe('when the tutor app does not answer', () => {
  const broken = () => json({ detail: 'The database is busy.' }, 503)

  it('My notes says so, and opens on a second try', async () => {
    let tries = 0
    server.routes.unshift([/\/notes-opened$/, () => (++tries === 1 ? broken() : [])])
    show(item('mcq'), { has_notes: true })
    fireEvent.click(screen.getByRole('button', { name: 'My notes' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The database is busy.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Hide notes' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('Show solution says so', async () => {
    server.routes.unshift([/\/reveal$/, broken])
    show(item('mcq'))
    for (let i = 0; i < 4; i++) key('h')
    fireEvent.click(screen.getByRole('button', { name: 'Show solution' }))
    fireEvent.click(screen.getByRole('button', { name: 'Click again to show it' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The database is busy.')
  })

  it('Just show me the answer says so', async () => {
    server.routes.unshift([/\/answer$/, () => result(0, { feedback: { verdict: 'dont_know', unfamiliar: true } })])
    server.routes.unshift([/\/attempts\/99\/reveal$/, broken])
    show(item('mcq'))
    key('n')
    key('n')
    fireEvent.click(await screen.findByRole('button', { name: 'Just show me the answer' }))
    expect((await screen.findByRole('alert')).textContent).toContain('The database is busy.')
  })
})
