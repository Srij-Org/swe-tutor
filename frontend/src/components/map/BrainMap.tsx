// The Map in 3D: your brain, free to turn. Each topic is a mark in its track's lobe: a disc as hot as
// you remember it, ringed by how deep you've gone. Point at one to see its lines (its prerequisites and
// what it unlocks, as pulsing filaments); click it (or find it) to fly to it, with a card beside it that
// says where you stand. Topics not started show in the region you point at. Pointing at a region in the list
// lights that part of the brain; choosing it flies to its lobe and lists its topics. "Since last week" scrubs the
// brain back a week to show what you've lit since.
//
// The brain is BrainStage's, behind every page. MapPage holds it (claimBrain), so it takes the
// pointer and frames itself whole, and this drives it through the scene. Everything here is plain DOM
// over the canvas, so it works without the brain too (in tests).
import { useQuery } from '@tanstack/react-query'
import { typing, usePageKeys } from '../../focus'
import clsx from 'clsx'
import { Pause, Play } from 'lucide-react'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { api, isNew, type BrainData, type GraphData } from '../../api'
import { daysBefore, since, type BrainHistory } from '../../brain/replay'
import { useBrainFree, useBrainScene, useLightTheme } from '../../brain/stage'
import { useReplay } from '../../brain/useReplay'
import { Frame, HEAT_RAMP, LevelDots, ProgressBar } from '../ui'
import { useDoubleClick } from './doubleClick'
import { detailsOf, Glyph, TopicDetails, topicLinks, type TrackTopics } from './TopicDetails'

/** The topic card's width (w-96), and the gap kept between it and the brain. */
const CARD_PX = 384
const CARD_GAP = 48
/** How long to rest on a region in the list before the brain turns to it (sweeping down the list doesn't spin it). */
const TURN_AFTER_MS = 300

