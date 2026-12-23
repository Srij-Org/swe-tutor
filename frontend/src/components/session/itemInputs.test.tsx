import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ItemPayload } from '../../api'
import { expectAccessible } from '../../test/axe'
import { item, TOPIC } from '../../test/fixtures'
import { hasAnswer, initialDraft, ItemInput, markedFor, toResponse } from './ItemInputs'

const KINDS: ItemPayload['kind'][] = ['mcq', 'short', 'predict_output', 'parsons', 'code', 'modify', 'fix', 'shell',
  'numeric', 'scenario', 'review_diff', 'design', 'two_tier', 'prompt', 'delegate', 'locate', 'trace', 'impact', 'planted_bug', 'change']
const CODE = ['code', 'modify', 'fix'] // Monaco: not rendered in a simulated DOM

describe('every kind of question', () => {
  it.each(KINDS)('%s says what earns the marks', (kind) => {
    expect(markedFor(kind)).toBeTruthy()
  })
  it.each(KINDS)('%s: an untouched answer is not an answer', (kind) => {
    const it_ = item(kind)
    expect(hasAnswer(it_, initialDraft(it_))).toBe(false)
  })
  it.each(KINDS.filter((k) => !CODE.includes(k)))('%s renders', (kind) => {
    const { container } = render(
      <ItemInput item={item(kind)} draft={initialDraft(item(kind))} setDraft={vi.fn()} disabled={false} topic={TOPIC} />,
    )
    expect(container.firstChild).not.toBeNull()
  })
})

describe('answers sent', () => {
  it('sends the right field for each kind', () => {
    expect(toResponse(item('mcq'), { choice: 2 })).toEqual({ choice: 2 })
    expect(toResponse(item('two_tier'), { choice: 1, reason: 0 })).toEqual({ choice: 1, reason: 0 })
    expect(toResponse(item('predict_output'), { output: 'a\nb' })).toEqual({ output: 'a\nb' })
    expect(toResponse(item('numeric'), { text: '120' })).toEqual({ text: '120' })
    expect(toResponse(item('parsons'), { lines: ['x'] })).toEqual({ lines: ['x'] })
    expect(toResponse(item('code'), { code: 'def f(): ...' })).toEqual({ code: 'def f(): ...' })
  })
  it('a codebase question sends a place, or the steps in order', () => {
    expect(toResponse(item('locate'), { text: 'app/db.py:save' })).toEqual({ text: 'app/db.py:save' })
    expect(toResponse(item('trace'), { lines: ['b', 'a'] })).toEqual({ lines: ['b', 'a'] })
    expect(hasAnswer(item('trace'), { lines: ['only one'] })).toBe(false)
  })
  it('a planted bug sends the line picked and what it breaks', () => {
    expect(hasAnswer(item('planted_bug'), { line: 2 })).toBe(false)
    expect(toResponse(item('planted_bug'), { line: 2, text: 'adds 2' })).toEqual({ line: 2, text: 'adds 2' })
  })
  it('a planted bug is picked by clicking its line, numbered as in the file', () => {
    const setDraft = vi.fn()
    render(<ItemInput item={item('planted_bug')} draft={{}} setDraft={setDraft} disabled={false} topic={TOPIC} />)
    screen.getByRole('radio', { name: 'Line 11' }).click()
    expect(setDraft).toHaveBeenCalledWith({ line: 2 })
  })
  it('the arrow keys move a planted bug\'s pick from line to line', () => {
    const setDraft = vi.fn()
    render(<ItemInput item={item('planted_bug')} draft={{ line: 1 }} setDraft={setDraft} disabled={false} topic={TOPIC} />)
    const [first, second] = screen.getAllByRole('radio')
    expect([first.tabIndex, second.tabIndex]).toEqual([0, -1])
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(setDraft).toHaveBeenCalledWith({ line: 2 })
    expect(document.activeElement).toBe(second)
  })
  it('a two-tier answer needs both the answer and the reason', () => {
    expect(hasAnswer(item('two_tier'), { choice: 1 })).toBe(false)
    expect(hasAnswer(item('two_tier'), { choice: 1, reason: 2 })).toBe(true)
  })
  it('code unchanged from the starter is not an answer', () => {
    expect(hasAnswer(item('fix'), { code: 'def f(x): ...' })).toBe(false)
    expect(hasAnswer(item('fix'), { code: 'def f(x): return x' })).toBe(true)
  })
})

