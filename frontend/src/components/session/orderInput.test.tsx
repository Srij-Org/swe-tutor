// Putting lines in order with the mouse and by keys (dragging needs a real browser: e2e/session.spec.ts). What you're
// moving keeps the keyboard, and two lines that read the same are still two.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ItemPayload } from '../../api'
import { expectAccessible } from '../../test/axe'
import { item, TOPIC } from '../../test/fixtures'
import { ItemInput, type Draft } from './ItemInputs'

const LINES = ['a = 1', 'b = 2', 'c = 3', 'd = 4']

function show(chosen: string[] = [], { lines = LINES, kind = 'parsons' as ItemPayload['kind'], disabled = false } = {}) {
  const sent = vi.fn()
  function Page() {
    const [draft, setDraft] = useState<Draft>({ lines: chosen })
    return <ItemInput item={item(kind, { lines })} draft={draft} setDraft={(d) => (sent(d.lines), setDraft(d))} disabled={disabled} topic={TOPIC} />
  }
  return { ...render(<Page />), sent }
}

const list = (name: RegExp) => screen.getByRole('list', { name })
/** The lines in one of the two lists, which isn't there when it has none. */
function words(name: RegExp) {
  const it = screen.queryByRole('list', { name })
  return it ? within(it).getAllByRole('button').map((b) => b.textContent) : []
}
const order = () => words(/in order|happen in/)
const waiting = () => words(/to place/)
const line = (text: string) => screen.getByRole('button', { name: text })
const goTo = (text: string) => act(() => line(text).focus())
const key = (k: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...extra })
const on = () => document.activeElement?.textContent

