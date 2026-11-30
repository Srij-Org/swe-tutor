// The pace forecast in words.
import { describe, expect, it } from 'vitest'
import { horizon, horizonRange, hourLabel, parseHours, weeksAt } from './Progress'

describe('the forecast in words', () => {
  it('says weeks while it is near and months beyond that', () => {
    expect(horizon(null)).toBe('not yet known')
    expect(horizon(0)).toBe('reached')
    expect(horizon(0.4)).toBe('about 1 week')
    expect(horizon(6)).toBe('about 6 weeks')
    expect(horizon(52)).toBe('about 12 months')
    expect(horizon(300)).toBe('about 6 years') // a slow rate stays readable
  })

  it('reads the hours a week you type, alone or as a range', () => {
    expect(parseHours('3')).toEqual([3, 3])
    expect(parseHours(' 2-3 ')).toEqual([2, 3])
    expect(parseHours('2–3')).toEqual([2, 3])
    expect(parseHours('1.5 to 4')).toEqual([1.5, 4])
    expect(parseHours('5-2')).toEqual([2, 5])
    expect(parseHours('')).toBeNull()
    expect(parseHours('0')).toBeNull()
    expect(parseHours('lots')).toBeNull()
  })

  it('turns levels, minutes a level and minutes a week into weeks', () => {
    expect(weeksAt(10, 60, 300)).toBe(2)
    expect(weeksAt(0, 60, 300)).toBe(0)
    expect(weeksAt(10, null, 300)).toBeNull()
    expect(weeksAt(10, 60, 0)).toBeNull()
  })

  it('says a range of times once when both ends read the same', () => {
    expect(horizonRange(5, 8)).toBe('about 5–8 weeks')
    expect(horizonRange(1.1, 1.3)).toBe('about 1 week')
    expect(horizonRange(20, 40)).toBe('about 5–9 months')
    expect(horizonRange(6, 20)).toBe('about 6 weeks to 5 months')
    expect(horizonRange(null, 3)).toBe('not yet known')
  })

  it('names an hour of the day', () => {
    expect([0, 9, 12, 20].map(hourLabel)).toEqual(['12 am', '9 am', '12 pm', '8 pm'])
  })
})
