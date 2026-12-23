// Callouts on Today's brain: three things worth pointing at, each with a leader line to its place:
// where you're hottest, where the most is due for review, and what comes next. Pure (no three.js),
// so it is tested on its own; BrainStage draws them.
import type { BrainData, BrainTopic, Today } from '../api'
import { plural } from '../text'
import { sharedRegion } from './regions'

export type Callout = {
  kind: 'hot' | 'cooling' | 'next'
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
  if (hot) out.push({ kind: 'hot', topics: ids(hot.lit), label: hot.t.name, detail: `hottest · ${hot.lit.length}/${hot.total} lit` })

  const cooling = tracks
    .filter((t) => t.id !== hot?.t.id)
    .map((t) => ({ t, due: mine(t.id).filter((x) => x.cooling && x.edge > 0).toSorted((a, b) => a.recall - b.recall) }))
    .filter((x) => x.due.length > 0)
    .sort((a, b) => b.due.length - a.due.length || a.t.order - b.t.order)[0]
  if (cooling) out.push({ kind: 'cooling', topics: ids(cooling.due), label: cooling.t.name, detail: `cooling · ${plural(cooling.due.length, 'topic')} due` })

  const next = today?.frontier.find((f) => brain.topics.some((t) => t.id === f.topic_id))
  if (next) out.push({ kind: 'next', topics: [next.topic_id], label: next.name, detail: next.in_progress ? `next · L${next.level + 1} of ${next.target}` : 'next · ready to start' })
  return out
}

/** Where each callout's label stands on its line under the brain: in the order of what it points at,
 * left to right (so leaders never cross), kept a slot apart and clear of the plan's column. `rank`
 * is each one's place in that order, which is the number it shows. */
export function calloutSlots(pointsX: number[], width: number): { xs: number[]; rank: number[] } {
  const SLOT = 210
  const right = width * 0.6 - SLOT
  const order = pointsX.map((_, i) => i).sort((a, b) => pointsX[a] - pointsX[b])
  const xs: number[] = []
  const rank: number[] = []
  let x = 32
  order.forEach((i, n) => {
    x = Math.max(x, Math.min(pointsX[i] - 24, right - SLOT * (order.length - 1 - n)))
    xs[i] = x
    rank[i] = n
    x += SLOT
  })
  return { xs, rank }
}
