// Finding a maths symbol by name: its button opens and closes the list, and the keyboard moves through it.
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { expectAccessible } from '../../test/axe'
import { MathTextarea } from './MathTextarea'

function Answer({ track }: { track: string }) {
  const [value, setValue] = useState('')
  return <MathTextarea aria-label="Your answer" value={value} onChange={setValue} topic={{ id: 'x', track_id: track }} />
}

/** A real press of the mouse: what closes on a press elsewhere hears it before the click. */
const press = (el: Element) => {
  fireEvent.pointerDown(el)
  fireEvent.mouseDown(el)
  fireEvent.click(el)
}

describe.each([
  ['in the bar of symbols', 'mth-linear', /Search symbols/],
  ['in a box with a small button', 'databases', /Insert a maths symbol/],
])('the symbol search %s', (_, track, button) => {
  it('opens from its button, and closes from it, a click elsewhere or Esc, back in your answer', () => {
    render(<Answer track={track} />)
    const search = () => screen.queryByRole('combobox', { name: 'Search symbols' })
    const answer = screen.getByRole('textbox', { name: 'Your answer' })
    press(screen.getByRole('button', { name: button }))
    expect(search()).toBeTruthy()
    press(screen.getByRole('button', { name: button }))
    expect(search()).toBeNull()
    expect(document.activeElement).toBe(answer)
    press(screen.getByRole('button', { name: button }))
    press(document.body)
    expect(search()).toBeNull()
    press(screen.getByRole('button', { name: button }))
    fireEvent.keyDown(search()!, { key: 'Escape' })
    expect(search()).toBeNull()
    expect(document.activeElement).toBe(answer)
  })

  it('keeps the marked symbol in view, and puts it in your answer with Enter', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    render(<Answer track={track} />)
    press(screen.getByRole('button', { name: button }))
    const search = screen.getByRole('combobox', { name: 'Search symbols' })
    fireEvent.change(search, { target: { value: 'sum' } })
    await expectAccessible()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    const second = screen.getAllByRole('option')[1]
    expect(search.getAttribute('aria-activedescendant')).toBe(second.id)
    expect(scrolled.mock.contexts.at(-1)).toBe(second)
    fireEvent.keyDown(search, { key: 'ArrowUp' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect((screen.getByRole('textbox', { name: 'Your answer' }) as HTMLTextAreaElement).value).toContain('\\sum')
  })
})
