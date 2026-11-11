// Wording helpers: counts with their nouns, and names for the server's codes.
import { describe, expect, it } from 'vitest'
import { kindLabel } from './labels'
import { plural } from './text'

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

describe('kindLabel', () => {
  it('names a kind of question, and never shows a raw code', () => {
    expect(kindLabel('predict_output')).toBe('Predict the output')
    expect(kindLabel('some_new_kind')).toBe('some new kind')
  })
})
