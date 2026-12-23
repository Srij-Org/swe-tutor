import { useQuery } from '@tanstack/react-query'
import '@xyflow/react/dist/style.css'
import clsx from 'clsx'
import { Sparkles } from 'lucide-react'
import { useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router'
import { api, isNew, type GraphData } from '../api'
import { sharedRegion } from '../brain/regions'
import { claimBrain, useBrainDrawable, useBrainRetry } from '../brain/stage'
import { BrainMap } from '../components/map/BrainMap'
import { chosen, FindTopic, type Only } from '../components/map/Find'
import { KnowledgeGraph } from '../components/map/KnowledgeGraph'
import { tracksOf } from '../components/map/TopicDetails'
import { TopicList } from '../components/map/TopicList'
import { DecodeTitle, ErrorBox, Loading, PAGE_TITLE, PageError, Segmented } from '../components/ui'
import { typing, usePageKeys } from '../focus'
import { useKept } from '../kept'
import { useTitle } from '../title'

type View = 'brain' | 'graph' | 'list'
const NAMES: Record<View, string> = { brain: 'Brain', graph: 'Graph', list: 'List' }

/** The knowledge map, three ways: your brain in 3D where it can be drawn, a graph of what each topic needs, and a list
 * of tracks that fold (T goes round them).
 *
 * Where you are on it is in the address, so Back and links find it again: the `view`; the `track` (a region of the
 * brain, what the graph shows, one open in the list); how much of the map the graph shows if not a track (`show`: what's
 * `next` unless it says); and the `topic` picked. */
export function MapPage() {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const g = graph.data // only the subject you're in: the server answers for it alone (subject.tsx)
  const drawable = useBrainDrawable()
  const retry = useBrainRetry()
  const [params, setParams] = useSearchParams()
  const views: View[] = drawable ? ['brain', 'graph', 'list'] : ['graph', 'list']
  const view = views.find((v) => v === params.get('view')) ?? views[0]
  const tracks = useMemo(() => (g ? tracksOf(g) : []), [g])
  const topic = g?.topics.find((t) => t.id === params.get('topic')) ?? null
  const track = params.get('track')
  const show = params.get('show')

  /** Changes what the address says. `leaves`: where you were is a place to come Back to. */
  const go = (change: Partial<Record<'view' | 'track' | 'show' | 'topic', string | null>>, leaves = false) =>
    setParams((now) => {
      const next = new URLSearchParams(now)
      for (const [name, to] of Object.entries(change)) if (to) next.set(name, to); else next.delete(name)
      return next
    }, { replace: !leaves })

  // What you've typed, ticked and opened: the same from one view to the next, and found again on Back.
  const [typed, setTyped] = useKept('typed', '')
  const [only, setOnly] = useKept<Only[]>('only', [])
  const [open, setOpen] = useKept<string[]>('open', track ? [track] : [])
  const rows = useRef<HTMLDivElement>(null)
  const see = (v: View) => {
    const at = track ?? topic?.track_id
    if (v === 'list' && at && !open.includes(at)) setOpen([...open, at]) // the list opens where you are
    setTyped('')
    go({ view: v === views[0] ? null : v })
  }
  const pick = (id: string | null) => {
    if (id === (topic?.id ?? null)) return
    if (id && !chosen(g!.topics.find((t) => t.id === id)!, only)) setOnly([]) // it would be left out
    go({ topic: id })
  }

  // Hold the brain while it's the view: whole and free to turn, or in at the region asked for. From the moment the
  // page opens (not once its topics have loaded), so the brain comes straight here from the page before.
  const inBrain = view === 'brain' && !retry && !(graph.isError && !g)
  const hold = useEffectEvent(() => claimBrain({ framing: { mode: 'orbit', lobe: track ?? undefined } }))
  useLayoutEffect(() => (inBrain ? hold() : undefined), [inBrain])

  usePageKeys((e) => {
    if ((e.key !== 't' && e.key !== 'T') || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
    see(views[(views.indexOf(view) + 1) % views.length])
  })

  // A region of the brain or of the graph is somewhere you've gone into; in the list it's one of those you've opened.
  const inside = tracks.find((r) => r.id === track)
  useTitle(view === 'list' ? null : inside?.name, { up: view === views[0] ? '/map' : `/map?view=${view}` })

  if (graph.isLoading) return <Loading shape="full" label="Loading the map…" />
  if (!g) return <PageError error={graph.error} onRetry={() => graph.refetch()} />
  const added = g.topics.filter((t) => isNew(t)).length
  const onlyNew = only.includes('new')
  const here = inside?.id ?? null
  const region = (id: string | null) => {
    if (id) setOnly([])
    go({ track: id, topic: null }, true)
  }
  return (
    <div className={clsx('relative flex flex-col', inBrain ? 'h-full overflow-hidden' : 'min-h-full')}>
      {/* The same in all three, so nothing at the top moves as you go from one to another. Over the brain, the pointer
          passes between its parts. */}
      <div className={clsx('z-20 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-6 pt-6', inBrain ? 'pointer-events-none absolute inset-x-0 top-0' : 'relative')}>
        <div className="pointer-events-auto">
          <h1 className={PAGE_TITLE}>
            <DecodeTitle text="Map" />
          </h1>
          <p className="mt-1.5 font-mono text-xs text-muted">
            {/* (Regions are the brain's lobes: a track sharing one, such as interview technique, isn't another.) */}
            <span className="text-text">{g.topics.filter((t) => t.edge > 0).length}</span> of {g.topics.length} topics lit, in{' '}
            {g.tracks.filter((t) => !sharedRegion(t.id)).length} regions
          </p>
        </div>
        <div className="pointer-events-auto flex flex-wrap items-center gap-2">
          <FindTopic topics={g.topics} typed={typed} setTyped={setTyped} onPick={pick} rows={view === 'list' ? rows : undefined} />
          {inBrain && (
            // Below lg the brain's list of regions folds away: the same choice as a menu, so it never needs a click on it.
            <select
              aria-label="Region"
              value={here ?? ''}
              onChange={(e) => region(e.target.value || null)}
              className="field h-8 bg-bg/85 px-2 text-sm lg:hidden"
            >
              <option value="">All regions</option>
              {tracks.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.lit}/{r.topics.length})
                </option>
              ))}
            </select>
          )}
          {inBrain && added > 0 && (
            <button
              type="button"
              aria-pressed={onlyNew}
              onClick={() => {
                go({ topic: null })
                setOnly(onlyNew ? [] : ['new'])
              }}
              className={clsx(
                'inline-flex h-8 items-center gap-2 border px-2.5 text-compact transition-colors duration-150',
                onlyNew ? 'border-accent text-text' : 'border-border bg-bg/85 text-muted hover:text-text',
              )}
            >
              <Sparkles className="h-4 w-4" /> Recently added {added}
            </button>
          )}
          <Segmented label="Map view" size="sm" value={view} onChange={see} options={views.map((v) => ({ value: v, label: NAMES[v] }))} />
          <kbd className="max-sm:hidden">T</kbd>
        </div>
      </div>
      {retry && view === 'brain' && (
        <div className="px-6 pt-4">
          <ErrorBox error="The brain didn't load, so here's the graph." onRetry={retry} />
        </div>
      )}
      {inBrain ? (
        <BrainMap
          g={g}
          regions={tracks}
          track={here}
          onRegion={region}
          topic={topic?.id ?? null}
          onPick={pick}
          onlyNew={onlyNew}
          setOnlyNew={(on) => setOnly(on ? ['new'] : [])}
        />
      ) : view === 'list' ? (
        <TopicList
          tracks={tracks}
          open={open}
          setOpen={setOpen}
          topic={topic?.id ?? null}
          only={only}
          setOnly={setOnly}
          typed={typed}
          setTyped={setTyped}
          rows={rows}
        />
      ) : (
        <KnowledgeGraph
          g={g}
          scope={here ?? (show === 'mine' || show === 'all' ? show : 'next')}
          onScope={(to, id) => {
            const whole = to === 'next' || to === 'mine' || to === 'all'
            go({ track: whole ? null : to, show: whole && to !== 'next' ? to : null, topic: id })
          }}
          topic={topic?.id ?? null}
          onPick={pick}
          only={only}
          setOnly={setOnly}
          typed={typed}
        />
      )}
    </div>
  )
}
