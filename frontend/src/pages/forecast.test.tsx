// The pace forecast in words.
import { describe, expect, it } from 'vitest'
import { horizon } from './Progress'

describe('the forecast in words', () => {
  it('says weeks while it is near and months beyond that', () => {
    expect(horizon(null)).toBe('not yet known')
    expect(horizon(0)).toBe('reached')
    expect(horizon(0.4)).toBe('about 1 week')
    expect(horizon(6)).toBe('about 6 weeks')
    expect(horizon(52)).toBe('about 12 months')
  })
})
