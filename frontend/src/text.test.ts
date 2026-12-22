// Wording helpers: counts with their nouns, days as you count them, and names for the server's codes.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { kindLabel } from './labels'
import { daysUntil, localDay, oneLine, plural } from './text'

describe('plural', () => {
  it('says one thing and several things', () => {
    expect(plural(1, 'thing')).toBe('1 thing')
    expect(plural(0, 'thing')).toBe('0 things')
    expect(plural(3, 'thing')).toBe('3 things')
  })

  it('takes an irregular plural', () => {
    expect(plural(2, 'entry', 'entries')).toBe('2 entries')
  })
})

describe('days', () => {
  afterEach(() => vi.unstubAllEnvs())

  it("is the day it is where you are, not in London", () => {
    const at = new Date('2026-06-10T23:30:00Z')
    vi.stubEnv('TZ', 'Asia/Tokyo')
    expect(localDay(at)).toBe('2026-06-11')
    vi.stubEnv('TZ', 'America/New_York')
    expect(localDay(at)).toBe('2026-06-10')
  })

  it('counts days by the calendar, also over a clock change', () => {
    vi.stubEnv('TZ', 'Europe/London')
    const now = new Date('2026-10-24T09:00:00+01:00') // the clocks go back that night
    expect(daysUntil('2026-10-24T22:00:00+01:00', now)).toBe(0)
    expect(daysUntil('2026-10-25T00:30:00+01:00', now)).toBe(1)
    expect(daysUntil('2026-10-26T23:30:00+00:00', now)).toBe(2)
  })
})

describe('oneLine', () => {
  it("puts a question's words on one line, without its code, headings or lists", () => {
    expect(oneLine('### Fix it\n\nWhy does `f` fail?\n\n```python\nf(1)\n```\n\n- First\n- Second')).toBe('Fix it Why does `f` fail? First Second')
    expect(oneLine('Solve\n$$\nx^2 = 4\n$$')).toBe('Solve $x^2 = 4$')
    expect(oneLine('Cut off in its code:\n```python\nprint(')).toBe('Cut off in its code:')
  })
})

describe('kindLabel', () => {
  it('names a kind of question, and never shows a raw code', () => {
    expect(kindLabel('predict_output')).toBe('Predict the output')
    expect(kindLabel('some_new_kind')).toBe('some new kind')
  })
})
