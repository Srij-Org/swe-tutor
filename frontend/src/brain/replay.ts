// The brain on a past day, rebuilt from today's by undoing the levels learned and lost since then
// (GET /brain/history). Depth only: past recall isn't stored, so a topic keeps today's recall.
import type { BrainData } from '../api'
import type { Heat } from './scene'
import { heatsOf } from './stage'

/** "inferred": a level the diagnostic found you knew (not one learned that week); "forgotten": one only
 * inferred, given up. One given up with no "inferred" event (older ones) was held from the start until then. */
export type BrainEvent = { topic: string; level: number; kind: 'learned' | 'inferred' | 'confirmed' | 'unconfirmed' | 'lost' | 'forgotten'; day: string }
export type BrainHistory = { today: string; events: BrainEvent[] }

/** engine/brain.py's heat: depth (from a floor) times recall. */
const DEPTH_FLOOR = 0.3
const MAX_LEVEL = 5
export const heatAt = (edge: number, recall: number) => (edge > 0 ? (DEPTH_FLOOR + ((1 - DEPTH_FLOOR) * edge) / MAX_LEVEL) * recall : 0)

/** Each topic's edge at the end of `day` (YYYY-MM-DD): today's, with every later event undone (a level
 * learned since is taken away; one lost or forgotten since is given back). */
export function edgesOn(topics: { id: string; edge: number }[], events: BrainEvent[], day: string): Map<string, number> {
  const held = new Map(topics.map((t) => [t.id, new Set(Array.from({ length: t.edge }, (_, i) => i + 1))]))
  for (let i = events.length - 1; i >= 0 && events[i].day > day; i--) {
    const e = events[i]
    if (e.kind === 'learned' || e.kind === 'inferred') held.get(e.topic)?.delete(e.level)
    else if (e.kind === 'lost' || e.kind === 'forgotten') held.get(e.topic)?.add(e.level)
  }
  const out = new Map<string, number>()
  for (const [id, h] of held) {
    let edge = 0
    while (h.has(edge + 1)) edge++
    out.set(id, edge)
  }
  return out
}

/** The brain's heat at the end of `day`. A topic as deep then as now keeps today's heat; a shallower
 * one glows at its depth then (with today's recall); one not lit yet is a dark speck. */
export function heatsOn(d: BrainData, history: BrainHistory, day: string): Map<string, Heat> {
  if (day >= history.today) return heatsOf(d)
  const edges = edgesOn(d.topics, history.events, day)
  return new Map(
    d.topics.map((t): [string, Heat] => {
      const e = edges.get(t.id) ?? 0
      if (e === t.edge) return [t.id, { heat: t.heat, edge: t.edge, target: t.target, state: t.state }]
      if (e === 0) return [t.id, { heat: 0, edge: 0, target: t.target, state: 'locked' }]
      return [t.id, { heat: heatAt(e, t.recall || 1), edge: e, target: t.target, state: 'learning' }]
    }),
  )
}

/** `n` days before an ISO day, as an ISO day. */
export function daysBefore(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00`)
  d.setDate(d.getDate() - n)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** What changed after `day`: levels learned (net of any lost), and topics lit for the first time. */
export function since(d: BrainData, history: BrainHistory, day: string): { levels: number; lit: string[] } {
  let levels = 0
  for (const e of history.events) if (e.day > day) levels += e.kind === 'learned' ? 1 : e.kind === 'lost' ? -1 : 0
  const then = edgesOn(d.topics, history.events, day)
  return { levels, lit: d.topics.filter((t) => t.edge > 0 && !then.get(t.id)).map((t) => t.id) }
}
