// Throwaway lab. A made-up learner, so the lab never reads the real database: early tracks further
// along, foundations before advanced topics, recall scattered so some topics are cooling.

import { hash, layers, type BrainEdgeRef } from '../src/brain/layout'

/** The curriculum as lab/curriculum.json has it. */
export type Track = { id: string; name: string; order: number }
export type Topic = { id: string; name: string; track: string; order: number; target: number }
export type Edge = BrainEdgeRef

export type TopicState = {
  id: string
  edge: number // levels mastered in a row (0..5)
  target: number
  state: 'done' | 'learning' | 'frontier' | 'locked'
  recall: number // 0..1, what the review scheduler would predict
  heat: number
  cooling: boolean
}

const PROGRESS: Record<string, number> = {
  maths: 0.8, python: 0.9, tooling: 0.65, agentic: 0.4, dsa: 0.6, systems: 0.35, networking: 0.25,
  databases: 0.45, backend: 0.4, infra: 0.15, distributed: 0.05, 'data-eng': 0.1, mlops: 0.05,
  'ai-eng': 0.3, security: 0, frontend: 0.1, judgement: 0.2, codebase: 0.25,
}

/** The plan's formula: depth sets the ceiling, recall scales it; in progress is kindling. */
export function heatOf(edge: number, recall: number, learning: boolean): number {
  if (edge > 0) return (0.3 + (0.7 * edge) / 5) * recall
  return learning ? 0.12 : 0
}

/** Where the lab's "learned" slider starts: the learner above (about the mean of PROGRESS). */
export const LEARNED = 0.33

/** A track's progress with the slider at `learned`: nothing at 0, PROGRESS where the slider starts,
 * every topic at its target at 1. */
function progressAt(p: number, learned: number): number {
  return learned <= LEARNED ? (p * learned) / LEARNED : p + (2.2 - p) * ((learned - LEARNED) / (1 - LEARNED))
}

export function fakeLearner(tracks: Track[], topics: Topic[], edges: Edge[], learned = LEARNED): Map<string, TopicState> {
  const layer = layers(topics.map((t) => ({ id: t.id, track_id: t.track })), edges)
  const byTrack = new Map<string, Topic[]>()
  for (const t of topics) byTrack.set(t.track, [...(byTrack.get(t.track) ?? []), t])
  const out = new Map<string, TopicState>()
  for (const tr of tracks) {
    const list = [...(byTrack.get(tr.id) ?? [])].sort(
      (a, b) => (layer.get(a.id) ?? 0) - (layer.get(b.id) ?? 0) || a.order - b.order,
    )
    const p = progressAt(PROGRESS[tr.id] ?? 0, learned)
    list.forEach((t, i) => {
      const f = list.length > 1 ? i / (list.length - 1) : 0
      const s = p - f + 0.15 * (hash(t.id, 9) - 0.5)
      const edge = s > 0.12 ? Math.min(t.target, 1 + Math.floor(s * 7)) : 0
      const learning = edge === 0 && s > 0
      const recall = edge > 0 ? 0.5 + 0.5 * hash(t.id, 7) : 0
      out.set(t.id, {
        id: t.id,
        edge,
        target: t.target,
        state: edge >= t.target ? 'done' : edge > 0 || learning ? 'learning' : 'locked',
        recall,
        heat: heatOf(edge, recall, learning),
        cooling: edge > 0 && recall < 0.6,
      })
    })
  }
  // Frontier: not started, every prerequisite met.
  const pre = new Map<string, Edge[]>()
  for (const e of edges) pre.set(e.to, [...(pre.get(e.to) ?? []), e])
  for (const s of out.values()) {
    if (s.state !== 'locked') continue
    const ok = (pre.get(s.id) ?? []).every((e) => (out.get(e.from)?.edge ?? 0) >= e.level)
    if (ok) s.state = 'frontier'
  }
  return out
}

/** Two weeks without reviewing: recall falls, faster for what was weaker. */
export function letTimePass(states: Map<string, TopicState>): void {
  for (const s of states.values()) {
    if (s.edge === 0) continue
    s.recall = Math.max(0.12, s.recall * (0.45 + 0.4 * s.recall))
    s.heat = heatOf(s.edge, s.recall, false)
    s.cooling = s.recall < 0.6
  }
}

/** Every due review done: recall back near the top. */
export function review(states: Map<string, TopicState>): void {
  for (const s of states.values()) {
    if (s.edge === 0) continue
    s.recall = 0.94 + 0.05 * hash(s.id, 11)
    s.heat = heatOf(s.edge, s.recall, false)
    s.cooling = false
  }
}
