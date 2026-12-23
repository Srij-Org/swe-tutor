// The brain on a past day: today's, with every later level learned taken back and every later level
// lost given back. Depth changes; today's recall stays.
import { describe, expect, it } from 'vitest'
import type { BrainData, BrainTopic } from '../api'
import { daysBefore, edgesOn, heatAt, heatsOn, since, type BrainEvent } from './replay'

const ev = (topic: string, level: number, kind: BrainEvent['kind'], day: string): BrainEvent => ({ topic, level, kind, day })

const topic = (id: string, edge: number, extra: Partial<BrainTopic> = {}): BrainTopic => ({
  id, name: id, track_id: 't', edge, target: 3, state: edge ? 'learning' : 'locked', heat: heatAt(edge, 0.9), recall: edge ? 0.9 : 0,
  cooling: false, next_review: null, added_on: null, ...extra,
})

const EVENTS = [
  ev('a', 1, 'learned', '2026-10-20'),
  ev('a', 2, 'learned', '2026-10-25'),
  ev('a', 1, 'confirmed', '2026-10-26'),
  ev('b', 1, 'learned', '2026-10-28'),
  ev('a', 3, 'learned', '2026-10-29'),
  ev('c', 2, 'lost', '2026-10-29'),
]
const BRAIN = { tracks: [], edges: [], summary: { lit: 3, total: 4, cooling: 0 },
  topics: [topic('a', 3), topic('b', 1), topic('c', 1), topic('d', 0)] } as BrainData
const HISTORY = { today: '2026-10-30', events: EVENTS }

describe('the brain on a past day', () => {
  it('undoes what was learned and lost after the day', () => {
    const on = (day: string) => Object.fromEntries(edgesOn(BRAIN.topics, EVENTS, day))
    expect(on('2026-10-30')).toEqual({ a: 3, b: 1, c: 1, d: 0 })
    expect(on('2026-10-28')).toEqual({ a: 2, b: 1, c: 2, d: 0 })
    expect(on('2026-10-24')).toEqual({ a: 1, b: 0, c: 2, d: 0 })
    expect(on('2026-10-19')).toEqual({ a: 0, b: 0, c: 2, d: 0 })
  })

  it('keeps today’s heat where the depth is the same, and glows shallower ones at their depth then', () => {
    const then = heatsOn(BRAIN, HISTORY, '2026-10-24')
    // Each keeps its target, so its ring has as many levels then as now.
    expect(then.get('a')).toEqual({ heat: heatAt(1, 0.9), edge: 1, target: BRAIN.topics[0].target, state: 'learning' })
    expect(then.get('b')).toMatchObject({ heat: 0, edge: 0, state: 'locked' })
    expect(then.get('c')!.edge).toBe(2)
    expect(then.get('d')).toMatchObject({ heat: 0, edge: 0, state: 'locked' })
    expect(heatsOn(BRAIN, HISTORY, '2026-10-30').get('a')!.heat).toBe(BRAIN.topics[0].heat)
  })

  it('keeps a level the diagnostic guessed until the day it was given up, and counts it as nothing', () => {
    const events = [ev('d', 2, 'forgotten', '2026-10-28')] // d inferred at L2, now L1
    const brain = { ...BRAIN, topics: [topic('d', 1)] } as BrainData
    expect(edgesOn(brain.topics, events, '2026-10-27').get('d')).toBe(2)
    expect(edgesOn(brain.topics, events, '2026-10-28').get('d')).toBe(1)
    expect(since(brain, { today: '2026-10-30', events }, '2026-10-23').levels).toBe(0)
  })

  it('holds a level the diagnostic found from that day, and counts it as nothing learned', () => {
    const events = [ev('d', 1, 'inferred', '2026-10-28')]
    const brain = { ...BRAIN, topics: [topic('d', 1)] } as BrainData
    expect(edgesOn(brain.topics, events, '2026-10-27').get('d')).toBe(0)
    expect(edgesOn(brain.topics, events, '2026-10-28').get('d')).toBe(1)
    expect(since(brain, { today: '2026-10-30', events }, '2026-10-23').levels).toBe(0)
  })

  it('counts the week: levels learned net of lost, and topics lit for the first time', () => {
    expect(since(BRAIN, HISTORY, '2026-10-23')).toEqual({ levels: 2, lit: ['b'] })
  })

  it('steps back across a month', () => {
    expect(daysBefore('2026-11-02', 7)).toBe('2026-10-26')
  })
})
