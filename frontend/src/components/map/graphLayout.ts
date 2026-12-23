// The knowledge graph's arithmetic (KnowledgeGraph.tsx), kept apart from the component so it can be tested on its
// own: which topics it shows, where each goes, how the view opens and moves, and where an arrow key goes from here.

import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api'
import type { GraphData } from '../../api'

export const NODE_W = 224
export const NODE_H = 64
const NODE_GAP = 12

export type Point = { x: number; y: number }
export type Size = { w: number; h: number }
/** The topics shown, and those of them drawn faintly, there for context. */
export type Shown = { ids: Set<string>; ghosts: Set<string> }
export type Layout = { pos: Map<string, Point>; routes: Map<string, Point[]>; size: Size }
/** A part of the map laid out: `count`, for what's next, how many of the topics you're ready for are in it. */
export type Drawn = Layout & Shown & { count: number }
/** Where the graph is looked at from: a topic at `p` is drawn at `p * zoom + (x, y)` in the frame. */
export type View = Point & { zoom: number }

/** A track's topics, with the prerequisites it pulls in from other tracks (faintly); `mine`, those you've started;
 * or `all` of them. */
export function visibleTopics(g: GraphData, scope: string): Shown {
  if (scope === 'all') return { ids: new Set(g.topics.map((t) => t.id)), ghosts: new Set() }
  if (scope === 'mine') return { ids: new Set(g.topics.filter((t) => t.edge > 0 || t.state === 'learning').map((t) => t.id)), ghosts: new Set() }
  const own = new Set(g.topics.filter((t) => t.track_id === scope).map((t) => t.id))
  const ghosts = new Set(g.edges.filter((e) => own.has(e.to) && !own.has(e.from)).map((e) => e.from))
  return { ids: new Set([...own, ...ghosts]), ghosts }
}

/** The first `n` of the topics you're ready for (best first), with what each builds on; and, `after`, what they unlock. */
export function nextTopics(g: GraphData, ready: string[], n: number, after = false): Shown {
  const own = new Set(ready.slice(0, n))
  const ghosts = new Set<string>()
  for (const e of g.edges) {
    if (own.has(e.to) && !own.has(e.from)) ghosts.add(e.from)
    if (after && own.has(e.from) && !own.has(e.to)) ghosts.add(e.to)
  }
  return { ids: new Set([...own, ...ghosts]), ghosts }
}

// ---------------------------------------------------------------- where each topic goes

const LAYERED = {
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.layered.layering.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  // Each link bends where it has to and nowhere else, and `curve` rounds it. (Routed at right angles, links of
  // different topics shared one line, and everything looked linked to everything.)
  'elk.edgeRouting': 'POLYLINE',
  'elk.layered.mergeEdges': 'true', // they meet at a topic's side, in the middle
  'elk.padding': '[top=0,left=0,bottom=0,right=0]',
  'elk.spacing.nodeNode': String(NODE_GAP),
  'elk.spacing.edgeNode': '4',
  'elk.spacing.edgeEdge': '4',
}
/** Compact, with straight links; too slow for hundreds of topics (it takes up to a second). */
const FEW = {
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.considerModelOrder.strategy': 'NONE',
  'elk.layered.spacing.nodeNodeBetweenLayers': '64',
}
/** Each column centred, and topics in the curriculum's order, which keeps a track in a loose band. */
const MANY = {
  'elk.layered.nodePlacement.strategy': 'SIMPLE',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.spacing.nodeNodeBetweenLayers': '110',
}

/** The column each topic goes in when none may hold more than `rows`: the first with room, right of everything it
 * needs. Those that come first in `ids` have the first pick. */
function columnsOf(ids: Set<string>, edges: GraphData['edges'], rows: number): Map<string, number> {
  const needs = new Map<string, string[]>()
  for (const e of edges) needs.set(e.to, [...(needs.get(e.to) ?? []), e.from])
  const columns = new Map<string, number>()
  const held: number[] = []
  const place = (id: string): number => {
    if (columns.has(id)) return columns.get(id)!
    columns.set(id, 0) // (so a cycle in bad data ends)
    let c = Math.max(0, ...(needs.get(id) ?? []).map((before) => place(before) + 1))
    while ((held[c] ?? 0) >= rows) c++
    held[c] = (held[c] ?? 0) + 1
    columns.set(id, c)
    return c
  }
  for (const id of ids) place(id)
  return columns
}

