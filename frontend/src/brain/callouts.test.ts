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
      { kind: 'hot', topics: ['py1', 'py2'], label: 'PYTHON', detail: 'hottest · 2/2 lit' },
      { kind: 'cooling', topics: ['ds1', 'ds2'], label: 'DSA', detail: 'cooling · 2 topics due' },
      { kind: 'next', topics: ['ds3'], label: 'Next ds3', detail: 'next · ready to start' },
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

describe('where the callouts stand', () => {
  it('are numbered 01, 02, 03 from left to right, whatever kind each is', () => {
    // The third callout points furthest left, the first in the middle.
    const { xs, rank } = calloutSlots([500, 700, 200], 1440)
    expect(rank).toEqual([1, 2, 0])
    const byPlace = [0, 1, 2].sort((a, b) => xs[a] - xs[b])
    expect(byPlace.map((i) => rank[i])).toEqual([0, 1, 2])
  })
  it('keeps each a slot apart and clear of the plan column', () => {
    const { xs } = calloutSlots([400, 410, 420], 1440)
    const sorted = [...xs].sort((a, b) => a - b)
    expect(sorted[1] - sorted[0]).toBeGreaterThanOrEqual(210)
    expect(sorted[2] + 210).toBeLessThanOrEqual(1440 * 0.6)
  })
})
