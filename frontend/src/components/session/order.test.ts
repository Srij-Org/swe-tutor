import { describe, expect, it } from 'vitest'
import { idsOf, moved, slotFor } from './order'

describe('which line is which', () => {
  const all = ['end', 'x = 1', 'end', 'y = 2']
  it('goes by the line, not by its words: two that read the same are two', () => {
    expect(idsOf(['end', 'y = 2', 'end'], all)).toEqual([0, 3, 2])
    expect(idsOf(['end', 'y = 2', 'end'], all, [2, 3, 0])).toEqual([2, 3, 0]) // the ones they were, while the words match
    expect(idsOf(['y = 2', 'end'], all, [2, 3, 0])).toEqual([3, 0]) // not what was here last: worked out again
  })
  it("numbers a line the question hasn't got any more past the end", () => {
    expect(idsOf(['gone', 'x = 1', 'gone'], all)).toEqual([4, 1, 5])
  })
})

it('moves one line to a place, the rest closing up behind it', () => {
  expect(moved(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd'])
  expect(moved(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c'])
  expect(moved(['a', 'b'], 1, 1)).toEqual(['a', 'b'])
})

describe('where a dragged line would land', () => {
  const heights = [30, 60, 30] // the others, one of them on two lines; 6 px between
  it.each([
    [-40, 0], // above the list
    [0, 0],
    [17, 0], // still nearer the first place than the second
    [19, 1], // past the middle of the first line
    [36, 1],
    [68, 1], // a taller line takes further to pass
    [70, 2],
    [120, 2],
    [121, 3],
    [900, 3], // below it
  ])('%i px down: place %i', (y, place) => {
    expect(slotFor(y, heights, 6)).toBe(place)
  })
  it('is the first place in an empty list', () => {
    expect(slotFor(50, [], 6)).toBe(0)
  })
})