describe('putting lines in order', () => {
  it('moves the line you pressed for, however often you press', () => {
    show(LINES)
    goTo('a = 1')
    for (let i = 0; i < 2; i++) fireEvent.click(screen.getAllByRole('button', { name: 'Move down' })[0])
    expect(screen.getAllByRole('button', { name: /=/ }).map((b) => b.textContent)).toEqual(['b = 2', 'c = 3', 'a = 1', 'd = 4'])
  })

  it('adds a line at the end when you click it, ready to be moved', () => {
    const { sent } = show()
    fireEvent.click(line('c = 3'))
    fireEvent.click(line('a = 1'))
    expect([order(), waiting()]).toEqual([['c = 3', 'a = 1'], ['b = 2', 'd = 4']])
    fireEvent.click(screen.getByRole('button', { name: 'Move up' })) // the one just added
    expect(order()).toEqual(['a = 1', 'c = 3'])
    fireEvent.click(screen.getByRole('button', { name: 'Take out' }))
    expect([order(), waiting()]).toEqual([['c = 3'], ['a = 1', 'b = 2', 'd = 4']]) // back where it was
    expect(sent).toHaveBeenLastCalledWith(['c = 3'])
  })

  it('works by keys: Enter adds the next, and the one after is ready', () => {
    show()
    goTo('b = 2')
    fireEvent.click(document.activeElement!) // Enter on a button
    expect([on(), order()]).toEqual(['c = 3', ['b = 2']])
    fireEvent.click(document.activeElement!)
    fireEvent.click(document.activeElement!)
    expect([on(), order()]).toEqual(['a = 1', ['b = 2', 'c = 3', 'd = 4']]) // none after it: the one before
    fireEvent.click(document.activeElement!)
    expect([on(), waiting()]).toEqual(['a = 1', []]) // the last one: on to the order, at the line just placed
    expect(screen.getByText('Every line is placed.')).toBeTruthy()
  })

  it('goes from line to line with the arrows, and moves one with ⌥ held, keeping the keyboard on it', () => {
    show(LINES)
    goTo('a = 1')
    key('ArrowDown')
    expect(on()).toBe('b = 2')
    key('ArrowDown', { altKey: true })
    key('ArrowDown', { altKey: true })
    expect([on(), order()]).toEqual(['b = 2', ['a = 1', 'c = 3', 'd = 4', 'b = 2']])
    expect(screen.getByRole('status').textContent).toBe('Now line 4 of 4.')
    key('ArrowDown', { altKey: true }) // at the end: it stays, and the page doesn't scroll instead
    expect([on(), order()[3]]).toEqual(['b = 2', 'b = 2'])
    key('ArrowUp', { altKey: true })
    expect(order()).toEqual(['a = 1', 'c = 3', 'b = 2', 'd = 4'])
    key('ArrowUp')
    key('ArrowUp')
    key('ArrowUp') // no further
    expect(on()).toBe('a = 1')
  })

  it('takes a line out with ⌫, on to the next one, and → and ← cross between the lists', () => {
    show(LINES.slice(0, 3))
    goTo('b = 2')
    key('Backspace')
    expect([on(), order(), waiting()]).toEqual(['c = 3', ['a = 1', 'c = 3'], ['b = 2', 'd = 4']])
    key('ArrowLeft')
    expect(on()).toBe('b = 2')
    key('ArrowDown')
    expect(on()).toBe('d = 4')
    key('ArrowRight')
    expect(on()).toBe('c = 3')
    key('Delete')
    key('Delete')
    expect([on(), order()]).toEqual(['a = 1', []])
  })

  it('leaves the page its own keys', () => {
    show(LINES)
    goTo('b = 2')
    const taken = (k: string, extra: KeyboardEventInit = {}) => !key(k, extra)
    expect(['ArrowDown', 'ArrowUp'].map((k) => taken(k, { altKey: true }))).toEqual([true, true]) // these would scroll it
    expect([taken('ArrowLeft', { altKey: true }), taken('3'), taken('h'), taken('ArrowDown', { metaKey: true })]).toEqual([false, false, false, false])
  })

  it('is one Tab stop a list', () => {
    show(LINES.slice(0, 2))
    const stops = (name: RegExp) => within(list(name)).getAllByRole('button').filter((b) => b.tabIndex === 0).map((b) => b.textContent)
    expect([stops(/to place/), stops(/in order/)]).toEqual([['c = 3'], ['a = 1']])
    goTo('b = 2')
    expect(stops(/in order/)).toEqual(['b = 2'])
    for (const name of ['Move up', 'Move down', 'Take out']) expect(screen.getByRole('button', { name }).tabIndex).toBe(-1) // their keys are on the line
  })

  it('tells apart two lines that read the same', () => {
    show([], { lines: ['end', 'x = 1', 'end'] })
    fireEvent.click(within(list(/to place/)).getAllByRole('button')[2])
    expect(waiting()).toEqual(['end', 'x = 1'])
    fireEvent.click(line('x = 1'))
    fireEvent.click(within(list(/to place/)).getByRole('button'))
    key('ArrowUp', { altKey: true }) // on the last one placed
    key('ArrowUp', { altKey: true })
    const [first] = within(list(/in order/)).getAllByRole('button')
    expect(document.activeElement).toBe(first)
    expect(order()).toEqual(['end', 'end', 'x = 1'])
  })

  it('starts again with Reset', () => {
    const { sent } = show(['b = 2', 'a = 1'])
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
    expect(sent).toHaveBeenLastCalledWith([])
    expect(waiting()).toEqual(LINES)
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
  })

  it('once answered is only to read', async () => {
    const { container } = show(LINES, { disabled: true })
    expect(order()).toEqual(LINES)
    for (const name of ['Move up', 'Move down', 'Take out', 'Reset']) expect(screen.queryByRole('button', { name })).toBeNull()
    for (const text of LINES) expect((line(text) as HTMLButtonElement).disabled).toBe(true)
    await expectAccessible(container)
  })

  it('says how, for a program and for steps', async () => {
    const { container, unmount } = show(['a = 1'])
    expect(screen.getByText('Lines (click or drag to add)')).toBeTruthy()
    expect(line('a = 1').getAttribute('aria-describedby')).toBe(screen.getByText(/On a line/).id)
    await expectAccessible(container)
    unmount()
    show([], { kind: 'trace', lines: ['Check `x`', 'Save it'] })
    expect(screen.getByText('Steps (click or drag to add)')).toBeTruthy()
    expect(screen.getByText('Drag steps here, or click them.')).toBeTruthy()
  })
})
