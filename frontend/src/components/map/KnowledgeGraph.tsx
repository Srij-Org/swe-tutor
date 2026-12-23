// The knowledge map as a graph: what each topic needs, and what it unlocks.
//
// It opens on what's next: the best of the topics you're ready for, as many as the frame holds at full size, each with
// what it builds on. What you've started, one track and the whole map are a press away. Where everything goes, and where
// it's looked at from, is graphLayout.ts's; this draws it, and topic states only restyle it. Fewer crossings and
// continuous paths are what make a graph readable when tracing a path through it (Purchase, 1997; Ware et al., 2002):
// picking a topic lights up everything it needs and everything it unlocks, and its card says what's missing and offers
// Study.
//
// To the keyboard it's one thing: the arrows go from topic to topic, and Enter opens the one you're on.

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  BaseEdge,
  Handle,
  MiniMap,
  NodeToolbar,
  Position,
  ReactFlow,
  useStore,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react'
import clsx from 'clsx'
import { memo, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useNavigate } from 'react-router'
import { api, isNew, type GraphData, type GraphTopic } from '../../api'
import { motionAllowed } from '../../calm'
import { typing, usePageKeys } from '../../focus'
import { plural } from '../../text'
import { isLight } from '../../theme'
import { ErrorBox, LevelDots, Segmented } from '../ui'
import { useDoubleClick } from './doubleClick'
import { chosen, matching, OnlyChips, type Only } from './Find'
import {
  ARROWS, CLOSE, curve, fitAll, inSight, layoutNext, layoutScope, neighbour, NODE_H, NODE_W, openingView, reach, READABLE, visibleTopics,
  type Arrow, type Drawn, type Point, type Size,
} from './graphLayout'
import { MapBackdrop } from './MapBackdrop'
import { detailsOf, Glyph, STATE_LABEL, TopicDetails, topicLinks } from './TopicDetails'

type State = GraphTopic['state']

/** Moving to a topic: long enough to see where it is on the map, slowing as it arrives. (In JavaScript, so the CSS
 * motion rules don't reach it.) */
const glide = () => ({ duration: motionAllowed() ? 700 : 0, ease: (t: number) => 1 - (1 - t) ** 4 })
/** The card's width (w-90): what it covers of the frame. */
const CARD = 360

/** How much is drawn of a topic at this zoom: all of it; its name alone, larger, to be read from farther off; or its
 * colour. (It re-renders only as this changes, not on every step of a zoom.) */
const useTier = () => useStore((s) => (s.transform[2] >= CLOSE - 0.01 ? 'near' : s.transform[2] >= READABLE - 0.01 ? 'mid' : 'far'))

// ---------------------------------------------------------------- a topic

type Mark = 'self' | 'needs' | 'unlocks' | null
type TopicNode = Node<{ topic: GraphTopic; track: string; ghost: boolean; mark: Mark; dim: boolean }>

const LOOK: Record<State, { border: string; fill: string }> = {
  done: { border: 'border-good/50', fill: 'bg-good/50' },
  learning: { border: 'border-warn/55', fill: 'bg-warn/65' },
  frontier: { border: 'border-accent', fill: 'bg-accent/80' },
  ready: { border: 'border-border-strong', fill: 'bg-muted/40' },
  locked: { border: 'border-dashed border-border-strong', fill: 'bg-border-strong/70' },
}
const idOf = (topic: string) => `map-topic-${topic}`

