// What a wait on Claude says: what's happening and how long that usually takes here, then more when it runs long.
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { noteWait } from '../waits'
import { Waiting, waitingText } from './Waiting'

afterEach(() => vi.useRealTimers())

const SAY = { now: 'Marking your answer' }

describe('the words', () => {
  it("say what's happening, and the usual time if there's one", () => {
    expect(waitingText(0, SAY, 8.3)).toBe('Marking your answer, usually about 8 seconds.')
    expect(waitingText(9, SAY)).toBe('Marking your answer…')
    expect(waitingText(0, SAY, 1.2)).toBe('Marking your answer…') // over before you'd have read it
  })

  it('say so once it runs long, by what it usually takes', () => {
    expect(waitingText(9, SAY, 8)).toMatch(/^Marking/)
    expect(waitingText(12, SAY, 8)).toBe('Still going: this is taking longer than usual.')
    expect(waitingText(100, SAY, 90)).toMatch(/^Marking/) // a long job isn't late at ten seconds
    expect(waitingText(140, SAY, 90)).toMatch(/longer than usual/)
    expect(waitingText(270, SAY, 90)).toBe('Still going, and much slower than usual: Claude may be busy.')
  })

  it("claim nothing about usual when it isn't known", () => {
    expect(waitingText(10, SAY)).toBe('Still going: this can take a little while.')
    expect(waitingText(60, SAY)).toBe('Still going: Claude may be busy.')
  })

  it("are the wait's own where it has better ones", () => {
    const say = { ...SAY, slow: 'Still marking.', long: 'Still marking. Your answer is kept here.' }
    expect([waitingText(12, say, 8), waitingText(60, say, 8)]).toEqual(['Still marking.', 'Still marking. Your answer is kept here.'])
  })
})

it('goes on as you wait, by how long yours have taken', () => {
  for (const took of [4000, 5000, 6000]) noteWait('mark:short', took)
  vi.useFakeTimers()
  render(<Waiting kind="mark:short" say={SAY} guess={30} />)
  expect(screen.getByRole('status').textContent).toBe('Marking your answer, usually about 5 seconds.')
  act(() => vi.advanceTimersByTime(10_000))
  expect(screen.getByRole('status').textContent).toBe('Still going: this is taking longer than usual.')
  act(() => vi.advanceTimersByTime(50_000))
  expect(screen.getByRole('status').textContent).toMatch(/Claude may be busy/)
})
