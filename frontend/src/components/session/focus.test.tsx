// Focus mode: a few quiet seconds on a question and what's around it fades; the pointer at the top
// brings it back, and answering ends it.
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FOCUS_AFTER_MS, useFocusMode } from './useFocusMode'

afterEach(() => vi.useRealTimers())

describe('focus mode', () => {
  it('comes on after a quiet spell, wakes at the header, and ends with the question', () => {
    vi.useFakeTimers()
    const { result, rerender } = renderHook(({ on }) => useFocusMode(on), { initialProps: { on: true } })
    expect(result.current).toBe(false)
    act(() => vi.advanceTimersByTime(FOCUS_AFTER_MS))
    expect(result.current).toBe(true)
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientY: 400 }))
    })
    expect(result.current).toBe(true) // moving around the question doesn't wake it
    act(() => {
      window.dispatchEvent(new MouseEvent('pointermove', { clientY: 20 }))
    })
    expect(result.current).toBe(false)
    act(() => vi.advanceTimersByTime(FOCUS_AFTER_MS))
    expect(result.current).toBe(true)
    rerender({ on: false }) // answered
    expect(result.current).toBe(false)
  })
})