const TopicBox = memo(function TopicBox({ data }: NodeProps<TopicNode>) {
  const { topic: t, track, ghost, mark, dim } = data
  const tier = useTier()
  const [over, setOver] = useState(false)
  return (
    <>
      <Handle type="target" position={Position.Left} className="opacity-0!" isConnectable={false} />
      <Handle type="source" position={Position.Right} className="opacity-0!" isConnectable={false} />
      <div
        id={idOf(t.id)}
        role="link"
        aria-label={`${t.name}, ${STATE_LABEL[t.state].toLowerCase()}, level ${t.edge} of ${t.target}`}
        onMouseEnter={() => setOver(true)}
        onMouseLeave={() => setOver(false)}
        className={clsx(
          'flex h-16 w-56 flex-col justify-center rounded-xl transition-opacity',
          tier === 'far' ? LOOK[t.state].fill : ['border bg-surface', LOOK[t.state].border],
          tier === 'near' && 'gap-0.5 px-3',
          tier === 'mid' && 'px-2.5',
          t.state === 'frontier' && !ghost && tier !== 'far' && 'ring-2 ring-accent/25',
          mark === 'self' && (tier === 'far' ? 'ring-8 ring-text' : 'shadow-lift ring-3 ring-accent'),
          mark === 'needs' && (tier === 'far' ? 'ring-4 ring-text/60' : 'ring-2 ring-text/40'),
          mark === 'unlocks' && (tier === 'far' ? 'ring-4 ring-accent' : 'ring-2 ring-accent/60'),
          dim && 'opacity-25',
        )}
      >
        {tier === 'mid' && (
          <span className={clsx('line-clamp-2 text-xl leading-tight font-medium', ghost || t.state === 'locked' ? 'text-muted' : 'text-text')}>{t.name}</span>
        )}
        {tier === 'near' && (
          <>
            <span className="flex min-w-0 items-center gap-2">
              <Glyph state={t.state} />
              <span className={clsx('line-clamp-2 min-w-0 text-sm leading-tight font-medium', ghost || t.state === 'locked' ? 'text-muted' : 'text-text')}>{t.name}</span>
              {isNew(t) && <span className="ml-auto shrink-0 bg-accent-soft px-1.5 text-xs font-medium text-accent">New</span>}
            </span>
            <span className="flex items-center justify-between gap-2 pl-6">
              <span className="truncate text-xs text-muted">{track}</span>
              <LevelDots edge={t.edge} target={t.target} />
            </span>
          </>
        )}
      </div>
      {/* Too small to read from here: its name, at the size of the rest of the page. */}
      {tier === 'far' && (over || mark === 'self') && (
        <NodeToolbar isVisible offset={8} className="pointer-events-none border border-border bg-bg/90 px-2 py-1 text-sm whitespace-nowrap">
          {t.name}
        </NodeToolbar>
      )}
    </>
  )
})

// ---------------------------------------------------------------- a link

type LinkEdge = Edge<{
  points: Point[]
  /** On the path to (or from) the topic you're pointing at or picked: it draws in, once. */
  lit: boolean
  /** Asks for a level you haven't got to, on the path to the topic picked: this is what's in the way of it. */
  unmet: boolean
  dim: boolean
}>

/** A lit link is as easy to see from far off as from near. */
const LIT_WIDTH = { near: 2, mid: 3, far: 7 }

const LinkLine = memo(function LinkLine({ id, data }: EdgeProps<LinkEdge>) {
  const tier = useTier()
  if (!data) return null
  const { points, lit, unmet, dim } = data
  const path = curve(points)
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        interactionWidth={0}
        style={{
          stroke: unmet ? 'var(--warn)' : 'color-mix(in oklab, var(--border), var(--muted) 30%)',
          strokeWidth: unmet ? LIT_WIDTH[tier] : 1.25,
          strokeDasharray: unmet ? `${LIT_WIDTH[tier] * 3} ${LIT_WIDTH[tier] * 2}` : undefined,
          opacity: dim ? 0.2 : 1,
        }}
      />
      {lit && !unmet && <path d={path} pathLength={1} className="path-lit" fill="none" stroke="var(--accent-2)" strokeWidth={LIT_WIDTH[tier]} strokeLinecap="round" />}
    </>
  )
})

const nodeTypes = { topic: TopicBox }
const edgeTypes = { link: LinkLine }

/** Where you are, on a layout that runs past the frame. */
function Overview({ size }: { size: Size }) {
  const past = useStore((s) => size.w * s.transform[2] > s.width + 1 || size.h * s.transform[2] > s.height + 1)
  if (!past) return null
  return (
    <MiniMap
      pannable
      zoomable
      position="bottom-left"
      ariaLabel="Where this is on the map"
      className="border! border-border! bg-surface-2!"
      maskColor="color-mix(in oklab, var(--bg) 65%, transparent)"
      maskStrokeColor="var(--accent)"
      maskStrokeWidth={2}
      nodeColor={(n) => {
        const { state } = (n as TopicNode).data.topic
        return state === 'done' ? 'var(--good)' : state === 'learning' ? 'var(--warn)' : state === 'frontier' ? 'var(--accent)' : 'var(--border-strong)'
      }}
      nodeStrokeWidth={0}
    />
  )
}

// ---------------------------------------------------------------- the graph

const sizeOf = (el: HTMLElement): Size => ({ w: el.clientWidth || 1200, h: el.clientHeight || 640 }) // (tests draw nothing: it has none)

/** The room there is for topics: measured as the graph opens, and again when the window has stopped changing. (Not when
 * only the frame has, as when the chips above it wrap: another layout could unwrap them, and so on round.) */
