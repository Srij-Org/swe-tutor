// What the Map says about a topic you pick, in the 2D graph's side panel and the 3D brain's card:
// where you are in it, what it needs (and what's missing), the path to unlock it, what it unlocks,
// and Study.
import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowRight, Check, CircleDashed, Lock, Play, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { api, type GraphData, type GraphTopic } from '../../api'
import { Button, LEVEL_NAMES, LevelDots, LinkButton } from '../ui'
import { reach } from './graphLayout'

type State = GraphTopic['state']

export const STATE_LABEL: Record<State, string> = {
  done: 'At target depth',
  learning: 'In progress',
  frontier: 'Ready to learn now',
  ready: 'Unlocked',
  locked: 'Needs prerequisites',
}

export function Glyph({ state, className }: { state: State; className?: string }) {
  const c = clsx('shrink-0', className ?? 'h-4 w-4')
  if (state === 'done') return <Check className={clsx(c, 'bg-good-soft p-0.5 text-good')} aria-hidden />
  if (state === 'locked') return <Lock className={clsx(c, 'text-muted')} aria-hidden />
  if (state === 'ready') return <CircleDashed className={clsx(c, 'text-muted')} aria-hidden />
  if (state === 'learning')
    return (
      <svg viewBox="0 0 16 16" className={clsx(c, 'text-warn')} aria-hidden>
        <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M8 1.5 A6.5 6.5 0 0 1 8 14.5 Z" fill="currentColor" />
      </svg>
    )
  return (
    <svg viewBox="0 0 16 16" className={clsx(c, 'text-accent')} aria-hidden>
      <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="8" cy="8" r="3.5" fill="currentColor" />
    </svg>
  )
}

/** The tracks in their order, each with its topics in theirs, and how many of those are lit. */
export function tracksOf(g: GraphData) {
  return [...g.tracks]
    .sort((a, b) => a.order - b.order)
    .map((r) => {
      const topics = g.topics.filter((t) => t.track_id === r.id).sort((a, b) => a.order - b.order)
      return { ...r, topics, lit: topics.filter((t) => t.edge > 0).length }
    })
}
export type TrackTopics = ReturnType<typeof tracksOf>[number]

/** Each topic's prerequisites and what it unlocks, and its dependency depth over the whole curriculum
 * (for ordering a path to unlock something). */
export function topicLinks(g: GraphData) {
  const needs = new Map<string, string[]>()
  const unlocks = new Map<string, string[]>()
  for (const e of g.edges) {
    needs.set(e.to, [...(needs.get(e.to) ?? []), e.from])
    unlocks.set(e.from, [...(unlocks.get(e.from) ?? []), e.to])
  }
  const rank = new Map<string, number>()
  const of = (id: string): number => {
    if (!rank.has(id)) {
      rank.set(id, 0) // guards against a cycle in bad data
      rank.set(id, Math.max(0, ...(needs.get(id) ?? []).map((p) => of(p) + 1)))
    }
    return rank.get(id)!
  }
  for (const t of g.topics) of(t.id)
  return { needs, unlocks, rank, byId: new Map(g.topics.map((t) => [t.id, t])), trackName: new Map(g.tracks.map((t) => [t.id, t.name])) }
}
export type TopicLinks = ReturnType<typeof topicLinks>

/** The details of topic `id`, ready for TopicDetails. */
export function detailsOf(g: GraphData, links: TopicLinks, id: string) {
  const { needs, unlocks, rank, byId, trackName } = links
  const t = byId.get(id)!
  return {
    t,
    track: trackName.get(t.track_id) ?? '',
    needs: (needs.get(id) ?? []).map((p) => ({ topic: byId.get(p)!, level: g.edges.find((e) => e.from === p && e.to === id)!.level })),
    unlocks: (unlocks.get(id) ?? []).map((u) => byId.get(u)!),
    path: [...reach(id, needs)]
      .map((p) => byId.get(p)!)
      .filter((p) => p.state !== 'done')
      .sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || a.order - b.order),
  }
}

