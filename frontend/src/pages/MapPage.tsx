import { useQuery } from '@tanstack/react-query'
import '@xyflow/react/dist/style.css'
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api, isNew, type GraphData, type GraphTopic } from '../api'
import { KnowledgeGraph } from '../components/map/KnowledgeGraph'
import { ChevronRight, Map as MapIcon, Search, Sparkles } from 'lucide-react'
import { Badge, ErrorBox, LevelDots, LIFT, Loading, PageHeader, ProgressBar, Segmented } from '../components/ui'

const STATE_STYLE: Record<GraphTopic['state'], string> = {
  done: 'border-good/50 bg-good-soft',
  frontier: 'border-accent bg-accent-soft',
  learning: 'border-warn/50 bg-warn-soft',
  ready: 'border-border bg-surface',
  locked: 'border-dashed border-border bg-transparent opacity-60',
}

const STATE_STRIPE: Record<GraphTopic['state'], string> = {
  done: 'border-l-good',
  frontier: 'border-l-accent',
  learning: 'border-l-warn',
  ready: 'border-l-muted/40',
  locked: 'border-l-border',
}

const STATE_LABEL: Record<GraphTopic['state'], string> = {
  frontier: 'Ready to learn now',
  learning: 'In progress',
  done: 'At target depth',
  ready: 'Unlocked',
  locked: 'Needs prerequisites',
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-3 text-xs text-muted">
      {(Object.keys(STATE_LABEL) as GraphTopic['state'][]).map((s) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          <span className={clsx('h-3 w-3 rounded border border-l-[3px]', STATE_STYLE[s], STATE_STRIPE[s])} /> {STATE_LABEL[s]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <LevelDots edge={2} target={3} /> depth reached / target
      </span>
    </div>
  )
}

export function MapPage() {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const [view, setView] = useState<'tracks' | 'graph'>('tracks')
  const [params] = useSearchParams()
  if (graph.isLoading) return <Loading />
  if (graph.error) return <div className="p-8"><ErrorBox error={graph.error} /></div>
  const g = graph.data!
  return (
    <div className={clsx('px-6 py-8', view === 'tracks' && 'mx-auto max-w-6xl')}>
      <PageHeader
        icon={MapIcon}
        tone="teal"
        title="Knowledge map"
        subtitle="Every topic in your curriculum, coloured by where you are. Click a topic for details."
        actions={
          <Segmented
            label="Map view"
            value={view}
            onChange={setView}
            options={[
              { value: 'tracks', label: 'Tracks' },
              { value: 'graph', label: 'Graph' },
            ]}
          />
        }
      />
      {view === 'tracks' && (
        <div className="mb-6">
          <Legend />
        </div>
      )}
      {view === 'tracks' ? <TracksView g={g} focus={params.get('track')} /> : <KnowledgeGraph g={g} />}
    </div>
  )
}

/** Tracks of topic cards. With 200+ topics: a name filter, and tracks you can't reach yet folded
 * away (click a track's name to open or fold it). Topics added recently (research, catch-ups) are
 * marked New, and "Recently added" shows only those. `focus` (a region chosen in the menu) opens that
 * track and scrolls to it. */
export function TracksView({ g, focus }: { g: GraphData; focus?: string | null }) {
  const [query, setQuery] = useState('')
  const [onlyNew, setOnlyNew] = useState(false)
  const [toggled, setToggled] = useState<Set<string>>(() => {
    const folded = focus && !g.topics.some((t) => t.track_id === focus && t.state !== 'locked')
    return new Set(folded ? [focus] : [])
  })
  useEffect(() => {
    if (focus) document.getElementById(`track-${focus}`)?.scrollIntoView?.({ block: 'start' })
  }, [focus])
  const q = query.trim().toLowerCase()
  const fresh = g.topics.filter((t) => isNew(t)).length
  const filtering = q !== '' || onlyNew
  const toggle = (id: string) => {
    const next = new Set(toggled)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setToggled(next)
  }
  const sections = g.tracks
    .map((track) => {
      const all = g.topics.filter((t) => t.track_id === track.id).sort((a, b) => a.order - b.order)
      const topics = all.filter((t) => (!q || t.name.toLowerCase().includes(q)) && (!onlyNew || isNew(t)))
      return { track, all, topics }
    })
    .filter((x) => x.topics.length > 0)
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3">
        <label className="field flex w-full max-w-sm items-center gap-2 px-3 py-2 text-sm">
          <Search className="h-4 w-4 shrink-0 text-muted" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a topic…"
            aria-label="Find a topic"
            className="w-full bg-transparent outline-none"
          />
        </label>
        {fresh > 0 && (
          <button
            type="button"
            aria-pressed={onlyNew}
            onClick={() => setOnlyNew(!onlyNew)}
            className={clsx(
              'inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm transition-colors',
              onlyNew ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:border-accent hover:text-text',
            )}
          >
            <Sparkles className="h-4 w-4" /> Recently added · {fresh}
          </button>
        )}
      </div>
      {sections.length === 0 && <p className="text-sm text-muted">No topic matches “{query}”.</p>}
      {sections.map(({ track, all, topics }) => {
        const done = all.filter((t) => t.state === 'done').length
        const reachable = all.some((t) => t.state !== 'locked')
        const added = all.filter((t) => isNew(t)).length
        const open = filtering ? true : toggled.has(track.id) ? !reachable : reachable
        return (
          <section key={track.id} id={`track-${track.id}`} className="scroll-mt-6">
            <button
              type="button"
              onClick={() => toggle(track.id)}
              aria-expanded={open}
              className="group mb-3 flex w-full items-center justify-between gap-4 text-left"
            >
              <h2 className="flex min-w-0 items-center font-semibold">
                <ChevronRight
                  className={clsx('mr-1.5 h-4 w-4 shrink-0 text-muted transition-transform duration-200 ease-settle', open && 'rotate-90')}
                />
                <span className="mr-2 h-2.5 w-2.5 shrink-0 rounded-full bg-muted/50" aria-hidden />
                <span className="truncate group-hover:text-accent">{track.name}</span>
                {!reachable && <span className="ml-2 shrink-0 text-xs font-normal text-muted">needs prerequisites</span>}
                {added > 0 && (
                  <Badge tone="accent" className="ml-2 shrink-0">
                    {added} new
                  </Badge>
                )}
              </h2>
              <span className="flex shrink-0 items-center gap-3 text-sm text-muted">
                <ProgressBar value={all.length ? done / all.length : 0} tone={done === all.length ? 'good' : 'accent'} className="w-28 max-sm:hidden" />
                <span className="w-12 text-right tabular-nums">
                  {done}/{all.length}
                </span>
              </span>
            </button>
            {open && (
              <div className="grid animate-rise gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {topics.map((t) => (
                  <Link
                    key={t.id}
                    to={`/topic/${t.id}`}
                    className={clsx(
                      'rounded-lg border border-l-[3px] px-3 py-2 hover:border-accent',
                      t.state !== 'locked' && 'shadow-card',
                      LIFT,
                      STATE_STYLE[t.state],
                      STATE_STRIPE[t.state],
                      isNew(t) && 'opacity-100 ring-1 ring-accent/40',
                    )}
                  >
                    <p className="flex items-center gap-2 text-sm font-medium">
                      <span className="truncate" title={t.added_from ? `${t.name} · ${t.added_from}` : t.name}>
                        {t.name}
                      </span>
                      {isNew(t) && (
                        <Badge tone="accent" className="shrink-0 px-1.5 py-0 text-[10px]">
                          New
                        </Badge>
                      )}
                    </p>
                    <div className="mt-1">
                      <LevelDots edge={t.edge} target={t.target} />
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
