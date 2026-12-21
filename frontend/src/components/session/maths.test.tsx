// Maths topics (subjects.is_maths): judging and building an argument means a proof there.
import { describe, expect, it } from 'vitest'
import { usesMaths } from '../math/symbols'
import { whyFor } from '../WhyLink'
import { markedFor } from './ItemInputs'

describe('maths topics', () => {
  it('say what a proof is marked on, not a study', () => {
    expect(markedFor('critique', true)).toMatch(/first goes wrong/)
    expect(markedFor('argue', true)).toMatch(/correct proof/)
    expect(markedFor('critique')).toMatch(/study/)
    expect(markedFor('numeric', true)).toBe(markedFor('numeric'))
  })

  it('link to how proofs are practised', () => {
    expect(whyFor('critique', 'practice', true)).toBe('proofs')
    expect(whyFor('argue', 'practice')).toBe('judging-studies')
  })

  it('get the maths keyboard whatever the track is called', () => {
    expect(usesMaths({ id: 'ph-motion', track_id: 'ph-one', maths: true })).toBe(true)
    expect(usesMaths({ id: 'ph-motion', track_id: 'ph-one' })).toBe(false)
  })
})
