import { useQuery } from '@tanstack/react-query'
import { Background, Controls, MarkerType, ReactFlow, type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, type GraphData, type GraphTopic } from '../api'
import { ChevronRight, Map as MapIcon, Search } from 'lucide-react'
import { ErrorBox, LevelDots, LIFT, Loading, PageHeader, ProgressBar, Segmented } from '../components/ui'
import { trackTone } from '../components/tones'

const STATE_STYLE: Record<GraphTopic['state'], string> = {
  done: 'border-good/50 bg-good-soft',
  frontier: 'border-accent bg-accent-soft',
  learning: 'border-warn/50 bg-warn-soft',
  ready: 'border-border bg-surface',
  locked: 'border-dashed border-border bg-transparent opacity-60',
}

const STATE_STRIPE: Record<GraphTopic['state'], string> = {
  done: 'border-l-good',
  frontier: 'border-l-accent animate-glow',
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
      <div className="mb-6">
        <Legend />
      </div>
      {view === 'tracks' ? <TracksView g={g} /> : <GraphView g={g} />}
    </div>
  )
}

/** Tracks of topic cards. With 200+ topics: a name filter, and tracks you can't reach yet folded
 * away (click a track's name to open or fold it). */
function TracksView({ g }: { g: GraphData }) {
  const [query, setQuery] = useState('')
  const [toggled, setToggled] = useState<Set<string>>(new Set())
  const q = query.trim().toLowerCase()
  const toggle = (id: string) => {
    const next = new Set(toggled)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setToggled(next)
  }
  const sections = g.tracks
    .map((track) => {
      const all = g.topics.filter((t) => t.track_id === track.id).sort((a, b) => a.order - b.order)
      const topics = q ? all.filter((t) => t.name.toLowerCase().includes(q)) : all
      return { track, all, topics }
    })
    .filter((x) => x.topics.length > 0)
  return (
    <div className="space-y-8">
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
      {sections.length === 0 && <p className="text-sm text-muted">No topic matches “{query}”.</p>}
      {sections.map(({ track, all, topics }) => {
        const done = all.filter((t) => t.state === 'done').length
        const reachable = all.some((t) => t.state !== 'locked')
        const open = q ? true : toggled.has(track.id) ? !reachable : reachable
        return (
          <section key={track.id}>
            <button
              type="button"
              onClick={() => toggle(track.id)}
              aria-expanded={open}
              className="group mb-3 flex w-full items-center justify-between gap-4 text-left"
            >
              <h2 className="flex min-w-0 items-center font-semibold">
                <ChevronRight
                  className={clsx('mr-1.5 h-4 w-4 shrink-0 text-muted transition-transform duration-200 ease-bounce', open && 'rotate-90')}
                />
                <span className={clsx('mr-2 h-2.5 w-2.5 shrink-0 rounded-full bg-tone ring-4 ring-tone/15', `tone-${trackTone(track.name)}`)} aria-hidden />
                <span className="truncate group-hover:text-accent">{track.name}</span>
                {!reachable && <span className="ml-2 shrink-0 text-xs font-normal text-muted">needs prerequisites</span>}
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
                    )}
                  >
                    <p className="truncate text-sm font-medium" title={t.name}>
                      {t.name}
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

const NODE_COLOURS: Record<GraphTopic['state'], { bg: string; border: string }> = {
  done: { bg: 'var(--good-soft)', border: 'var(--good)' },
  frontier: { bg: 'var(--accent-soft)', border: 'var(--accent)' },
  learning: { bg: 'var(--warn-soft)', border: 'var(--warn)' },
  ready: { bg: 'var(--surface)', border: 'var(--border)' },
  locked: { bg: 'var(--surface-2)', border: 'var(--border)' },
}

function GraphView({ g }: { g: GraphData }) {
  const navigate = useNavigate()
  const [track, setTrack] = useState<string>('all')
  const [selected, setSelected] = useState<string | null>(null)

  const { nodes, edges } = useMemo(() => {
    const byId = new Map(g.topics.map((t) => [t.id, t]))
    const prereqs = new Map<string, string[]>()
    for (const e of g.edges) prereqs.set(e.to, [...(prereqs.get(e.to) ?? []), e.from])
    // Visible set: the chosen track plus the direct prerequisites it pulls in from other tracks.
    let visible = new Set(g.topics.map((t) => t.id))
    if (track !== 'all') {
      const own = g.topics.filter((t) => t.track_id === track).map((t) => t.id)
      visible = new Set(own)
      for (const id of own) for (const p of prereqs.get(id) ?? []) visible.add(p)
    }
    // Longest-path depth gives a left-to-right layering of the DAG.
    const depth = new Map<string, number>()
    const depthOf = (id: string): number => {
      if (depth.has(id)) return depth.get(id)!
      const ps = (prereqs.get(id) ?? []).filter((p) => visible.has(p))
      const d = ps.length ? 1 + Math.max(...ps.map(depthOf)) : 0
      depth.set(id, d)
      return d
    }
    const trackOrder = new Map(g.tracks.map((t) => [t.id, t.order]))
    const columns = new Map<number, GraphTopic[]>()
    for (const id of visible) {
      const d = depthOf(id)
      columns.set(d, [...(columns.get(d) ?? []), byId.get(id)!])
    }
    const nodes: Node[] = []
    for (const [d, col] of columns) {
      col.sort((a, b) => (trackOrder.get(a.track_id)! - trackOrder.get(b.track_id)!) || a.order - b.order)
      col.forEach((t, i) => {
        const c = NODE_COLOURS[t.state]
        const faded = selected && selected !== t.id && !(prereqs.get(selected) ?? []).includes(t.id) &&
          !(prereqs.get(t.id) ?? []).includes(selected)
        nodes.push({
          id: t.id,
          position: { x: d * 250, y: i * 58 },
          data: { label: `${t.name}${t.edge ? `  ·  L${t.edge}` : ''}` },
          style: {
            background: c.bg,
            border: `1.5px ${t.state === 'locked' ? 'dashed' : 'solid'} ${c.border}`,
            color: 'var(--text)',
            fontSize: 12,
            width: 210,
            borderRadius: 8,
            padding: 6,
            opacity: faded ? 0.25 : 1,
          },
        })
      })
    }
    const edges: Edge[] = g.edges
      .filter((e) => visible.has(e.from) && visible.has(e.to))
      .map((e) => {
        const hot = selected === e.from || selected === e.to
        return {
          id: `${e.from}->${e.to}`,
          source: e.from,
          target: e.to,
          type: 'smoothstep',
          markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12 },
          style: { stroke: hot ? 'var(--accent)' : 'var(--border)', strokeWidth: hot ? 2 : 1 },
          zIndex: hot ? 1 : 0,
        }
      })
    return { nodes, edges }
  }, [g, track, selected])

  return (
    <div>
      <div className="mb-3 flex items-center gap-3 text-sm">
        <label className="text-muted">Track</label>
        <select
          value={track}
          onChange={(e) => {
            setTrack(e.target.value)
            setSelected(null)
          }}
          className="field px-3 py-1.5"
        >
          <option value="all">All tracks</option>
          {g.tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <span className="text-muted">Click a topic to highlight its links; double-click to open it.</span>
      </div>
      <div className="h-[calc(100vh-240px)] rounded-xl border border-border bg-surface">
        <ReactFlow
          key={track}
          nodes={nodes}
          edges={edges}
          colorMode="system"
          fitView
          fitViewOptions={{ padding: 0.1, minZoom: 0.35 }}
          minZoom={0.1}
          nodesDraggable={false}
          nodesConnectable={false}
          onNodeClick={(_, n) => setSelected(n.id === selected ? null : n.id)}
          onNodeDoubleClick={(_, n) => navigate(`/topic/${n.id}`)}
          onPaneClick={() => setSelected(null)}
        >
          <Background color="var(--border)" gap={24} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  )
}
