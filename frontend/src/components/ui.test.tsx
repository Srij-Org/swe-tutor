import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { DecodeTitle, Dialog, LinkButton, scramble, Segmented, useTwoStep } from './ui'

describe('DecodeTitle (page titles resolve out of code glyphs once)', () => {
  it('keeps spaces and reveals the text from the left', () => {
    expect(scramble('Knowledge map', 0.5, () => 0)).toBe('Knowle000 000')
    expect(scramble('Map', 1)).toBe('Map')
  })

  it('always holds the real text for screen readers, and settles on it', async () => {
    render(<DecodeTitle text="Knowledge map" />)
    expect(screen.getByText('Knowledge map')).toBeTruthy()
    await act(() => new Promise((r) => setTimeout(r, 700)))
    expect(screen.getByText('Knowledge map').getAttribute('class') ?? '').not.toContain('invisible')
  })

  it('is simply there under Fewer animations', () => {
    document.documentElement.setAttribute('data-calm', '')
    const { container } = render(<DecodeTitle text="Stats" />)
    expect(container.querySelector('[aria-hidden]')).toBeNull()
    document.documentElement.removeAttribute('data-calm')
  })
})

describe('useTwoStep (submit, skip and end take two presses)', () => {
  it('acts on the second press of the same key only', () => {
    const action = vi.fn()
    const { result } = renderHook(() => useTwoStep())
    act(() => result.current.press('c3', action))
    expect(action).not.toHaveBeenCalled()
    expect(result.current.armed).toBe('c3')
    act(() => result.current.press('c3', action))
    expect(action).toHaveBeenCalledTimes(1)
    expect(result.current.armed).toBeNull()
  })
  it('a different key arms that one instead', () => {
    const a = vi.fn()
    const b = vi.fn()
    const { result } = renderHook(() => useTwoStep())
    act(() => result.current.press('c3', a))
    act(() => result.current.press('dk', b))
    expect(a).not.toHaveBeenCalled()
    expect(b).not.toHaveBeenCalled()
    expect(result.current.armed).toBe('dk')
  })
  it('disarms after a few seconds', () => {
    vi.useFakeTimers()
    const action = vi.fn()
    const { result } = renderHook(() => useTwoStep(5000))
    act(() => result.current.press('c3', action))
    act(() => {
      vi.advanceTimersByTime(5001)
    })
    expect(result.current.armed).toBeNull()
    act(() => result.current.press('c3', action))
    expect(action).not.toHaveBeenCalled() // the first press again, not the second
    vi.useRealTimers()
  })
})

describe('Segmented (a radio group)', () => {
  function Three() {
    const [v, setV] = useState('week')
    return <Segmented label="Range" value={v} onChange={setV} options={[{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'all', label: 'All' }]} />
  }

  it('is one Tab stop, on the chosen option', () => {
    render(<Three />)
    const stops = screen.getAllByRole('radio').map((r) => r.tabIndex)
    expect(stops).toEqual([0, -1, -1])
  })

  it('chooses with the arrow keys, wrapping round, and moves focus with the choice', () => {
    render(<Three />)
    const group = screen.getByRole('radiogroup', { name: 'Range' })
    fireEvent.keyDown(group, { key: 'ArrowRight' })
    expect(screen.getByRole('radio', { name: 'Month' }).getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Month' }))
    fireEvent.keyDown(group, { key: 'ArrowLeft' })
    fireEvent.keyDown(group, { key: 'ArrowLeft' })
    expect(screen.getByRole('radio', { name: 'All' }).getAttribute('aria-checked')).toBe('true')
  })
})

describe('LinkButton (a link that is the action)', () => {
  it('is one element: a link that looks like a button, never a button inside a link', () => {
    render(
      <MemoryRouter>
        <LinkButton to="/map">The map</LinkButton>
        <LinkButton href="obsidian://open?file=x">Obsidian</LinkButton>
      </MemoryRouter>,
    )
    expect(screen.getByRole('link', { name: 'The map' }).getAttribute('href')).toBe('/map')
    expect(screen.getByRole('link', { name: 'Obsidian' }).getAttribute('href')).toBe('obsidian://open?file=x')
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('Dialog (a layer over the page for one job)', () => {
  function Opener() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Submit a solution
        </button>
        {open && (
          <Dialog label="Submit Two Sum" onClose={() => setOpen(false)}>
            <textarea aria-label="Your solution" />
            <button type="button">Get review</button>
          </Dialog>
        )}
      </>
    )
  }

  it('takes the keyboard, closes on Esc and gives focus back', async () => {
    render(<Opener />)
    const opener = screen.getByRole('button', { name: 'Submit a solution' })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'Submit Two Sum' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => {}) // focus goes back a moment later, once the layer is gone
    expect(document.activeElement).toBe(opener)
  })

  it('closes on a click outside it, not inside', () => {
    render(<Opener />)
    fireEvent.click(screen.getByRole('button', { name: 'Submit a solution' }))
    fireEvent.mouseDown(screen.getByLabelText('Your solution'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
