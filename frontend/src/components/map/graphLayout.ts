// Layout and graph helpers for the knowledge graph (KnowledgeGraph.tsx), kept apart from the
// component so they can be tested on their own.

import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api'
import type { GraphData } from '../../api'

export const NODE_W = 224
export const NODE_H = 60

export type Point = { x: number; y: number }
export type Layout = { pos: Map<string, Point>; routes: Map<string, Point[]> }

/** The topics shown, and "ghosts" (drawn faintly) for context: for a track, the prerequisites it
 * pulls in from other tracks; for "your progress" (the default), what your topics unlock next.
 * The whole map is about 5,000px square, readable only at a zoom where nothing can be read, so
 * the default is the part you're working in. */
export function visibleTopics(g: GraphData, track: string): { ids: Set<string>; ghosts: Set<string> } {
  if (track === 'all') return { ids: new Set(g.topics.map((t) => t.id)), ghosts: new Set() }
  if (track === 'mine') {
    const mine = new Set(g.topics.filter((t) => t.edge > 0 || t.state === 'frontier' || t.state === 'learning').map((t) => t.id))
    const next = new Set(g.edges.filter((e) => mine.has(e.from) && !mine.has(e.to)).map((e) => e.to))
    return { ids: new Set([...mine, ...next]), ghosts: next }
  }
  const own = new Set(g.topics.filter((t) => t.track_id === track).map((t) => t.id))
  const ghosts = new Set(g.edges.filter((e) => own.has(e.to) && !own.has(e.from)).map((e) => e.from))
  return { ids: new Set([...own, ...ghosts]), ghosts }
}

export async function layoutGraph(g: GraphData, track: string): Promise<Layout> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js') // ~430 KB: only when the graph opens
  const elk = new ELK()
  const { ids } = visibleTopics(g, track)
  const order = new Map(g.tracks.map((t) => [t.id, t.order]))
  // Model order (track, then the curriculum's order) keeps each track in a loose band.
  const topics = g.topics
    .filter((t) => ids.has(t.id))
    .sort((a, b) => order.get(a.track_id)! - order.get(b.track_id)! || a.order - b.order)
  const edges = g.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.layered.layering.strategy': 'NETWORK_SIMPLEX',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.mergeEdges': 'true',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.spacing.nodeNode': '16',
      'elk.layered.spacing.nodeNodeBetweenLayers': '72',
      'elk.spacing.edgeEdge': '6',
      'elk.layered.spacing.edgeNodeBetweenLayers': '16',
    },
    children: topics.map((t) => ({ id: t.id, width: NODE_W, height: NODE_H })),
    edges: edges.map((e) => ({ id: `${e.from}->${e.to}`, sources: [e.from], targets: [e.to] })),
  }
  const result = await elk.layout(graph)
  const pos = new Map((result.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]))
  const routes = new Map<string, Point[]>()
  for (const e of (result.edges ?? []) as ElkExtendedEdge[]) {
    const s = e.sections?.[0]
    if (s) routes.set(e.id, [s.startPoint, ...(s.bendPoints ?? []), s.endPoint])
  }
  return { pos, routes }
}

/** Every topic reachable from `start` along `next` (all prerequisites, or all it unlocks). */
export function reach(start: string, next: Map<string, string[]>): Set<string> {
  const seen = new Set<string>()
  const todo = [...(next.get(start) ?? [])]
  while (todo.length) {
    const id = todo.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    todo.push(...(next.get(id) ?? []))
  }
  return seen
}

/** An orthogonal route with rounded corners. */
export function roundedPath(points: Point[], radius = 8): string {
  if (points.length < 2) return ''
  let d = `M ${points[0].x} ${points[0].y}`
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]]
    const r = Math.min(radius, Math.hypot(b.x - a.x, b.y - a.y) / 2, Math.hypot(c.x - b.x, c.y - b.y) / 2)
    const into = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) }
    const out = { x: Math.sign(c.x - b.x), y: Math.sign(c.y - b.y) }
    d += ` L ${b.x - into.x * r} ${b.y - into.y * r} Q ${b.x} ${b.y} ${b.x + out.x * r} ${b.y + out.y * r}`
  }
  const last = points[points.length - 1]
  return `${d} L ${last.x} ${last.y}`
}
