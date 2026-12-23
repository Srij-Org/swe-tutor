// The phone's still sketch of the brain: the topics where the 3D brain puts them, seen from the side
// (front to the right), over the cerebrum's edge in points, all inside the picture.
import { describe, expect, it } from 'vitest'
import type { BrainData } from '../api'
import { sketch } from './BrainSketch'

const topic = (id: string, track: string, edge: number) => ({
  id, name: id, track_id: track, edge, target: 3, state: edge ? 'learning' : 'locked', heat: edge * 0.2, recall: 0.9, cooling: false, added_on: null,
})
const DATA = {
  tracks: [{ id: 'a', name: 'A', order: 0, lit: 1, total: 2 }, { id: 'b', name: 'B', order: 1, lit: 0, total: 1 }],
  topics: [topic('a1', 'a', 3), topic('a2', 'a', 0), topic('b1', 'b', 0)],
  edges: [],
  summary: { lit: 1, total: 3, cooling: 0 },
} as unknown as BrainData

describe('the brain sketch', () => {
  const s = sketch(DATA)

  it('has every topic, lit or not, and its hemisphere', () => {
    expect(s.dots.map((d) => d.id).sort()).toEqual(['a1', 'a2', 'b1'])
    expect(s.dots.find((d) => d.id === 'a1')!.lit).toBe(true)
    expect(s.dots.find((d) => d.id === 'a2')!.lit).toBe(false)
    expect(s.dots.find((d) => d.id === 'a1')).toMatchObject({ edge: 3, target: 3 }) // its ring: three of three
    expect(new Set(s.dots.map((d) => d.far))).toEqual(new Set([true, false])) // tracks alternate halves
  })

  it('fits the picture, with the edge strongest', () => {
    for (const p of [...s.dots, ...s.dust]) {
      expect(Math.abs(p.x)).toBeLessThan(1.02)
      expect(p.y).toBeGreaterThan(-0.74)
      expect(p.y).toBeLessThan(0.53)
    }
    expect(s.dust.length).toBeGreaterThan(500)
    expect(Math.max(...s.dust.map((p) => p.o))).toBeGreaterThan(0.5)
  })

  it('draws one edge underneath: the lowest part of the brain, not the flat middle it hides', () => {
    const under = s.dust.filter((p) => Math.abs(p.x) < 0.25 && p.y > 0.1 && p.o > 0.5)
    expect(under.length).toBeGreaterThan(5)
    expect(Math.min(...under.map((p) => p.y))).toBeGreaterThan(0.38)
  })
})
