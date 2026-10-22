// The knowledge map as a graph: where you are, what each topic needs and what it unlocks.
//
// Layout: ELK's layered algorithm (network-simplex layering, layer-sweep crossing reduction,
// orthogonal edge routing, fan-outs merged into trunks), computed once per track filter and
// cached; topic states only restyle it. Fewer crossings and continuous paths are what make a
// graph readable when tracing a path through it (Purchase, 1997; Ware et al., 2002).
// It opens on your frontier rather than the whole map (Shneiderman's overview first is only
// legible here at a zoom where nothing can be read), clicking a topic lights up everything it
// needs and everything it unlocks, and a side panel says what's missing and offers Study.

import { useMutation, useQuery } from '@tanstack/react-query'
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useStore,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import clsx from 'clsx'
import { ArrowRight, Check, CircleDashed, Lock, Maximize2, Play, Search, Target, X } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api'
import { api, type GraphData, type GraphTopic } from '../../api'
import { Button, LevelDots, LEVEL_NAMES } from '../ui'

const NODE_W = 224
const NODE_H = 60

type State = GraphTopic['state']
type Point = { x: number; y: number }
type Layout = { pos: Map<string, Point>; routes: Map<string, Point[]> }

const STATE_LABEL: Record<State, string> = {
  done: 'At target depth',
  learning: 'In progress',
  frontier: 'Ready to learn now',
  ready: 'Unlocked',
  locked: 'Needs prerequisites',
}

/** The topics shown, and "ghosts" (drawn faintly) for context: for a track, the prerequisites it
 * pulls in from other tracks; for "your progress" (the default), what your topics unlock next.
 * The whole map is about 5,000px square, readable only at a zoom where nothing can be read, so
 * the default is the part you're working in. */
