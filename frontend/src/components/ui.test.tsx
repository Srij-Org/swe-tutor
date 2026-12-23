import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { type ReactNode, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { expectAccessible } from '../test/axe'
import { ArmedNote, CopyText, DecodeTitle, Dialog, HEAT_RAMP, LevelDots, LinkButton, NumberField, ProgressBar, scramble, Segmented, Tip, useTwoStep } from './ui'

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
  it('has no time limit to confirm (WCAG 2.2.1), and Esc disarms', () => {
    vi.useFakeTimers()
    const action = vi.fn()
    const { result } = renderHook(() => useTwoStep())
    act(() => result.current.press('c3', action))
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(result.current.armed).toBe('c3')
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    expect(result.current.armed).toBeNull()
    act(() => result.current.press('c3', action))
    expect(action).not.toHaveBeenCalled() // the first press again, not the second
    vi.useRealTimers()
  })
  it('announces when armed, and is silent otherwise', () => {
    const { rerender } = render(<ArmedNote armed={null} />)
    expect(screen.getByRole('status').textContent).toBe('')
    rerender(<ArmedNote armed="end" />)
    expect(screen.getByRole('status').textContent).toMatch(/again to confirm/)
  })
})

describe('ProgressBar', () => {
  it('is a progressbar with its percentage when named', () => {
    render(<ProgressBar value={0.426} label="Session progress" />)
    const bar = screen.getByRole('progressbar', { name: 'Session progress' })
    expect(bar.getAttribute('aria-valuenow')).toBe('43')
  })
  it('is hidden decoration when unnamed', () => {
    const { container } = render(<ProgressBar value={0.5} />)
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('Tip (a hint keyboards and screen readers can reach)', () => {
  it('describes what it wraps, opens on focus and closes with Esc', () => {
    const { container } = render(<Tip text="Since you opened this session">3 right</Tip>)
    const host = container.firstElementChild as HTMLElement
    expect(host.tabIndex).toBe(0)
    const tip = screen.getByRole('tooltip', { hidden: true })
    expect(host.getAttribute('aria-describedby')).toBe(tip.id)
    expect(tip.className).toContain('group-focus-within/tip:block')
    fireEvent.keyDown(host, { key: 'Escape' })
    expect(tip.className).not.toContain('group-focus-within/tip:block')
    fireEvent.blur(host)
    expect(tip.className).toContain('group-focus-within/tip:block')
  })

  it('opens on a tap where there is no hover, and closes on another tap or leaving it', () => {
    const real = window.matchMedia
    window.matchMedia = ((q: string) => ({ ...real(q), matches: q === '(hover: none)' })) as typeof window.matchMedia
    try {
      const { container } = render(<Tip text="Since you opened this session">3 right</Tip>)
      const host = container.firstElementChild as HTMLElement
      const tip = screen.getByRole('tooltip', { hidden: true })
      expect(tip.classList).not.toContain('block')
      fireEvent.click(host)
      expect(tip.classList).toContain('block')
      fireEvent.click(host)
      expect(tip.classList).not.toContain('block')
      fireEvent.click(host)
      fireEvent.blur(host)
      expect(tip.classList).not.toContain('block')
    } finally {
      window.matchMedia = real
    }
  })

  it('stays on screen: opens below when there is no room above, and moves in from the right edge', () => {
    // A hint at the very top of the window (the session's "12 right" line) used to open above it, off screen.
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect
    vi.stubGlobal('innerWidth', 1000)
    vi.stubGlobal('innerHeight', 800)
    const { container } = render(<Tip text="Since you opened this session">12 right</Tip>)
    const host = container.firstElementChild as HTMLElement
    const tip = screen.getByRole('tooltip', { hidden: true })
    host.getBoundingClientRect = () => rect(900, 4, 80, 18)
    tip.getBoundingClientRect = () => rect(900, -30, 220, 30)
    fireEvent.mouseEnter(host)
    expect(tip.className).toContain('top-full')
    expect(tip.className).not.toContain('bottom-full')
    expect(parseFloat(tip.style.left)).toBeLessThanOrEqual(1000 - 8 - 220 - 900) // pulled in from the right
    host.getBoundingClientRect = () => rect(100, 400, 80, 18)
    fireEvent.focus(host)
    expect(tip.className).toContain('bottom-full') // room above: above, as before
    expect(tip.style.left).toBe('0px')
    vi.unstubAllGlobals()
  })

  // The level countdown sits at the top of the session's scrolling column, under its header: opened
  // above, the hint was cut off by the column (desktop) or hidden behind a sticky header (phone).
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect
  const countdown = (outer: (tip: ReactNode) => ReactNode) => {
    vi.stubGlobal('innerWidth', 1000)
    const { container } = render(<>{outer(<Tip text="A level is learned after about this many more right answers">3 more right answers</Tip>)}</>)
    const host = container.querySelector('[aria-describedby]') as HTMLElement
    const tip = screen.getByRole('tooltip', { hidden: true })
    host.getBoundingClientRect = () => rect(400, 210, 120, 16)
    tip.getBoundingClientRect = () => rect(400, 100, 256, 110)
    return { container, host, tip }
  }

  it('opens below when the scrolling box it is in would cut it off above', () => {
    const { container, host, tip } = countdown((t) => <div data-testid="col" style={{ overflowY: 'auto' }}>{t}</div>)
    ;(container.querySelector('[data-testid="col"]') as HTMLElement).getBoundingClientRect = () => rect(0, 120, 1000, 600)
    fireEvent.mouseEnter(host)
    expect(tip.className).toContain('top-full')
    vi.unstubAllGlobals()
  })

  it('opens below when a sticky header covers the room above', () => {
    const { container, host, tip } = countdown((t) => <><header data-tip-ceiling="" />{t}</>)
    ;(container.querySelector('header') as HTMLElement).getBoundingClientRect = () => rect(0, 0, 1000, 120)
    fireEvent.mouseEnter(host)
    expect(tip.className).toContain('top-full')
    vi.unstubAllGlobals()
  })
})

describe('expectAccessible (the axe check page tests use)', () => {
  it('catches what it should: an unnamed progressbar and an unlabelled field', async () => {
    render(
      <div>
        <div role="progressbar" aria-valuenow={5} />
        <input type="text" />
      </div>,
    )
    await expect(expectAccessible()).rejects.toThrow()
  })
})

describe('HEAT_RAMP', () => {
  it('stops at orange: light never goes yellow', () => {
    expect(HEAT_RAMP).not.toMatch(/heat-[56]/)
    expect(HEAT_RAMP.trim().endsWith('var(--heat-4))')).toBe(true)
  })
})

describe('LevelDots', () => {
  it('lights the levels you have, and outlines the one you’re after', () => {
    render(<LevelDots edge={1} target={3} />)
    const marks = [...screen.getByRole('img').children].map((d) => (d.className.includes('bg-heat-4') ? 'lit' : (/border-(accent|border-strong)/.exec(d.className)?.[1] ?? '')))
    expect(marks).toEqual(['lit', 'border-strong', 'accent', 'border-strong', 'border-strong'])
    expect([...screen.getByRole('img').children].every((d) => (d.className.match(/border-\w/g) ?? []).length === 1)).toBe(true) // one colour each
  })
})

describe('Segmented (a radio group)', () => {
  it('marks nothing when none of its options is chosen', () => {
    const options = [{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]
    const { rerender } = render(<Segmented<string | null> label="Range" value="week" onChange={() => {}} options={options} />)
    const marker = screen.getByRole('radiogroup').firstElementChild!
    expect(marker.className).not.toContain('opacity-0')
    rerender(<Segmented<string | null> label="Range" value={null} onChange={() => {}} options={options} />)
    expect(marker.className).toContain('opacity-0')
  })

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

  function Typed() {
    const [open, setOpen] = useState(true)
    const [text, setText] = useState('')
    return open ? (
      <Dialog label="Submit Two Sum" dirty={!!text.trim()} onClose={() => setOpen(false)}>
        <textarea aria-label="Your solution" value={text} onChange={(e) => setText(e.target.value)} />
      </Dialog>
    ) : (
      <p>closed</p>
    )
  }

  it('asks before a stray click or Esc throws away what was typed', () => {
    render(<Typed />)
    fireEvent.change(screen.getByLabelText('Your solution'), { target: { value: 'def two_sum(): ...' } })
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText('Discard what you typed?')).toBeTruthy()
    // Esc while asking keeps it, text and all
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText('Discard what you typed?')).toBeNull()
    expect((screen.getByLabelText('Your solution') as HTMLTextAreaElement).value).toBe('def two_sum(): ...')
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.getByText('closed')).toBeTruthy()
  })

  it('closes at once while nothing is typed', () => {
    render(<Typed />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByText('closed')).toBeTruthy()
  })
})

describe('NumberField (type a number without it fighting you)', () => {
  function Minutes({ onChange }: { onChange: (n: number) => void }) {
    const [v, setV] = useState(30)
    return <NumberField label="Minutes" min={10} max={180} value={v} onChange={(n) => (setV(n), onChange(n))} />
  }

  it('lets you type 45 through 4, taking it once it is in range', () => {
    const onChange = vi.fn()
    render(<Minutes onChange={onChange} />)
    const field = screen.getByLabelText('Minutes') as HTMLInputElement
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.change(field, { target: { value: '4' } })
    expect(field.value).toBe('4')
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '45' } })
    expect(field.value).toBe('45')
    expect(onChange).toHaveBeenLastCalledWith(45)
  })

  it('on leaving, a blank goes back to the last number and one out of range is brought into it', () => {
    const onChange = vi.fn()
    render(<Minutes onChange={onChange} />)
    const field = screen.getByLabelText('Minutes') as HTMLInputElement
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.blur(field)
    expect(field.value).toBe('30')
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '500' } })
    fireEvent.blur(field)
    expect(field.value).toBe('180')
    expect(onChange).toHaveBeenLastCalledWith(180)
  })
})

describe('CopyText (says whether it copied)', () => {
  it('says Copied once the clipboard has it, and says so when it could not', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<CopyText text="make check" />)
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByText('Copied')).toBeTruthy()
    fireEvent.click(screen.getByRole('button'))
    expect(await screen.findByText("Couldn't copy")).toBeTruthy()
  })
})
