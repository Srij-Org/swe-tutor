// Island messages: one at a time, in order, each gone after a few seconds.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { island, IslandHost, LEAVE_MS, place, PROBLEM_MS, SHOW_MS } from './Island'

afterEach(() => vi.useRealTimers())

describe('island messages', () => {
  it('shows each in turn, then leaves', () => {
    vi.useFakeTimers()
    render(<IslandHost />)
    act(() => {
      island('Note saved', 'saved')
      island('Loops: level 2 learned', 'learned')
    })
    expect(screen.getByText('Note saved')).toBeTruthy()
    expect(screen.queryByText(/level 2 learned/)).toBeNull()
    act(() => vi.advanceTimersByTime(SHOW_MS))
    expect(screen.getByText('Note saved').closest('.island')!.className).toMatch(/island-leaving/)
    act(() => vi.advanceTimersByTime(LEAVE_MS))
    expect(screen.queryByText('Note saved')).toBeNull()
    expect(screen.getByText('Loops: level 2 learned')).toBeTruthy()
    act(() => vi.advanceTimersByTime(SHOW_MS + LEAVE_MS))
    expect(screen.getByRole('status').textContent).toBe('')
  })
})

describe('one about something you can go to', () => {
  it('takes you there, and the next comes up', () => {
    vi.useFakeTimers()
    const go = vi.fn()
    render(<IslandHost />)
    act(() => {
      island('Your project ideas are ready', 'info', go)
      island('Note saved', 'saved')
    })
    act(() => vi.advanceTimersByTime(SHOW_MS + LEAVE_MS))
    fireEvent.click(screen.getByRole('button', { name: 'Your project ideas are ready' })) // still there: it takes longer to reach than to read
    expect(go).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Your project ideas are ready')).toBeNull()
    expect(screen.getByText('Note saved')).toBeTruthy()
    act(() => vi.advanceTimersByTime(SHOW_MS + LEAVE_MS))
    expect(screen.queryByText('Note saved')).toBeNull()
  })

  it('stays while the pointer is on it, even as it was leaving', () => {
    vi.useFakeTimers()
    render(<IslandHost />)
    act(() => island('Your project ideas are ready', 'info', () => {}))
    act(() => vi.advanceTimersByTime(PROBLEM_MS + 10))
    const it_ = screen.getByRole('button')
    expect(it_.className).toMatch(/island-leaving/)
    fireEvent.pointerEnter(it_)
    act(() => vi.advanceTimersByTime(60_000))
    expect(screen.getByRole('button').className).not.toMatch(/island-leaving/)
    fireEvent.pointerLeave(screen.getByRole('button'))
    act(() => vi.advanceTimersByTime(PROBLEM_MS + LEAVE_MS))
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('where a message goes along the header', () => {
  it('in the middle of the window, when that is clear', () => {
    expect(place(300, 1440, 500, 1200)).toEqual({ x: 720, under: false })
  })
  it('clear of a long trail, or of the buttons', () => {
    expect(place(300, 1440, 700, 1200)).toEqual({ x: 862, under: false })
    expect(place(300, 1440, 100, 800)).toEqual({ x: 638, under: false })
  })
  it('under it, when there is no room between them', () => {
    expect(place(480, 1024, 500, 900)).toEqual({ x: 512, under: true })
  })
})

describe('a problem', () => {
  it('is announced at once and stays long enough to read', () => {
    vi.useFakeTimers()
    render(<IslandHost />)
    act(() => island("Couldn't sync your notes.", 'bad'))
    expect(screen.getByRole('alert').textContent).toContain("Couldn't sync your notes.")
    act(() => vi.advanceTimersByTime(SHOW_MS + LEAVE_MS))
    expect(screen.getByText("Couldn't sync your notes.")).toBeTruthy() // an ordinary message would be gone
    act(() => vi.advanceTimersByTime(PROBLEM_MS))
    expect(screen.queryByText("Couldn't sync your notes.")).toBeNull()
  })

  it('shows once when several actions fail the same way', () => {
    vi.useFakeTimers()
    render(<IslandHost />)
    act(() => {
      island("Can't reach Personal Tutor.", 'bad')
      island("Can't reach Personal Tutor.", 'bad')
    })
    act(() => vi.advanceTimersByTime(PROBLEM_MS + LEAVE_MS))
    expect(screen.queryByText("Can't reach Personal Tutor.")).toBeNull()
  })
})