function visibleTopics(g: GraphData, track: string): { ids: Set<string>; ghosts: Set<string> } {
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

async function layoutGraph(g: GraphData, track: string): Promise<Layout> {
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
function reach(start: string, next: Map<string, string[]>): Set<string> {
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

function animation(): number {
  const calm = document.documentElement.hasAttribute('data-calm') || window.matchMedia('(prefers-reduced-motion: reduce)').matches
  return calm ? 0 : 400 // viewport moves are JavaScript, so the CSS motion rules don't reach them
}

// ---------------------------------------------------------------- node

type Mark = 'self' | 'needs' | 'unlocks' | null
type NodeData = { topic: GraphTopic; track: string; ghost: boolean; mark: Mark; dim: boolean }

function Glyph({ state, className }: { state: State; className?: string }) {
  const c = clsx('shrink-0', className ?? 'h-4 w-4')
  if (state === 'done') return <Check className={clsx(c, 'rounded-full bg-good-soft p-0.5 text-good')} aria-hidden />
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

const BORDER: Record<State, string> = {
  done: 'border-good/40',
  learning: 'border-warn/45',
  frontier: 'border-accent ring-2 ring-accent/25',
  ready: 'border-border',
  locked: 'border-dashed border-border',
}

const zoomTier = (s: { transform: [number, number, number] }) =>
  s.transform[2] < 0.35 ? 'far' : s.transform[2] < 0.55 ? 'mid' : 'near'

const TopicNode = memo(function TopicNode({ data, selected }: NodeProps<Node<NodeData>>) {
  const { topic: t, track, ghost, mark, dim } = data
  const tier = useStore(zoomTier) // re-renders only when the tier changes, not on every zoom step
  const label = `${t.name}, ${STATE_LABEL[t.state].toLowerCase()}, depth ${t.edge} of ${t.target}`
  const handles = (
    <>
      <Handle type="target" position={Position.Left} className="opacity-0!" isConnectable={false} />
      <Handle type="source" position={Position.Right} className="opacity-0!" isConnectable={false} />
    </>
  )
  if (tier === 'far' && t.state !== 'frontier' && t.state !== 'learning' && !mark) {
    return (
      <div aria-label={label} title={t.name} className={clsx('h-[60px] w-[224px] rounded-xl transition-opacity', dim && 'opacity-15')}>
        {handles}
        <div
          className={clsx(
            'mt-[22px] h-4 rounded-full',
            t.state === 'done' ? 'bg-good/60' : t.state === 'locked' ? 'bg-border' : 'bg-muted/40',
          )}
        />
      </div>
    )
  }
  return (
    <div
      aria-label={label}
      title={t.name}
      className={clsx(
        'flex h-[60px] w-[224px] flex-col justify-center gap-1 rounded-xl border bg-surface px-3 transition-[opacity,box-shadow]',
        BORDER[t.state],
        ghost && 'border-dashed bg-transparent',
        selected && 'shadow-lift ring-2 ring-accent',
        mark === 'needs' && !selected && 'ring-2 ring-text/30',
        mark === 'unlocks' && !selected && 'ring-2 ring-accent/50',
        dim && 'opacity-15',
      )}
    >
      {handles}
      <div className="flex min-w-0 items-center gap-2">
        <Glyph state={t.state} />
        <span
          className={clsx(
            'min-w-0 text-[13px] leading-tight font-medium',
            tier === 'near' ? 'line-clamp-2' : 'truncate',
            t.state === 'locked' ? 'text-muted' : 'text-text',
          )}
        >
          {t.name}
        </span>
        {t.state === 'frontier' && tier === 'near' && (
          <span className="ml-auto shrink-0 rounded bg-accent-soft px-1.5 text-[10px] font-semibold text-accent">Next</span>
        )}
      </div>
      {tier === 'near' && (
        <div className="flex items-center justify-between gap-2 pl-6">
          <span className="truncate text-[10px] font-medium tracking-wide text-muted uppercase">{track}</span>
          <LevelDots edge={t.edge} target={t.target} />
        </div>
      )}
    </div>
  )
})

// ---------------------------------------------------------------- edge

type EdgeData = { points: Point[]; tone: 'calm' | 'needs' | 'unlocks' | 'unmet'; dim: boolean; level: number; label: boolean }

/** An orthogonal route with rounded corners. */
function roundedPath(points: Point[], radius = 8): string {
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

const STROKE: Record<EdgeData['tone'], string> = {
  calm: 'color-mix(in oklab, var(--border), var(--muted) 30%)',
  needs: 'color-mix(in oklab, var(--text) 70%, transparent)',
  unlocks: 'var(--accent)',
  unmet: 'var(--warn)',
}

const RoutedEdge = memo(function RoutedEdge({ id, data }: EdgeProps<Edge<EdgeData>>) {
  if (!data) return null
  const { points, tone, dim, level, label } = data
  const end = points[points.length - 1]
  return (
    <>
      <BaseEdge
        id={id}
        path={roundedPath(points)}
        style={{
          stroke: STROKE[tone],
          strokeWidth: tone === 'calm' ? 1 : 2,
          strokeDasharray: tone === 'unmet' ? '5 4' : undefined,
          opacity: dim ? 0.12 : 1,
        }}
      />
      {label && (
        <EdgeLabelRenderer>
          <span
            className={clsx(
              'pointer-events-none absolute rounded-full border bg-surface px-1.5 text-[10px] font-semibold',
              tone === 'unmet' ? 'border-warn/50 text-warn' : 'border-border text-muted',
            )}
            style={{ transform: `translate(-100%, -50%) translate(${end.x - 6}px, ${end.y - 12}px)` }}
          >
            L{level}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  )
})

const nodeTypes = { topic: TopicNode }
const edgeTypes = { routed: RoutedEdge }

// ---------------------------------------------------------------- the view

const STATES: State[] = ['frontier', 'learning', 'done', 'ready', 'locked']

export function KnowledgeGraph({ g }: { g: GraphData }) {
  return (
    <ReactFlowProvider>
      <Graph g={g} />
    </ReactFlowProvider>
  )
}

function Graph({ g }: { g: GraphData }) {
  const flow = useReactFlow()
  const navigate = useNavigate()
  const [track, setTrack] = useState('mine')
  const [selected, setSelected] = useState<string | null>(null)
  const [onlyStates, setOnlyStates] = useState<Set<State>>(new Set())
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const opened = useRef<string | null>(null)

  const byId = useMemo(() => new Map(g.topics.map((t) => [t.id, t])), [g])
  const trackName = useMemo(() => new Map(g.tracks.map((t) => [t.id, t.name])), [g])
  const { needs, unlocks } = useMemo(() => {
    const needs = new Map<string, string[]>()
    const unlocks = new Map<string, string[]>()
    for (const e of g.edges) {
      needs.set(e.to, [...(needs.get(e.to) ?? []), e.from])
      unlocks.set(e.from, [...(unlocks.get(e.from) ?? []), e.to])
    }
    return { needs, unlocks }
  }, [g])
  const { ids: visible, ghosts } = useMemo(() => visibleTopics(g, track), [g, track])
  // Dependency depth over the whole curriculum (not the drawn part), for ordering a path to unlock.
  const rank = useMemo(() => {
    const depth = new Map<string, number>()
    const of = (id: string): number => {
      if (!depth.has(id)) {
        depth.set(id, 0) // guards against a cycle in bad data
        depth.set(id, Math.max(0, ...(needs.get(id) ?? []).map((p) => of(p) + 1)))
      }
      return depth.get(id)!
    }
    for (const t of g.topics) of(t.id)
    return depth
  }, [g, needs])

  const layout = useQuery({
    queryKey: ['graph-layout', track, g.topics.length, g.edges.length],
    queryFn: () => layoutGraph(g, track),
    staleTime: Infinity,
  })

  const ancestors = useMemo(() => (selected ? reach(selected, needs) : new Set<string>()), [selected, needs])
  const descendants = useMemo(() => (selected ? reach(selected, unlocks) : new Set<string>()), [selected, unlocks])
  const q = query.trim().toLowerCase()
  const matches = useMemo(
    () => (q ? g.topics.filter((t) => visible.has(t.id) && t.name.toLowerCase().includes(q)).slice(0, 8) : []),
    [q, g, visible],
  )

  const nodes = useMemo<Node<NodeData>[]>(() => {
    if (!layout.data) return []
    return g.topics
      .filter((t) => visible.has(t.id))
      .map((t) => {
        const mark: Mark = !selected ? null : t.id === selected ? 'self' : ancestors.has(t.id) ? 'needs' : descendants.has(t.id) ? 'unlocks' : null
        const filteredOut = onlyStates.size > 0 && !onlyStates.has(t.state)
        const searchedOut = q.length > 0 && !t.name.toLowerCase().includes(q)
        return {
          id: t.id,
          type: 'topic',
          position: layout.data.pos.get(t.id) ?? { x: 0, y: 0 },
          width: NODE_W, // fixed size, so the minimap can draw it without waiting for a measurement
          height: NODE_H,
          selected: t.id === selected,
          data: {
            topic: t,
            track: trackName.get(t.track_id) ?? '',
            ghost: ghosts.has(t.id),
            mark,
            dim: (selected !== null && mark === null) || filteredOut || searchedOut,
          },
        }
      })
  }, [layout.data, g, visible, ghosts, selected, ancestors, descendants, onlyStates, q, trackName])

  const edges = useMemo<Edge<EdgeData>[]>(() => {
    if (!layout.data) return []
    return g.edges
      .filter((e) => visible.has(e.from) && visible.has(e.to))
      .map((e) => {
        const id = `${e.from}->${e.to}`
        const inNeeds = selected !== null && (e.to === selected || ancestors.has(e.to)) && (ancestors.has(e.from))
        const inUnlocks = selected !== null && (e.from === selected || descendants.has(e.from)) && descendants.has(e.to)
        const unmet = (byId.get(e.from)?.edge ?? 0) < e.level
        const tone: EdgeData['tone'] = inNeeds ? (unmet ? 'unmet' : 'needs') : inUnlocks ? 'unlocks' : 'calm'
        return {
          id,
          source: e.from,
          target: e.to,
          type: 'routed',
          zIndex: tone === 'calm' ? 0 : 1,
          data: {
            points: layout.data!.routes.get(id) ?? [],
            tone,
            dim: selected !== null && tone === 'calm',
            level: e.level,
            label: inNeeds && e.to === selected, // what this topic needs, at which depth
          },
        }
      })
  }, [layout.data, g, visible, selected, ancestors, descendants, byId])

  const fitFrontier = useCallback(async () => {
    const focus = g.topics.filter((t) => visible.has(t.id) && (t.state === 'frontier' || t.state === 'learning'))
    const around = new Set(focus.map((t) => t.id))
    for (const t of focus) for (const p of needs.get(t.id) ?? []) if (visible.has(p)) around.add(p)
    const targets = around.size ? [...around] : [...visible]
    await flow.fitView({ nodes: targets.map((id) => ({ id })), padding: 0.2, maxZoom: 1, duration: 0 })
    // Spread too wide to read at once: centre on the frontier topic you'd study next instead.
    const first = focus.find((t) => t.state === 'frontier') ?? focus[0]
    const at = first && layout.data?.pos.get(first.id)
    if (flow.getZoom() < 0.45 && at) {
      await flow.setCenter(at.x + NODE_W / 2, at.y + NODE_H / 2, { zoom: 0.8, duration: animation() })
    }
  }, [g, visible, needs, flow, layout.data])
  const fitAll = useCallback(() => flow.fitView({ padding: 0.05, duration: animation() }), [flow])
  const focusOn = useCallback(
    (id: string) => {
      setSelected(id)
      setQuery('')
      flow.fitView({ nodes: [{ id }], padding: 0.6, maxZoom: 1.1, duration: animation() })
    },
    [flow],
  )

  // Open on your frontier once the nodes are laid out and measured, and again when the track
  // filter changes (fitting before they're measured does nothing).
  const measured = useNodesInitialized()
  useEffect(() => {
    if (!layout.data || !measured || opened.current === track) return
    opened.current = track
    fitFrontier()
  }, [layout.data, measured, track, fitFrontier])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest('input, textarea, select')
      if (e.key === 'Escape') {
        if (typing) (e.target as HTMLElement).blur()
        setSelected(null)
        setQuery('')
        return
      }
      if (typing || e.metaKey || e.ctrlKey) return
      if (e.key === '/') {
        e.preventDefault()
        search.current?.focus()
      } else if (e.key === 'f') fitFrontier()
      else if (e.key === '0') fitAll()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fitFrontier, fitAll])

  const toggleState = (s: State) => {
    const next = new Set(onlyStates)
    if (next.has(s)) next.delete(s)
    else next.add(s)
    setOnlyStates(next)
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && matches[0] && focusOn(matches[0].id)}
            placeholder="Find a topic  /"
            aria-label="Find a topic on the graph"
            className="field w-56 py-1.5 pr-3 pl-8"
          />
          {matches.length > 0 && (
            <ul className="absolute z-20 mt-1 w-72 overflow-hidden rounded-lg border border-border bg-surface shadow-lift">
              {matches.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => focusOn(t.id)}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-surface-2"
                  >
                    <Glyph state={t.state} className="h-3.5 w-3.5" /> <span className="truncate">{t.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <select
          value={track}
          onChange={(e) => {
            setTrack(e.target.value)
            setSelected(null)
          }}
          className="field px-3 py-1.5"
          aria-label="Track"
        >
          <option value="mine">Your progress (and what's next)</option>
          <option value="all">All tracks</option>
          {g.tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Show only">
          {STATES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => toggleState(s)}
              aria-pressed={onlyStates.has(s)}
              className={clsx(
                'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
                onlyStates.has(s) ? 'border-accent bg-accent-soft text-text' : 'border-border text-muted hover:text-text',
              )}
            >
              <Glyph state={s} className="h-3.5 w-3.5" /> {STATE_LABEL[s]}
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-1">
          <Button size="sm" variant="ghost" onClick={fitFrontier} title="Zoom to what you're learning (F)">
            <Target className="h-4 w-4" /> Frontier
          </Button>
          <Button size="sm" variant="ghost" onClick={fitAll} title="The whole map (0)">
            <Maximize2 className="h-4 w-4" /> Whole map
          </Button>
        </div>
      </div>

      <div className="relative h-[calc(100vh-250px)] min-h-[480px] overflow-hidden rounded-xl border border-border bg-surface">
        {layout.isLoading && <p className="absolute inset-0 grid place-items-center text-sm text-muted">Laying out the map…</p>}
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          colorMode="system"
          minZoom={0.08}
          maxZoom={1.6}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          onNodeClick={(_, n) => setSelected(n.id === selected ? null : n.id)}
          onNodeDoubleClick={(_, n) => navigate(`/topic/${n.id}`)}
          onPaneClick={() => setSelected(null)}
          proOptions={{ hideAttribution: true }}
        >
          <MiniMap
            pannable
            zoomable
            className="rounded-lg! border! border-border! bg-surface-2!"
            maskColor="color-mix(in oklab, var(--bg) 65%, transparent)"
            maskStrokeColor="var(--hue-teal)"
            maskStrokeWidth={2}
            nodeColor={(n) => {
              const s = (n.data as NodeData).topic.state
              return s === 'done' ? 'var(--good)' : s === 'learning' ? 'var(--warn)' : s === 'frontier' ? 'var(--accent)' : 'var(--border)'
            }}
            nodeStrokeWidth={0}
          />
        </ReactFlow>
        {selected && byId.get(selected) && (
          <TopicPanel
            t={byId.get(selected)!}
            track={trackName.get(byId.get(selected)!.track_id) ?? ''}
            needs={(needs.get(selected) ?? []).map((id) => ({
              topic: byId.get(id)!,
              level: g.edges.find((e) => e.from === id && e.to === selected)!.level,
            }))}
            unlocks={(unlocks.get(selected) ?? []).map((id) => byId.get(id)!)}
            path={[...ancestors]
              .map((id) => byId.get(id)!)
              .filter((t) => t.state !== 'done')
              .sort((a, b) => rank.get(a.id)! - rank.get(b.id)! || a.order - b.order)}
            onPick={focusOn}
            onClose={() => setSelected(null)}
          />
        )}
      </div>
      <p className="mt-2 text-xs text-muted">
        Click a topic to light up what it needs and what it unlocks. <kbd>/</kbd> find · <kbd>F</kbd> frontier ·{' '}
        <kbd>0</kbd> whole map · <kbd>Esc</kbd> clear
      </p>
    </div>
  )
}

function TopicPanel({
  t,
  track,
  needs,
  unlocks,
  path,
  onPick,
  onClose,
}: {
  t: GraphTopic
  track: string
  needs: { topic: GraphTopic; level: number }[]
  unlocks: GraphTopic[]
  path: GraphTopic[]
  onPick: (id: string) => void
  onClose: () => void
}) {
  const navigate = useNavigate()
  const study = useMutation({
    mutationFn: () => api.post<{ session_id: number }>('/sessions/focus', { topic_id: t.id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const missing = needs.filter((n) => n.topic.edge < n.level)
  return (
    <aside className="absolute inset-y-0 right-0 z-10 flex w-[360px] max-w-full flex-col overflow-y-auto border-l border-border bg-surface p-5 shadow-lift">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold tracking-wider text-muted uppercase">{track}</p>
          <h3 className="mt-0.5 text-lg leading-snug font-semibold">{t.name}</h3>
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
      <div className="mt-4 flex gap-2">
        <Button variant="primary" size="sm" onClick={() => study.mutate()} loading={study.isPending} disabled={missing.length > 0}>
          <Play className="h-4 w-4" /> {t.edge >= t.target ? 'Go deeper' : t.edge ? `Study L${t.edge + 1}` : 'Start learning'}
        </Button>
        <Link to={`/topic/${t.id}`}>
          <Button size="sm">
            Open topic <ArrowRight className="h-4 w-4" />
          </Button>
        </Link>
      </div>

      {needs.length > 0 && (
        <section className="mt-5">
          <h4 className="text-xs font-semibold tracking-wide text-muted uppercase">Needs</h4>
          <ul className="mt-1.5 space-y-1 text-sm">
            {needs.map(({ topic, level }) => (
              <li key={topic.id}>
                <button type="button" onClick={() => onPick(topic.id)} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-surface-2">
                  {topic.edge >= level ? <Check className="h-4 w-4 text-good" /> : <X className="h-4 w-4 text-warn" />}
                  <span className="min-w-0 flex-1 truncate">{topic.name}</span>
                  <span className={clsx('text-xs tabular-nums', topic.edge >= level ? 'text-muted' : 'text-warn')}>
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
          <h4 className="text-xs font-semibold tracking-wide text-muted uppercase">Path to unlock it</h4>
          <ol className="mt-1.5 space-y-1 text-sm">
            {path.slice(0, 10).map((p, i) => (
              <li key={p.id}>
                <button type="button" onClick={() => onPick(p.id)} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-surface-2">
                  <span className="w-4 text-right text-xs text-muted tabular-nums">{i + 1}</span>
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
          <h4 className="text-xs font-semibold tracking-wide text-muted uppercase">Unlocks ({unlocks.length})</h4>
          <ul className="mt-1.5 space-y-1 text-sm">
            {unlocks.map((u) => (
              <li key={u.id}>
                <button type="button" onClick={() => onPick(u.id)} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-surface-2">
                  <Glyph state={u.state} className="h-3.5 w-3.5" /> <span className="truncate">{u.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  )
}