function useRoom(box: RefObject<HTMLElement | null>): Size | null {
  const [room, setRoom] = useState<Size | null>(null)
  useLayoutEffect(() => {
    let still = 0
    const measure = () => setRoom(sizeOf(box.current!))
    const onResize = () => {
      window.clearTimeout(still)
      still = window.setTimeout(measure, 200)
    }
    measure()
    window.addEventListener('resize', onResize)
    return () => {
      window.clearTimeout(still)
      window.removeEventListener('resize', onResize)
    }
  }, [box])
  return room
}

export function KnowledgeGraph({ g, scope: asked, onScope, topic, onPick, only, setOnly, typed }: {
  g: GraphData
  /** What it shows: what's `next`, what you've started (`mine`), a track, or `all` of it. */
  scope: string
  /** Asks for another part of the map, with this topic picked. */
  onScope: (scope: string, topic: string | null) => void
  /** The topic picked. */
  topic: string | null
  onPick: (id: string | null) => void
  only: Only[]
  setOnly: (only: Only[]) => void
  /** What's typed in the field at the top: the rest fades as you type. */
  typed: string
}) {
  const navigate = useNavigate()
  const root = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const room = useRoom(box)
  const [flow, setFlow] = useState<ReactFlowInstance<TopicNode, LinkEdge> | null>(null) // (null until it can be looked round)
  const links = useMemo(() => topicLinks(g), [g])
  const { byId, trackName, needs, unlocks } = links

  // What's next, as Today lists it, the best first; in the curriculum's order if that can't be had. With nothing to
  // start, what you have started; or with none of that either, everything.
  const ranked = useQuery({
    queryKey: ['frontier'],
    queryFn: () => api.get<{ topics: string[] }>('/frontier'),
    enabled: asked === 'next',
    staleTime: 10_000,
  })
  const ready = useMemo(() => {
    const can = new Set(g.topics.filter((t) => t.state === 'frontier').map((t) => t.id))
    return [...new Set([...(ranked.data?.topics.filter((id) => can.has(id)) ?? []), ...can])]
  }, [g, ranked.data])
  const known = asked !== 'next' || !ranked.isPending
  const scope = asked !== 'next' || ready.length ? asked : visibleTopics(g, 'mine').ids.size ? 'mine' : 'all'

  const which = useMemo(() => (scope === 'next' ? ready : [...visibleTopics(g, scope).ids]).join(' '), [g, scope, ready])
  const layout = useQuery({
    queryKey: ['map-layout', scope, which, g.edges.length, scope === 'next' && room],
    queryFn: () => (scope === 'next' ? layoutNext(g, ready, room!) : layoutScope(g, scope)),
    enabled: !!room && known,
    staleTime: Infinity,
    placeholderData: keepPreviousData, // the last one stays up while the next is worked out
  })
  const drawn = layout.data

  // How it's looked at. A new layout opens on what comes first (or whole, for the whole map); picking a topic glides no
  // farther than brings it into sight, clear of its card. One you clicked, or went to with the arrows, is in sight as
  // it is; one you found by name, or from a card, comes near enough to read.
  const kept = useRef<string | null>(null)
  const opening = (d: Drawn) => {
    const f = sizeOf(box.current!)
    const comeFirst = [...ready, ...g.topics.filter((t) => t.state === 'learning').map((t) => t.id)]
    const view = scope === 'all' ? fitAll(d, f) : openingView(d, f, comeFirst)
    const at = topic && d.pos.get(topic)
    return at ? inSight(at, view, f, CARD, scope === 'all' ? 0 : READABLE) : view
  }
  const open = useEffectEvent((to: ReactFlowInstance<TopicNode, LinkEdge>, d: Drawn) => void to.setViewport(opening(d)))
  useLayoutEffect(() => {
    if (flow && drawn) open(flow, drawn)
  }, [flow, drawn, room])
  const before = useRef(topic) // (one it opens with is in sight already)
  const look = useEffectEvent((id: string | null) => {
    if (!id || id === before.current) return
    if (document.activeElement === document.body) root.current?.focus({ preventScroll: true }) // (from the field at the top)
    const at = drawn?.pos.get(id)
    if (flow && at) void flow.setViewport(inSight(at, flow.getViewport(), sizeOf(box.current!), CARD, kept.current === id ? 0 : CLOSE), glide())
    kept.current = null
  })
  useEffect(() => {
    look(topic)
    before.current = topic
  }, [topic])
  // One that isn't in what's shown: its track is shown instead.
  const elsewhere = !!topic && !!drawn && !layout.isPlaceholderData && !drawn.ids.has(topic)
  const follow = useEffectEvent(() => onScope(byId.get(topic!)!.track_id, topic))
  useEffect(() => {
    if (elsewhere) follow()
  }, [elsewhere])

  /** Shows part of the map, or goes back to where it opened if that's showing. The whole of it keeps the topic picked. */
  const show = (to: string) => {
    if (to !== scope) onScope(to, to === 'all' ? topic : null)
    else if (flow && drawn) void flow.setViewport(opening(drawn), glide())
  }
  const pick = (id: string | null) => {
    kept.current = id
    onPick(id)
  }
  const close = () => {
    onPick(null)
    root.current?.focus({ preventScroll: true })
  }
  const openTopic = (id: string) => navigate(`/topic/${id}`)
  const clicked = useDoubleClick(openTopic)

  // ---------------------------------------------------------------- keys

  /** Goes from the topic picked to the next that way; the first time, to the one that comes first. */
  const move = (key: Arrow) => {
    if (!drawn) return
    const at = topic && drawn.pos.has(topic) ? topic : null
    pick(at ? neighbour(key, at, drawn, links) : ([...ready, ...drawn.pos.keys()].find((id) => drawn.pos.has(id)) ?? null))
  }
  const modified = (e: KeyboardEvent | globalThis.KeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey || e.shiftKey
  const travel = (e: KeyboardEvent | globalThis.KeyboardEvent) => {
    if (modified(e)) return
    if (ARROWS.includes(e.key as Arrow)) move(e.key as Arrow)
    else if (e.key === 'Enter' && topic && !e.repeat) openTopic(topic)
    else return
    root.current?.focus({ preventScroll: true })
    e.preventDefault()
  }
  usePageKeys((e) => {
    if (typing(e.target) || modified(e)) return
    if (e.key === 'Escape') return topic ? close() : setOnly([])
    if (e.key === 'f') return show('next')
    if (e.key === '0') return show('all')
    if (e.target === document.body || (e.target as Element).id === 'content') travel(e) // nothing else has the keyboard
  })

  // ---------------------------------------------------------------- what's drawn

  // Pointing at a topic lights its paths once the pointer rests on it (sweeping across the map shouldn't flicker every
  // path it passes).
  const [hovered, setHovered] = useState<string | null>(null)
  const resting = useRef(0)
  const point = useCallback((id: string | null) => {
    window.clearTimeout(resting.current)
    if (id === null) setHovered(null)
    else resting.current = window.setTimeout(() => setHovered(id), 140)
  }, [])
  useEffect(() => () => window.clearTimeout(resting.current), [])

  const picked = topic && drawn?.ids.has(topic) ? topic : null
  const nodes = useMemo<TopicNode[]>(() => {
    if (!drawn) return []
    const before = picked ? reach(picked, needs) : null
    const after = picked ? reach(picked, unlocks) : null
    const found = typed.trim() ? new Set(matching(g.topics, typed)) : null
    return g.topics.filter((t) => drawn.pos.has(t.id)).map((t) => {
      const mark: Mark = t.id === picked ? 'self' : before?.has(t.id) ? 'needs' : after?.has(t.id) ? 'unlocks' : null
      return {
        id: t.id,
        type: 'topic',
        position: drawn.pos.get(t.id)!,
        // Every node is one size. React Flow measures them too, but says so only through onNodesChange, which this graph
        // doesn't use: untold, it doesn't draw them.
        width: NODE_W,
        height: NODE_H,
        measured: { width: NODE_W, height: NODE_H },
        domAttributes: { 'aria-roledescription': undefined }, // (it says "node")
        data: {
          topic: t,
          track: trackName.get(t.track_id) ?? '',
          ghost: drawn.ghosts.has(t.id),
          mark,
          dim: (!!picked && !mark) || !chosen(t, only) || (!!found && !found.has(t)),
        },
      }
    })
  }, [drawn, g, picked, needs, unlocks, only, typed, trackName])

  const lit = picked ?? hovered // the topic whose paths draw in
  const edges = useMemo<LinkEdge[]>(() => {
    if (!drawn) return []
    const upTo = lit ? reach(lit, needs).add(lit) : null
    const from = lit ? reach(lit, unlocks).add(lit) : null
    return g.edges.filter((e) => drawn.routes.has(`${e.from}->${e.to}`)).map((e) => {
      const id = `${e.from}->${e.to}`
      const need = !!upTo?.has(e.to) && upTo.has(e.from)
      const onPath = need || (!!from?.has(e.from) && from.has(e.to))
      return {
        id,
        source: e.from,
        target: e.to,
        type: 'link',
        zIndex: onPath ? 1 : 0,
        domAttributes: { 'aria-hidden': true }, // (a card says what its topic needs and unlocks)
        data: {
          points: drawn.routes.get(id)!,
          lit: onPath,
          unmet: !!picked && need && byId.get(e.from)!.edge < e.level,
          dim: !!picked && !onPath,
        },
      }
    })
  }, [drawn, g, picked, lit, needs, unlocks, byId])

  const shown = drawn ? g.topics.filter((t) => drawn.ids.has(t.id)) : []
  const track = trackName.get(scope)
  const says =
    !drawn || layout.isPlaceholderData ? '' :
    scope === 'next' ? `${drawn.count < ready.length ? `The best ${drawn.count} of ${plural(ready.length, 'topic')}` : plural(ready.length, 'topic')} ready to start, with what each builds on.` :
    scope === 'mine' ? (shown.length ? `The ${plural(shown.length, 'topic')} you've started.` : '') :
    scope === 'all' ? `All ${plural(shown.length, 'topic')}.` :
    `${track}${drawn.ghosts.size ? ', with what it builds on from other tracks' : ''}.`

  return (
    <div className="flex flex-1 flex-col px-6 pt-4 pb-3">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Segmented
          label="Show"
          size="sm"
          value={track ? null : scope}
          onChange={(to) => show(to!)}
          options={[
            { value: 'next', label: "What's next" },
            { value: 'mine', label: 'Started' },
            { value: 'all', label: 'Whole map' },
          ]}
        />
        <select value={track ? scope : ''} onChange={(e) => show(e.target.value || 'next')} aria-label="Track" className="field h-8 max-w-64 px-2 text-sm">
          <option value="">One track…</option>
          {g.tracks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <OnlyChips topics={shown} only={only} setOnly={setOnly} />
      </div>

      <div
        ref={box}
        className="relative min-h-96 flex-1 overflow-hidden rounded-2xl border border-border bg-bg shadow-card has-[[role=application]:focus-visible]:ring-2 has-[[role=application]:focus-visible]:ring-accent"
      >
        <MapBackdrop />
        {layout.error || (drawn && !shown.length) || !drawn ? (
          <div className="absolute inset-0 z-10 grid place-items-center p-6 text-sm text-muted">
            {layout.error ? <ErrorBox error={layout.error} onRetry={() => layout.refetch()} /> : drawn ? "You haven't started a topic yet." : 'Laying out the map…'}
          </div>
        ) : null}
        <div className="absolute inset-0">
          <ReactFlow
            ref={root}
            tabIndex={0}
            aria-label="Topics, and what each needs"
            aria-describedby="map-keys"
            aria-activedescendant={picked ? idOf(picked) : undefined}
            onKeyDown={(e) => e.target === e.currentTarget && travel(e)}
            className="outline-none"
            nodes={flow ? nodes : []}
            edges={flow ? edges : []}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onInit={setFlow}
            colorMode={isLight() ? 'light' : 'dark'}
            style={{ background: 'transparent' }}
            minZoom={0.08}
            maxZoom={1.6}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            disableKeyboardA11y
            zoomOnDoubleClick={false}
            onNodeClick={(e, n) => {
              clicked(n.id, e)
              pick(n.id === topic ? null : n.id)
            }}
            onNodeMouseEnter={(_, n) => point(n.id)}
            onNodeMouseLeave={() => point(null)}
            onPaneClick={() => onPick(null)}
            proOptions={{ hideAttribution: true }}
          >
            {drawn && <Overview size={drawn.size} />}
          </ReactFlow>
        </div>
        {picked && (
          <aside aria-label={byId.get(picked)!.name} className="absolute inset-y-0 right-0 z-10 w-90 max-w-full overflow-y-auto border-l border-border bg-surface p-5">
            <TopicDetails {...detailsOf(g, links, picked)} onPick={onPick} onClose={close} />
          </aside>
        )}
      </div>
      <div className="mt-2 flex flex-wrap justify-between gap-x-6 gap-y-1 text-xs text-muted">
        <p>{says}</p>
        <p id="map-keys">
          <kbd>↑↓←→</kbd> move · <kbd>↵</kbd> or double-click to open · <kbd>F</kbd> what's next · <kbd>0</kbd> whole map · <kbd>Esc</kbd> clear
        </p>
      </div>
    </div>
  )
}