export function BrainMap({
  g,
  regions,
  track,
  onRegion,
  topic: selected,
  onPick,
  onlyNew,
  setOnlyNew,
}: {
  g: GraphData
  regions: TrackTopics[]
  /** The region (track) in view. */
  track: string | null
  onRegion: (id: string | null) => void
  /** The topic picked. */
  topic: string | null
  onPick: (id: string | null) => void
  /** Showing what was added lately. */
  onlyNew: boolean
  setOnlyNew: (on: boolean) => void
}) {
  const scene = useBrainScene()
  const free = useBrainFree()
  const light = useLightTheme() // Ash draws the brain as dust, without seams
  const navigate = useNavigate()
  const brain = useQuery({
    queryKey: ['brain'],
    queryFn: () => api.get<BrainData>('/brain'),
    staleTime: 60_000,
  })
  const history = useQuery({
    queryKey: ['brain-history'],
    queryFn: () => api.get<BrainHistory>('/brain/history'),
    staleTime: 60_000,
  })
  const links = useMemo(() => topicLinks(g), [g])
  const [hovered, setHovered] = useState<string | null>(null)
  const [pointed, setPointed] = useState<string | null>(null) // a region, in the list
  const root = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const tag = useRef<HTMLDivElement>(null)
  const regionsNav = useRef<HTMLElement>(null)
  const lead = useRef<SVGSVGElement>(null)

  const fresh = useMemo(() => g.topics.filter((t) => isNew(t)).sort((a, b) => (b.added_on ?? '').localeCompare(a.added_on ?? '')), [g])
  const region = regions.find((r) => r.id === track) ?? null

  // What's lit up: a picked topic's chain, else the region pointed at in the list, what was added recently, or the
  // region chosen; the rest dims.
  const aimed = regions.find((r) => r.id === pointed) ?? (onlyNew ? null : region)
  const focusIds = useMemo(
    () => (aimed ? new Set(aimed.topics.map((t) => t.id)) : onlyNew ? new Set(fresh.map((t) => t.id)) : null),
    [onlyNew, fresh, aimed],
  )
  // The lines are the picked topic's, or else those of the one you're pointing at (which dims nothing).
  const drawn = selected ?? hovered
  useEffect(() => {
    if (!scene) return
    const chain = scene.select(drawn)
    scene.focus(selected ? chain : focusIds)
  }, [scene, drawn, selected, focusIds])
  useEffect(
    () => () => {
      scene?.select(null)
      scene?.focus(null)
      scene?.reveal(null)
    },
    [scene],
  )

  // A region pointed at in the list: that part of the brain brightens and the rest goes dark. Rest there, and the whole
  // brain turns until it faces you.
  const whole = !track && !selected
  useEffect(() => {
    if (!scene || !pointed) return
    scene.spotlight(pointed)
    const turn = whole ? window.setTimeout(() => scene.turnTo(pointed), TURN_AFTER_MS) : 0
    return () => {
      window.clearTimeout(turn)
      scene.spotlight(null)
    }
  }, [scene, pointed, whole])

  // A region chosen after opening (the claim flew in to the first): fly round to it, or back out.
  const shownTrack = useRef(track)
  useEffect(() => {
    if (!scene || track === shownTrack.current) return
    shownTrack.current = track
    if (track) scene.flyToLobe(track)
    else scene.home()
  }, [scene, track])

  // A picked topic's card docks on the right, and the brain flies to the part of the window left
  // clear (right of the regions, left of the card), far enough out to show the topic's whole chain.
  const fly = useCallback(
    (id: string) => {
      const box = root.current!.getBoundingClientRect()
      const nav = regionsNav.current?.getBoundingClientRect()
      scene?.flyTo(id, {
        left: nav?.width ? nav.right - box.left + 16 : 0,
        right: Math.min(CARD_PX + CARD_GAP, box.width / 2),
      })
    },
    [scene],
  )
  useEffect(() => {
    if (free && selected) fly(selected)
  }, [free, selected, fly])
  const wasPicked = useRef(false)
  useEffect(() => {
    if (wasPicked.current && !selected) scene?.recentre()
    wasPicked.current = !!selected
  }, [scene, selected])
  // Esc steps back out: from a topic to its region (or the whole brain), then out of the region.
  const back = () => {
    if (selected) {
      onPick(null)
      if (track) scene?.flyToLobe(track)
      else scene?.home()
    } else if (onlyNew) setOnlyNew(false)
    else if (track) onRegion(null)
    else scene?.home()
  }
  usePageKeys((e) => {
    if (e.key === 'Escape' && !typing(e.target)) back()
  })

  // The brain under the pointer: a click picks a topic (a drag turns the brain), a double-click
  // opens it, and resting on one names it. Pointing at a region shows what isn't started in it. Picking
  // flies the brain to the topic, so what a double-click opens is what its first click picked (doubleClick.ts).
  const clicked = useDoubleClick((id) => navigate(`/topic/${id}`))
  const pickAt = useEffectEvent((e: MouseEvent) => {
    const id = scene!.pick(e.clientX, e.clientY)
    if (id) clicked(id, e)
    if (id && id === selected) fly(id) // (you'd turned away from it)
    else onPick(id)
  })
  useEffect(() => {
    if (!scene) return
    const el = scene.renderer.domElement
    let down: { x: number; y: number } | null = null
    const turned = (e: MouseEvent) => !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5
    const clear = () => {
      setHovered(null)
      scene.reveal(null)
    }
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY }
      el.style.cursor = 'grabbing'
    }
    const onUp = () => {
      el.style.cursor = ''
    }
    const onClick = (e: MouseEvent) => {
      if (e.detail < 2 && !turned(e)) pickAt(e)
    }
    const onMove = (e: PointerEvent) => {
      if (e.buttons) {
        if (turned(e)) clear() // (a hand that isn't quite still as it clicks changes nothing)
        return
      }
      scene.reveal(scene.regionAt(e.clientX, e.clientY))
      const id = scene.pick(e.clientX, e.clientY)
      setHovered(id)
      el.style.cursor = id ? 'pointer' : ''
      const r = root.current?.getBoundingClientRect()
      if (tag.current && r) tag.current.style.transform = `translate(${e.clientX - r.left + 14}px, ${e.clientY - r.top + 16}px)`
    }
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointerup', onUp)
    el.addEventListener('click', onClick)
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerleave', clear)
    return () => {
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('click', onClick)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerleave', clear)
      el.style.cursor = ''
    }
  }, [scene])

  // A ring round the picked ember and a leader across to its card, following it as the brain turns (faint
  // while it's out of sight).
  useLayoutEffect(() => {
    if (!scene || !selected) return
    const place = () => {
      const svg = lead.current
      const box = root.current?.getBoundingClientRect()
      const c = card.current?.getBoundingClientRect()
      const p = scene.screenOf(selected)
      if (!svg || !box || !c || !p) return
      const [line, ring] = svg.children
      const x = p.x - box.left
      const y = p.y - box.top
      const left = c.left - box.left
      const level = Math.max(c.top - box.top + 28, Math.min(y, c.bottom - box.top - 28))
      ring.setAttribute('cx', String(x))
      ring.setAttribute('cy', String(y))
      line.setAttribute('points', x + 15 < left - 24 ? `${x + 15},${y} ${left - 24},${level} ${left},${level}` : '')
      svg.style.opacity = p.front ? '1' : '0.25'
    }
    place()
    return scene.addFrameListener(place)
  }, [scene, selected])

  const shown = hovered ? links.byId.get(hovered) : undefined
  const heat = selected ? brain.data?.topics.find((t) => t.id === selected) : undefined
  const list = onlyNew ? { title: 'Recently added', topics: fresh } : region ? { title: region.name, topics: region.topics } : null

  return (
    <div ref={root} className="absolute inset-0">
      {/* Shade under the panels at the edges, so their text reads over the embers: more of it once you've gone in to a
          region or a topic, when the brain and its lines run on behind the list. */}
      <div aria-hidden className="absolute inset-y-0 left-0 w-80 bg-gradient-to-r from-bg/80 to-transparent max-lg:hidden" />
      <div
        aria-hidden
        className={clsx(
          'absolute inset-y-0 left-0 w-80 bg-gradient-to-r from-bg/90 from-70% to-transparent transition-opacity duration-500 max-lg:hidden',
          whole && 'opacity-0',
        )}
      />
      <div aria-hidden className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-bg/80 to-transparent" />
      {/* The region list and the legend share one column: the list takes what height is left and scrolls, so on a
          short window (or with many tracks) it never runs into the legend. */}
      <div className="pointer-events-none absolute top-28 bottom-6 left-6 flex w-56 flex-col gap-6 max-lg:hidden">
        <nav ref={regionsNav} aria-label="Regions" className="pointer-events-auto flex min-h-0 flex-col">
          <p className="eyebrow mb-2 text-muted">regions</p>
          <ul className="min-h-0 overflow-y-auto">
            {regions.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  aria-pressed={r.id === track}
                  onClick={() => onRegion(r.id === track ? null : r.id)}
                  onPointerEnter={() => setPointed(r.id)}
                  onPointerLeave={() => setPointed(null)}
                  onFocus={() => setPointed(r.id)}
                  onBlur={() => setPointed(null)}
                  className={clsx(
                    'flex w-full items-baseline justify-between gap-3 border-l py-1 pl-2.5 text-left text-compact transition-colors duration-150',
                    r.id === track ? 'border-accent text-text' : 'border-transparent text-muted hover:border-border-strong hover:text-text',
                  )}
                >
                  <span className="truncate">{r.name}</span>
                  <span className="font-mono text-xs tabular-nums">
                    {r.lit}/{r.topics.length}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <div className="pointer-events-auto mt-auto grid shrink-0 gap-1.5 font-mono text-xs text-muted">
          <div className="h-1 w-44" style={{ background: HEAT_RAMP }} />
          <div className="flex w-44 justify-between">
            <span>cold</span>
            <span>remembered</span>
          </div>
          <span className="mt-1 flex items-center gap-2">
            <DepthGlyph /> depth: a segment per level
          </span>
          <span className="flex items-center gap-2">
            <svg aria-hidden viewBox="-6 -6 12 12" className="h-3 w-3">
              <circle r="4.2" fill="none" stroke="var(--heat-3)" strokeWidth="1.1" />
            </svg>
            ready to start
          </span>
          <span className="flex items-center gap-2">
            <svg aria-hidden viewBox="-6 -6 12 12" className="h-3 w-3">
              <circle r="1.6" fill="var(--faint)" />
            </svg>
            not started: point to see
          </span>
          <span className="flex items-center gap-2">
            <svg aria-hidden viewBox="-6 -6 12 12" className="h-3 w-3">
              <path d="M-5 4 Q0 -6 5 4" fill="none" stroke="var(--heat-3)" strokeWidth="1" />
            </svg>
            lines: prerequisites
          </span>
          {!light && (
            <span className="mt-1 flex items-center gap-2">
              <svg aria-hidden viewBox="-6 -6 12 12" className="h-3 w-3">
                <path d="M-5 2 C-2 -3 1 4 5 -2" fill="none" stroke="var(--heat-3)" strokeWidth="1.3" />
              </svg>
              seams glow where you remember
            </span>
          )}
        </div>
      </div>

      {list && !selected && (
        <Frame className="pointer-events-auto absolute top-20 right-6 w-80 !p-0 max-lg:top-40">
          <div className="max-h-[calc(100vh-17rem)] overflow-y-auto overscroll-contain [scrollbar-color:var(--border-strong)_transparent] [scrollbar-width:thin] p-4">
            <p className="eyebrow text-muted">{onlyNew ? 'added in the last three weeks' : 'region'}</p>
            <h2 className="mt-1 font-semibold">{list.title}</h2>
            {region && !onlyNew && (
              <div className="mt-2 flex items-center gap-3 font-mono text-xs text-muted">
                <ProgressBar value={region.topics.length ? region.lit / region.topics.length : 0} className="flex-1" />
                <span className="tabular-nums">
                  {region.lit}/{region.topics.length} lit
                </span>
              </div>
            )}
            <ul className="mt-3 space-y-0.5 text-sm">
              {list.topics.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => onPick(t.id)}
                    className="flex w-full items-center gap-2 px-1 py-1 text-left transition-colors hover:bg-surface-2"
                  >
                    <Glyph state={t.state} className="h-3.5 w-3.5" />
                    <span className="min-w-0 flex-1 truncate">{t.name}</span>
                    <LevelDots edge={t.edge} target={t.target} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </Frame>
      )}

      {selected && links.byId.get(selected) && (
        <div ref={card} className="pointer-events-auto absolute top-20 right-6 z-10 w-96 max-w-[calc(100%-3rem)] max-lg:top-40">
          <Frame bracket="accent" className="bg-bg/90 !p-0">
            <div className="max-h-[calc(100vh-15rem)] overflow-y-auto overscroll-contain [scrollbar-color:var(--border-strong)_transparent] [scrollbar-width:thin] p-5">
              <TopicDetails
                {...detailsOf(g, links, selected)}
                onPick={onPick}
                onClose={() => onPick(null)}
                extra={
                  heat && heat.edge > 0 ? (
                    <p className="mt-2 font-mono text-xs text-muted">
                      recall {Math.round(heat.recall * 100)}%{heat.cooling && <span className="text-heat-4">, due for review</span>}
                    </p>
                  ) : null
                }
              />
            </div>
          </Frame>
        </div>
      )}

      {selected && (
        <svg ref={lead} aria-hidden className="pointer-events-none absolute inset-0 z-[5] h-full w-full transition-opacity duration-200">
          <polyline fill="none" stroke="var(--heat-4)" strokeOpacity={0.55} strokeWidth={1} />
          <circle r={15} fill="none" stroke="var(--heat-5)" strokeOpacity={0.85} strokeWidth={1} />
        </svg>
      )}

      <div
        ref={tag}
        aria-hidden
        className={clsx(
          'pointer-events-none absolute top-0 left-0 z-20 border border-border bg-bg/90 px-2 py-1 font-mono text-xs whitespace-nowrap transition-opacity duration-100',
          shown && hovered !== selected ? 'opacity-100' : 'opacity-0',
        )}
      >
        {shown?.name}{' '}
        <span className="text-muted">
          L{shown?.edge}/{shown?.target}
        </span>
      </div>

      {brain.data && history.data && <WeekScrub brain={brain.data} history={history.data} />}

      <dl className="absolute right-6 bottom-6 grid grid-cols-[auto_auto] gap-x-3 gap-y-0.5 font-mono text-xs text-muted max-lg:hidden">
        {[
          ['point', 'name and lines'],
          ['drag', 'turn'],
          ['scroll', 'zoom'],
          ['click', 'topic card'],
          ['double-click', 'open topic'],
          ['/', 'find'],
          ['t', 'graph and list'],
          ['esc', 'back out'],
        ].map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-right text-text/80">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** "Since last week": scrub (or play) the brain back through the last seven days. A topic glows at the
 * depth it had then, so what you've lit this week goes dark and comes back. */
export function WeekScrub({ brain, history }: { brain: BrainData; history: BrainHistory }) {
  const days = useMemo(() => Array.from({ length: 8 }, (_, i) => daysBefore(history.today, 7 - i)), [history.today])
  const { at, playing, play, stop, scrub } = useReplay(brain, history, days, 420)
  const week = useMemo(() => since(brain, history, days[0]), [brain, history, days])
  const label = (i: number) =>
    i === 7
      ? 'now'
      : new Date(`${days[i]}T12:00:00`).toLocaleDateString([], {
          weekday: 'short',
        })

  if (week.levels <= 0 && week.lit.length === 0)
    return <p className="absolute bottom-6 left-1/2 -translate-x-1/2 font-mono text-xs text-faint">nothing new lit in the last week</p>
  return (
    <div className="pointer-events-auto absolute bottom-6 left-1/2 w-[min(28rem,calc(100%-3rem))] -translate-x-1/2">
      <div className="flex items-baseline justify-between gap-4 font-mono text-xs text-muted">
        <span>since last week</span>
        <span>
          <span className="text-text">+{Math.max(0, week.levels)}</span> {week.levels === 1 ? 'level' : 'levels'},{' '}
          <span className="text-text">{week.lit.length}</span> newly lit
        </span>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <button
          type="button"
          onClick={playing ? stop : play}
          aria-label={playing ? 'Pause' : 'Play the week'}
          className="grid h-7 w-7 shrink-0 place-items-center border border-border bg-bg/85 text-muted transition-colors hover:border-border-strong hover:text-text"
        >
          {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <div className="flex-1">
          <input
            type="range"
            min={0}
            max={7}
            step={1}
            value={at}
            onChange={(e) => scrub(Number(e.target.value))}
            aria-label="Day"
            aria-valuetext={
              at === 7
                ? 'now'
                : `end of ${new Date(`${days[at]}T12:00:00`).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })}`
            }
            className="scrub w-full"
          />
          <div className="flex justify-between font-mono text-label text-muted">
            {days.map((d, i) => (
              <span key={d} className={clsx('w-6 text-center', i === at && 'text-text')}>
                {label(i)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

/** The legend's topic: a disc in its heat, ringed by five levels with three reached (as the brain draws it). */
function DepthGlyph() {
  const arc = (i: number) => {
    const turn = (t: number) => [Math.sin(t * 2 * Math.PI) * 4.4, -Math.cos(t * 2 * Math.PI) * 4.4].map((v) => v.toFixed(2)).join(' ')
    return `M ${turn(i / 5 + 0.025)} A 4.4 4.4 0 0 1 ${turn((i + 1) / 5 - 0.025)}`
  }
  return (
    <svg aria-hidden viewBox="-6 -6 12 12" className="h-3 w-3">
      {[0, 1, 2, 3, 4].map((i) => (
        <path key={i} d={arc(i)} fill="none" strokeWidth="1.2" stroke={i < 3 ? 'var(--heat-5)' : 'var(--border-strong)'} />
      ))}
      <circle r="2" fill="var(--heat-4)" />
    </svg>
  )
}
