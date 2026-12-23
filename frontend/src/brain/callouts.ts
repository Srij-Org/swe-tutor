// The labels under Today's brain: three things worth pointing at, each with a line up to its place: where
// you're hottest, where the most is due for review, and what comes next. Pure (no three.js), so it is
// tested on its own; BrainRoom draws them.
import type { BrainData, BrainTopic, Today } from '../api'
import { plural } from '../text'
import { sharedRegion } from './regions'

export type Callout = {
  kind: 'hot' | 'cooling' | 'next'
  /** The track it's about, which it opens on the Map. */
  track: string
  /** The topics its line may end on, best first (the first that can be seen is the one: marks.leadTo). */
  topics: string[]
  label: string
  detail: string
}

/** At most one of each kind; a region is named once (the hottest is not also the most due). */
export function pickCallouts(brain: BrainData, today: Pick<Today, 'frontier'> | undefined): Callout[] {
  const tracks = brain.tracks.filter((t) => !sharedRegion(t.id))
  const mine = (id: string) => brain.topics.filter((t) => t.track_id === id || sharedRegion(t.track_id) === id)
  const ids = (ts: BrainTopic[]) => ts.map((t) => t.id)
  const out: Callout[] = []

  const hot = tracks
    .map((t) => {
      const ts = mine(t.id)
      const lit = ts.filter((x) => x.edge > 0).toSorted((a, b) => b.heat - a.heat)
      return { t, heat: ts.reduce((a, x) => a + x.heat, 0) / Math.max(1, ts.length), lit, total: ts.length }
    })
    .filter((x) => x.lit.length > 0)
    .sort((a, b) => b.heat - a.heat || a.t.order - b.t.order)[0]
  if (hot) out.push({ kind: 'hot', track: hot.t.id, topics: ids(hot.lit), label: hot.t.name, detail: `hottest · ${hot.lit.length}/${hot.total} lit` })

  const cooling = tracks
    .filter((t) => t.id !== hot?.t.id)
    .map((t) => ({ t, due: mine(t.id).filter((x) => x.cooling && x.edge > 0).toSorted((a, b) => a.recall - b.recall) }))
    .filter((x) => x.due.length > 0)
    .sort((a, b) => b.due.length - a.due.length || a.t.order - b.t.order)[0]
  if (cooling) out.push({ kind: 'cooling', track: cooling.t.id, topics: ids(cooling.due), label: cooling.t.name, detail: `cooling · ${plural(cooling.due.length, 'topic')} due` })

  const next = today?.frontier.find((f) => brain.topics.some((t) => t.id === f.topic_id))
  const nextTrack = next && brain.topics.find((t) => t.id === next.topic_id)!.track_id
  if (next && nextTrack)
    out.push({ kind: 'next', track: nextTrack, topics: [next.topic_id], label: next.name, detail: next.in_progress ? `next · L${next.level + 1} of ${next.target}` : 'next · ready to start' })
  return out
}

/** The least and the most width a label has beside others. */
const [NARROW, ROOMY] = [168, 184]
type Point = { x: number; y: number }

/** Every order some things can go in. */
const orders = (n: number): number[][] =>
  n < 1 ? [[]] : orders(n - 1).flatMap((o) => Array.from({ length: n }, (_, at) => [...o.slice(0, at), n - 1, ...o.slice(at)]))

/** Where labels stand side by side on a line `width` long, `base` px down, each with a line up to its point: as near
 * under it as they come without overlapping or running past an end, in the order that crosses no lines. `order` lists
 * them from left to right; `xs` is where each starts. Null where they don't fit side by side (they stand in rows then). */
export function calloutSlots(points: Point[], width: number, base: number): { xs: number[]; order: number[]; slot: number } | null {
  const n = points.length
  const slot = Math.min(ROOMY, width / Math.max(1, n))
  if (slot < NARROW) return null
  const stand = (order: number[]) => {
    const xs: number[] = []
    let x = 0
    order.forEach((i, k) => {
      x = Math.max(x, Math.min(points[i].x - 24, width - slot * (n - k)))
      xs[i] = x
      x += slot
    })
    return xs
  }
  /** Where a label's line is, `y` px down. */
  const along = (i: number, xs: number[], y: number) => points[i].x + ((xs[i] - points[i].x) * (y - points[i].y)) / Math.max(1, base - points[i].y)
  const cost = (xs: number[]) => {
    let c = xs.reduce((sum, x, i) => sum + Math.abs(x + 24 - points[i].x), 0)
    for (let i = 0; i < n; i++)
      for (let j = 0; j < i; j++) {
        const y = Math.max(points[i].y, points[j].y)
        if ((along(i, xs, y) - along(j, xs, y)) * (xs[i] - xs[j]) < 0) c += 1e6
      }
    return c
  }
  const [best] = orders(n)
    .map((order) => ({ order, xs: stand(order) }))
    .map((o) => ({ ...o, cost: cost(o.xs) }))
    .sort((a, b) => a.cost - b.cost)
  return { xs: best.xs, order: best.order, slot }
}