describe('the steps of a codebase question', () => {
  const steps = ['`place_order` checks the stock (`app/orders.py`)', '`save` writes the row (`app/db.py`)']
  it('read as steps, with their code set as code', () => {
    render(<ItemInput item={item('trace', { lines: steps })} draft={{ lines: [steps[1]] }} setDraft={vi.fn()} disabled={false} topic={TOPIC} />)
    expect(screen.getByText('place_order').tagName).toBe('CODE')
    expect(screen.getByText('save').tagName).toBe('CODE')
    expect(screen.queryByText(/`/)).toBeNull()
    expect(screen.getByText('Steps (click or drag to add)')).toBeTruthy()
    expect(screen.getByText('The order they happen in')).toBeTruthy()
    expect(screen.queryByText(/program|Lines/)).toBeNull()
  })
  it('say when every one is placed', () => {
    render(<ItemInput item={item('trace', { lines: steps })} draft={{ lines: steps }} setDraft={vi.fn()} disabled={false} topic={TOPIC} />)
    expect(screen.getByText('Every step is placed.')).toBeTruthy()
  })
  it('leave a program as code, line for line', () => {
    render(<ItemInput item={item('parsons', { lines: ['x = `a`', '    y = 1'] })} draft={{ lines: [] }} setDraft={vi.fn()} disabled={false} topic={TOPIC} />)
    expect(screen.getByText('Your program (in order)')).toBeTruthy()
    expect(screen.getByText('x = `a`')).toBeTruthy()
  })
})

describe('answer boxes', () => {
  it.each([
    ['predict_output', 'The output'],
    ['numeric', 'Your answer'],
    ['short', 'Your answer'],
    ['scenario', 'Your answer'],
    ['design', 'Your answer'],
    ['review_diff', 'Your answer'],
    ['delegate', /Your spec for the agent/],
    ['planted_bug', /Pick the changed line, then say what it breaks/],
    ['shell', /Your commands/],
    ['sql', /Your query/],
    ['prompt', /Your prompt/],
    ['locate', 'Where in the code'],
  ] as const)('%s: the box says what goes in it, to a screen reader too', async (kind, name) => {
    const { container } = render(<ItemInput item={item(kind)} draft={{}} setDraft={vi.fn()} disabled={false} topic={TOPIC} />)
    expect(screen.getByRole('textbox', { name })).toBeTruthy()
    await expectAccessible(container)
  })
  it('keep exactly what you type: no autocorrect or predictions', () => {
    render(<ItemInput item={item('predict_output')} draft={{}} setDraft={vi.fn()} disabled={false} topic={TOPIC} />)
    const box = screen.getByRole('textbox')
    expect(box.getAttribute('autocorrect')).toBe('off')
    expect(box.getAttribute('writingsuggestions')).toBe('false')
  })
  it('show a two-tier question\'s reasons with letters, dimmed until an answer is picked', () => {
    render(<ItemInput item={item('two_tier')} draft={{}} setDraft={vi.fn()} disabled={false} topic={TOPIC} />)
    expect(screen.getByText('Pick an answer first, then the reason')).toBeTruthy()
    const reasonKeys = screen.getByText('Because > truncates').closest('button')!.querySelector('kbd')!
    expect(reasonKeys.textContent).toBe('A')
    expect(reasonKeys.className).toContain('opacity-40')
  })
})

describe('choices', () => {
  it('are radios in a group, the picked one checked', () => {
    render(<ItemInput item={item('mcq')} draft={{ choice: 1 }} setDraft={vi.fn()} disabled={false} topic={TOPIC} />)
    const radios = screen.getAllByRole('radio')
    expect(screen.getByRole('radiogroup', { name: 'Choices' })).toBeTruthy()
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(radios.map((_, i) => String(i === 1)))
  })
})
