// Today's callouts: the hottest region, the one with most due for review, and what comes next.
import { describe, expect, it } from 'vitest'
import type { BrainData, BrainTopic } from '../api'
import { calloutSlots, pickCallouts } from './callouts'

const topic = (id: string, track: string, heat: number, edge: number, cooling = false): BrainTopic => ({
  id, name: id, track_id: track, edge, target: 4, state: edge ? 'learning' : 'locked', heat, recall: heat ? 0.9 : 0, cooling, added_on: null,
} as BrainTopic)

const brain = (topics: BrainTopic[]): BrainData => ({
  tracks: ['python', 'dsa', 'systems', 'codebase', 'repo-shop'].map((id, order) => ({ id, name: id.toUpperCase(), order, lit: 0, total: 0 })),
  topics,
  edges: [],
  summary: { lit: 0, total: topics.length, cooling: 0 },
})

const next = (topic_id: string, in_progress = false) => ({ topic_id, name: `Next ${topic_id}`, level: 1, target: 3, testout_level: 3, track: 'dsa', in_progress, toward_goal: false })

describe('Today’s callouts', () => {
  const b = brain([
    topic('py1', 'python', 0.8, 3), topic('py2', 'python', 0.7, 2, true),
    topic('ds1', 'dsa', 0.3, 1, true), topic('ds2', 'dsa', 0.2, 1, true), topic('ds3', 'dsa', 0, 0),
    topic('sy1', 'systems', 0, 0),
  ])

  it('points at the hottest region, the one most due elsewhere, and what comes next', () => {
    expect(pickCallouts(b, { frontier: [next('ds3')] })).toEqual([
      { kind: 'hot', track: 'python', topics: ['py1', 'py2'], label: 'PYTHON', detail: 'hottest · 2/2 lit' },
      { kind: 'cooling', track: 'dsa', topics: ['ds1', 'ds2'], label: 'DSA', detail: 'cooling · 2 topics due' },
      { kind: 'next', track: 'dsa', topics: ['ds3'], label: 'Next ds3', detail: 'next · ready to start' },
    ])
  })

  it('points at the hottest topics of the hottest region, and the most faded of those due', () => {
    const [hot, cooling] = pickCallouts(
      brain([
        topic('py-cold', 'python', 0, 0), topic('py-warm', 'python', 0.6, 2), topic('py-hot', 'python', 0.9, 4),
        topic('ds-fresh', 'dsa', 0.4, 2), { ...topic('ds-due', 'dsa', 0.3, 2, true), recall: 0.8 }, { ...topic('ds-faded', 'dsa', 0.2, 2, true), recall: 0.5 },
      ]),
      undefined,
    )
    expect(hot.topics).toEqual(['py-hot', 'py-warm'])
    expect(cooling.topics).toEqual(['ds-faded', 'ds-due'])
  })

  it('says which level comes next on a topic already begun', () => {
    expect(pickCallouts(b, { frontier: [next('ds1', true)] }).at(-1)?.detail).toBe('next · L2 of 3')
  })

  it('leaves out what there is nothing to say about', () => {
    const cold = brain([topic('sy1', 'systems', 0, 0)])
    expect(pickCallouts(cold, { frontier: [] })).toEqual([])
    expect(pickCallouts(cold, undefined)).toEqual([])
    // Not a topic on the brain (an unknown id): no callout.
    expect(pickCallouts(cold, { frontier: [next('gone')] })).toEqual([])
  })

  it('counts a shared region’s topics (a codebase) with the track whose lobe it shares', () => {
    const shared = brain([topic('cb', 'codebase', 0.2, 1), topic('r1', 'repo-shop', 0.9, 4), topic('r2', 'repo-shop', 0.9, 4)])
    const [hot] = pickCallouts(shared, undefined)
    expect(hot).toMatchObject({ label: 'CODEBASE', topics: ['r1', 'r2', 'cb'], detail: 'hottest · 3/3 lit' })
  })
})

describe('where the labels stand', () => {
  const at = (...xs: number[]) => xs.map((x, i) => ({ x, y: 100 + 60 * i }))

  it('is under what each points at, in the same order from left to right', () => {
    // The third points furthest left, the first in the middle.
    const { xs, order } = calloutSlots(at(500, 760, 200), 1000, 500)!
    expect(order).toEqual([2, 0, 1])
    expect(xs).toEqual([500 - 24, 760 - 24, 200 - 24])
  })

  it('never overlaps, and never runs past either end', () => {
    for (const width of [520, 640, 700, 1100])
      for (const points of [at(5, 8, 11), at(width, width - 4, width - 9), at(300, 310, 320), at(0, width, width / 2)]) {
        const { xs, slot } = calloutSlots(points, width, 500)!
        const sorted = xs.toSorted((a, b) => a - b)
        expect(sorted[0]).toBeGreaterThanOrEqual(0)
        expect(sorted[1] - sorted[0]).toBeGreaterThanOrEqual(slot - 1e-6)
        expect(sorted[2] - sorted[1]).toBeGreaterThanOrEqual(slot - 1e-6)
        expect(sorted[2] + slot).toBeLessThanOrEqual(width + 1e-6)
        expect(slot).toBeGreaterThanOrEqual(168)
      }
  })

  it('crosses no lines, even to topics close together at different heights', () => {
    // By where they are from left to right alone, the second line would run through the third's topic.
    const points = [{ x: 300, y: 60 }, { x: 410, y: 80 }, { x: 420, y: 420 }]
    const base = 500
    const { xs } = calloutSlots(points, 700, base)!
    const x = (i: number, y: number) => points[i].x + ((xs[i] - points[i].x) * (y - points[i].y)) / (base - points[i].y)
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
      const y = Math.max(points[i].y, points[j].y)
      expect(Math.sign(x(i, y) - x(j, y))).toBe(Math.sign(xs[i] - xs[j]))
    }
  })

  it('is in rows instead where they don’t fit side by side', () => {
    expect(calloutSlots(at(100, 200, 300), 400, 500)).toBeNull()
    expect(calloutSlots(at(100, 200), 400, 500)).not.toBeNull()
  })
})