/** Lays topics out in columns, each right of everything it needs (and no column over `rows` topics, if that's given). */
export async function layoutTopics(g: GraphData, ids: Set<string>, rows?: number): Promise<Layout> {
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js') // ~430 KB: only when the graph opens
  const order = new Map(g.tracks.map((t) => [t.id, t.order]))
  const topics = g.topics
    .filter((t) => ids.has(t.id))
    .sort((a, b) => order.get(a.track_id)! - order.get(b.track_id)! || a.order - b.order)
  const edges = g.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
  const columns = rows && columnsOf(ids, edges, rows)
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      ...LAYERED,
      ...(topics.length <= 90 ? FEW : MANY),
      // (One piece, though parts of it aren't linked: placed apart, their columns wouldn't line up.)
      ...(columns && { 'elk.partitioning.activate': 'true', 'elk.separateConnectedComponents': 'false' }),
    },
    children: topics.map((t) => ({
      id: t.id, width: NODE_W, height: NODE_H,
      ...(columns && { layoutOptions: { 'elk.partitioning.partition': String(columns.get(t.id)) } }),
    })),
    edges: edges.map((e) => ({ id: `${e.from}->${e.to}`, sources: [e.from], targets: [e.to] })),
  }
  const result = await new ELK().layout(graph)
  const pos = new Map((result.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]))
  const routes = new Map<string, Point[]>()
  for (const e of (result.edges ?? []) as ElkExtendedEdge[]) {
    const s = e.sections?.[0]
    if (s) routes.set(e.id, [s.startPoint, ...(s.bendPoints ?? []), s.endPoint])
  }
  return { pos, routes, size: { w: result.width ?? 0, h: result.height ?? 0 } }
}

/** Part of the map, laid out. */
export async function layoutScope(g: GraphData, scope: string): Promise<Drawn> {
  const shown = visibleTopics(g, scope)
  return { ...(await layoutTopics(g, shown.ids)), ...shown, count: 0 }
}

/** What's next, laid out: as many of the best topics you're ready for as the frame holds at full size (`count` of
 * them), with what each builds on. When it holds them all and more, what they unlock too.
 *
 * Its columns are filled across the frame. Left to ELK, each topic goes as far left as it can: one tall column of what's
 * ready beside one of what that needs, out of room below with half the frame empty beside it. */
export async function layoutNext(g: GraphData, ready: string[], frame: Size): Promise<Drawn> {
  const column = (frame.h - 2 * MARGIN + NODE_GAP) / (NODE_H + NODE_GAP)
  const rows = Math.max(3, Math.round(Math.floor(column) * 0.85)) // (links going past a column take up some of it)
  const lay = async (count: number, after = false): Promise<Drawn> => {
    const shown = nextTopics(g, ready, count, after)
    return { ...(await layoutTopics(g, shown.ids, rows)), ...shown, count }
  }
  const fits = ({ size }: Layout) => size.w <= frame.w - 2 * MARGIN && size.h <= frame.h - 2 * MARGIN
  // From about as many as a column holds: fewer until they fit, or more while they do. (One more topic can make the
  // whole smaller, by tying a column together, so it takes a few misses to stop.)
  let n = Math.min(ready.length, Math.max(3, Math.floor(column)))
  let best = await lay(n)
  while (!fits(best) && n > 3) best = await lay(--n)
  if (!fits(best)) return best
  for (let misses = 0; n < ready.length && misses < 3; ) {
    const more = await lay(++n)
    if (fits(more)) best = more
    misses = fits(more) ? 0 : misses + 1
  }
  if (best.count < ready.length) return best
  const further = await lay(ready.length, true)
  return fits(further) ? further : best
}

