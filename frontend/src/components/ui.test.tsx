import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useTwoStep } from './ui'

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