const ROW = 'flex w-full items-center gap-2 px-1 py-0.5 text-left transition-colors hover:bg-surface-2'

export function TopicDetails({
  t,
  track,
  needs,
  unlocks,
  path,
  onPick,
  onClose,
  extra,
}: ReturnType<typeof detailsOf> & {
  onPick: (id: string) => void
  onClose: () => void
  /** More about where you stand (the brain adds recall). */
  extra?: ReactNode
}) {
  const navigate = useNavigate()
  const study = useMutation({
    mutationFn: () => api.post<{ session_id: number }>('/sessions/focus', { topic_id: t.id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const missing = needs.filter((n) => n.topic.edge < n.level)
  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="eyebrow text-muted">{track}</p>
          <h3 className="mt-1 text-lg leading-snug font-semibold">{t.name}</h3>
        </div>
        <button type="button" onClick={onClose} className="text-muted hover:text-text" aria-label="Close">
          <X className="h-5 w-5" />
        </button>
      </div>
      <p className="mt-3 inline-flex items-center gap-2 text-sm">
        <Glyph state={t.state} /> {STATE_LABEL[t.state]}
      </p>
      <p className="mt-2 flex items-center gap-2 text-sm text-muted">
        <LevelDots edge={t.edge} target={t.target} />
        {t.edge ? `L${t.edge} ${LEVEL_NAMES[t.edge]}` : 'Not started'} · target L{t.target}
      </p>
      {extra}
      <div className="mt-4 flex gap-2">
        <Button variant="primary" size="sm" onClick={() => study.mutate()} loading={study.isPending} disabled={missing.length > 0}>
          <Play className="h-4 w-4" /> {t.edge >= t.target ? 'Go deeper' : t.edge ? `Study L${t.edge + 1}` : 'Start learning'}
        </Button>
        <LinkButton size="sm" to={`/topic/${t.id}`}>
          Open topic <ArrowRight className="h-4 w-4" />
        </LinkButton>
      </div>

      {needs.length > 0 && (
        <section className="mt-5">
          <h4 className="eyebrow text-muted">needs</h4>
          <ul className="mt-1.5 space-y-1 text-sm">
            {needs.map(({ topic, level }) => (
              <li key={topic.id}>
                <button type="button" onClick={() => onPick(topic.id)} className={ROW}>
                  {topic.edge >= level ? <Check className="h-4 w-4 text-good" /> : <X className="h-4 w-4 text-warn" />}
                  <span className="min-w-0 flex-1 truncate">{topic.name}</span>
                  <span className={clsx('font-mono text-xs tabular-nums', topic.edge >= level ? 'text-muted' : 'text-warn')}>
                    L{topic.edge}/{level}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {path.length > 0 && t.state === 'locked' && (
        <section className="mt-5">
          <h4 className="eyebrow text-muted">path to unlock it</h4>
          <ol className="mt-1.5 space-y-1 text-sm">
            {path.slice(0, 10).map((p, i) => (
              <li key={p.id}>
                <button type="button" onClick={() => onPick(p.id)} className={ROW}>
                  <span className="w-4 text-right font-mono text-xs text-muted tabular-nums">{i + 1}</span>
                  <Glyph state={p.state} className="h-3.5 w-3.5" />
                  <span className="truncate">{p.name}</span>
                </button>
              </li>
            ))}
            {path.length > 10 && <li className="pl-7 text-xs text-muted">and {path.length - 10} more</li>}
          </ol>
        </section>
      )}

      {unlocks.length > 0 && (
        <section className="mt-5">
          <h4 className="eyebrow text-muted">unlocks ({unlocks.length})</h4>
          <ul className="mt-1.5 space-y-1 text-sm">
            {unlocks.map((u) => (
              <li key={u.id}>
                <button type="button" onClick={() => onPick(u.id)} className={ROW}>
                  <Glyph state={u.state} className="h-3.5 w-3.5" /> <span className="truncate">{u.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