/** A link through its points, leaving and arriving level. */
export function curve(points: Point[]): string {
  return points
    .map((b, i) => {
      if (i === 0) return `M ${b.x} ${b.y}`
      const a = points[i - 1]
      const mid = (a.x + b.x) / 2
      return Math.abs(a.y - b.y) < 0.5 ? `L ${b.x} ${b.y}` : `C ${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`
    })
    .join(' ')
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

// ---------------------------------------------------------------- where it's looked at from

/** Kept clear round what the view is fitted to. */
const MARGIN = 20
/** Names can be read down to this zoom (KnowledgeGraph draws them larger as it goes). */
export const READABLE = 0.6
/** Close enough for everything on a topic to be read: how near it comes to part of a layout too big to show whole. */
export const CLOSE = 0.85

/** The view that shows a box whole and centred, no larger than life. */
export function fit(box: { left: number; top: number; right: number; bottom: number }, frame: Size): View {
  const zoom = Math.min(1, (frame.w - 2 * MARGIN) / (box.right - box.left), (frame.h - 2 * MARGIN) / (box.bottom - box.top))
  return { zoom, x: frame.w / 2 - ((box.left + box.right) / 2) * zoom, y: frame.h / 2 - ((box.top + box.bottom) / 2) * zoom }
}
export const fitAll = ({ size }: Layout, frame: Size): View => fit({ left: 0, top: 0, right: size.w, bottom: size.h }, frame)

/** How the graph opens on a layout: on all of it if its names can be read so; else on the topics that come `first`;
 * else, those being too spread out, on the frame's worth of it with the most of them. */
export function openingView(layout: Layout, frame: Size, first: string[]): View {
  const whole = fitAll(layout, frame)
  if (whole.zoom >= READABLE) return whole
  const around = (at: Point[]) =>
    fit({
      left: Math.min(...at.map((p) => p.x)), right: Math.max(...at.map((p) => p.x)) + NODE_W,
      top: Math.min(...at.map((p) => p.y)), bottom: Math.max(...at.map((p) => p.y)) + NODE_H,
    }, frame)
  const wanted = first.flatMap((id) => layout.pos.get(id) ?? [])
  const spots = wanted.length ? wanted : [...layout.pos.values()]
  const view = around(spots)
  if (view.zoom >= READABLE) return view
  const [w, h] = [(frame.w - 2 * MARGIN) / CLOSE - NODE_W, (frame.h - 2 * MARGIN) / CLOSE - NODE_H]
  let most: Point[] = [spots[0]]
  for (const left of new Set(spots.map((p) => p.x)))
    for (const top of new Set(spots.map((p) => p.y))) {
      const here = spots.filter((p) => p.x >= left && p.x <= left + w && p.y >= top && p.y <= top + h)
      if (here.length > most.length || (here.length === most.length && here.includes(spots[0]) && !most.includes(spots[0]))) most = here
    }
  const centre = around(most)
  const zoom = Math.max(centre.zoom, CLOSE)
  return { zoom, x: frame.w / 2 + ((centre.x - frame.w / 2) / centre.zoom) * zoom, y: frame.h / 2 + ((centre.y - frame.h / 2) / centre.zoom) * zoom }
}

/** The view that has a topic in sight, clear of what covers the frame's right (`covered` px): moved as little as does
 * it, or centred on one that was out of the frame, or too small to read while it had to be at `least` that zoom. */
export function inSight(at: Point, view: View, frame: Size, covered = 0, least = 0): View {
  const clear = frame.w - covered
  const zoom = Math.max(view.zoom, least)
  const [w, h] = [NODE_W * zoom, NODE_H * zoom]
  const [left, top] = [at.x * zoom + view.x, at.y * zoom + view.y]
  if (zoom !== view.zoom || left + w < 0 || left > frame.w || top + h < 0 || top > frame.h)
    return { zoom, x: clear / 2 - w / 2 - at.x * zoom, y: frame.h / 2 - h / 2 - at.y * zoom }
  const nudge = (from: number, size: number, room: number) => (from < MARGIN ? MARGIN - from : Math.min(0, room - MARGIN - from - size))
  return { zoom, x: view.x + nudge(left, w, clear), y: view.y + nudge(top, h, frame.h) }
}

// ---------------------------------------------------------------- the arrow keys

export const ARROWS = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'] as const
export type Arrow = (typeof ARROWS)[number]

/** Where an arrow key goes from a topic: ← and → along its links, to what it needs and what it unlocks (or, with none
 * that way, to the nearest topic); ↑ and ↓ through its column. The topic itself when nothing is that way. */
export function neighbour(key: Arrow, from: string, { pos }: Layout, links: { needs: Map<string, string[]>; unlocks: Map<string, string[]> }): string {
  const at = pos.get(from)
  if (!at) return from
  const across = key === 'ArrowLeft' || key === 'ArrowRight'
  const sign = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1
  /** The one of `ids` that way that costs least to get to. */
  const nearest = (ids: Iterable<string>, cost: (dx: number, dy: number) => number, column = false) => {
    let best: string | null = null
    let least = Infinity
    for (const id of ids) {
      const p = pos.get(id)
      if (!p) continue
      const [dx, dy] = [p.x - at.x, p.y - at.y]
      if ((across ? dx : dy) * sign < 1 || (column && Math.abs(dx) > NODE_W / 2)) continue
      const c = cost(Math.abs(dx), Math.abs(dy))
      if (c < least) [best, least] = [id, c]
    }
    return best
  }
  if (across) {
    const nearColumn = (dx: number, dy: number) => dx * 100 + dy
    const linked = (key === 'ArrowRight' ? links.unlocks : links.needs).get(from) ?? []
    return nearest(linked, nearColumn) ?? nearest(pos.keys(), nearColumn) ?? from
  }
  return nearest(pos.keys(), (_, dy) => dy, true) ?? nearest(pos.keys(), (dx, dy) => dx * 2 + dy) ?? from
}
