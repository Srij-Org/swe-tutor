// Callouts on Today's brain: three things worth pointing at, each with a leader line to its place:
// where you're hottest, where the most is due for review, and what comes next. Pure (no three.js),
// so it is tested on its own; BrainStage draws them.
import type { BrainData, Today } from '../api'
import { plural } from '../text'
import { sharedRegion } from './regions'

export type Callout = {
  kind: 'hot' | 'cooling' | 'next'
  /** What it points at: a track's lobe, or one topic. */
  track?: string
  topic?: string
  label: string
  detail: string
}

/** At most one of each kind; a region is named once (the hottest is not also the most due). */
export function pickCallouts(brain: BrainData, today: Pick<Today, 'frontier'> | undefined): Callout[] {
  const tracks = brain.tracks.filter((t) => !sharedRegion(t.id))
  const mine = (id: string) => brain.topics.filter((t) => t.track_id === id || sharedRegion(t.track_id) === id)
  const out: Callout[] = []

  const hot = tracks
    .map((t) => {
      const ts = mine(t.id)
      return { t, heat: ts.reduce((a, x) => a + x.heat, 0) / Math.max(1, ts.length), lit: ts.filter((x) => x.edge > 0).length, total: ts.length }
    })
    .filter((x) => x.lit > 0)
    .sort((a, b) => b.heat - a.heat || a.t.order - b.t.order)[0]
  if (hot) out.push({ kind: 'hot', track: hot.t.id, label: hot.t.name, detail: `hottest · ${hot.lit}/${hot.total} lit` })

  const cooling = tracks
    .filter((t) => t.id !== hot?.t.id)
    .map((t) => ({ t, n: mine(t.id).filter((x) => x.cooling && x.edge > 0).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.t.order - b.t.order)[0]
  if (cooling) out.push({ kind: 'cooling', track: cooling.t.id, label: cooling.t.name, detail: `cooling · ${plural(cooling.n, 'topic')} due` })

  const next = today?.frontier.find((f) => brain.topics.some((t) => t.id === f.topic_id))
  if (next) out.push({ kind: 'next', topic: next.topic_id, label: next.name, detail: next.in_progress ? `next · L${next.level + 1} of ${next.target}` : 'next · ready to start' })
  return out
}
