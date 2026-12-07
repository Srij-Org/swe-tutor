// Island messages: one at a time, in order, each gone after a few seconds.
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { island, IslandHost, LEAVE_MS, PROBLEM_MS, SHOW_MS } from './Island'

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
