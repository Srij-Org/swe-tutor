// The part of a page's first screen that the brain has to itself (Today and Progress, from `lg` up), with what the page
// says about it underneath. BrainStage draws the brain, behind the page, to fill the box measured here. Given the
// brain's data (Today), it also says what's there: three labels stand under the brain, each a link to its track on the
// Map with a line up to what it's about, and pointing at a region names it and shows what isn't started in it.
import clsx from 'clsx'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { BrainData, Today } from '../api'
import { calloutSlots, pickCallouts, type Callout } from './callouts'
import { SIDE_SHAPE } from './framing'
import { faceLabels, giveRoom, useBrainRest, useBrainRoom, useBrainScene } from './stage'

/** Each label's colour, from the heat ramp: what's hot, what's cooling (as far down it as can be read), what's next (the
 * accent). */
const TONE: Record<Callout['kind'], string> = { hot: 'var(--heat-4)', cooling: 'var(--heat-3)', next: 'var(--accent)' }
/** The ring at the end of a label's line, round its topic's mark; and how far under the brain the labels stand (mt-6). */
const RING = 12
const BELOW = 24

export function BrainRoom({ brain, today, children }: { brain?: BrainData; today?: Pick<Today, 'frontier'>; children?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => (box.current ? giveRoom(box.current) : undefined), [])
  return (
    <div className="hidden lg:flex lg:h-[calc(100dvh-7.5rem)] lg:min-h-96 lg:flex-col">
      <div className="-mr-4 -ml-6 flex min-h-0 flex-1 flex-col justify-center">
        <div ref={box} className="relative min-h-0 w-full" style={{ aspectRatio: SIDE_SHAPE }}>
          {brain && <RegionName brain={brain} />}
        </div>
        {/* (Its height is kept before there's anything to say, so the brain doesn't move when there is.) */}
        <div className="relative mt-6 min-h-18 shrink-0">{brain && <Labels brain={brain} today={today} />}</div>
      </div>
      <div className="mt-6 min-h-40 shrink-0">{children}</div>
    </div>
  )
}

/** The labels under the brain, numbered from left to right: side by side under what each is about, with a line up to
 * it (dashed, to the brain's edge, when that is on the far side), or, where there isn't the width, in rows, each with
 * its number beside its topic if that can be seen. */
function Labels({ brain, today }: { brain: BrainData; today?: Pick<Today, 'frontier'> }) {
  const scene = useBrainScene()
  const rest = useBrainRest()
  const room = useBrainRoom()
  const callouts = useMemo(() => pickCallouts(brain, today), [brain, today])
  useLayoutEffect(() => {
    if (scene) faceLabels(callouts)
  }, [scene, callouts])
  // Worked out from where the brain comes to rest, so they stand still while it moves.
  const placed = useMemo(() => {
    if (!scene || !rest || !room) return null
    const all = callouts.flatMap((callout) => {
      const lead = scene.lead(callout.topics)
      return lead ? [{ callout, lead, x: lead.x - room.left, y: lead.y - room.top }] : []
    })
    const slots = calloutSlots(all, room.right - room.left, room.bottom - room.top + BELOW)
    const order = slots?.order ?? all.map((_, i) => i).sort((a, b) => all[a].x - all[b].x)
    return { across: slots && slots.slot, labels: order.map((i) => ({ ...all[i], left: slots?.xs[i] ?? 0 })) }
  }, [scene, rest, room, callouts])

  // The lines follow the brain as it moves (fainter while a topic is turned away), and let go of it as the page is
  // scrolled up over it.
  const lines = useRef<SVGSVGElement>(null)
  useLayoutEffect(() => {
    const svg = lines.current
    if (!scene || !placed || !svg || !room) return
    const main = svg.closest('main')
    const follow = () => {
      const at = svg.getBoundingClientRect()
      svg.style.opacity = main && main.scrollTop > BELOW ? '0' : ''
      placed.labels.forEach(({ lead, left }, i) => {
        const { x: onX, y: onY, front } = lead.now()
        const [x, y] = [onX - at.left, onY - at.top]
        const [line, ring, number] = svg.children[i].children
        // From the ring's edge down to the label's own.
        const [endX, endY] = [left + 0.5, -4]
        const short = lead.topic ? RING / Math.max(RING, Math.hypot(endX - x, endY - y)) : 0
        line.setAttribute('x1', String(x + (endX - x) * short))
        line.setAttribute('y1', String(y + (endY - y) * short))
        line.setAttribute('x2', String(endX))
        line.setAttribute('y2', String(endY))
        ring.setAttribute('cx', String(x))
        ring.setAttribute('cy', String(y))
        const inside = onX + 40 < room.right // (else on its other side, or it would run into the page's column)
        number.setAttribute('x', String(x + (inside ? RING + 5 : -RING - 5)))
        number.setAttribute('y', String(y + 4))
        number.setAttribute('text-anchor', inside ? 'start' : 'end')
        ;(svg.children[i] as SVGGElement).style.opacity = front ? '1' : '0.25'
      })
    }
    follow()
    return scene.addFrameListener(follow)
  }, [scene, placed, room])

  if (!placed) return null
  const { across, labels } = placed
  return (
    <>
      <svg ref={lines} aria-hidden className="pointer-events-none absolute top-0 left-0 h-px w-px animate-lead-in overflow-visible transition-opacity duration-300">
        {labels.map(({ callout, lead }, i) => (
          <g key={callout.kind} style={{ color: TONE[callout.kind] }} className="transition-opacity duration-300">
            <line stroke="currentColor" strokeOpacity="0.55" strokeDasharray={lead.topic ? undefined : '3 4'} className={across ? undefined : 'hidden'} />
            <circle r={RING} fill="none" stroke="currentColor" className={lead.topic ? undefined : 'hidden'} />
            <text fill="currentColor" className={clsx('font-mono text-xs', (across || !lead.topic) && 'hidden')}>
              0{i + 1}
            </text>
          </g>
        ))}
      </svg>
      <ul aria-label="On your brain" className={clsx('font-mono text-xs text-pretty', !across && 'grid gap-1')}>
        {labels.map(({ callout, left }, i) => (
          <li key={callout.kind} className={across ? 'absolute top-0' : undefined} style={across ? { left, width: across - 16 } : undefined}>
            <Link
              to={`/map?track=${callout.track}`}
              className={clsx('group grid', across ? 'gap-0.5 border-l border-border-strong pl-2 transition-colors hover:border-accent' : 'grid-cols-[auto_1fr] gap-2')}
            >
              <span aria-hidden className="text-faint">
                0{i + 1}
              </span>
              <span className="text-text transition-colors group-hover:text-accent">
                {callout.label}{' '}
                <span className={across ? 'mt-0.5 block' : 'whitespace-nowrap'} style={{ color: TONE[callout.kind] }}>
                  {callout.detail}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}

/** The region under the pointer: its name beside the pointer, and its topics not yet started on the brain. */
function RegionName({ brain }: { brain: BrainData }) {
  const scene = useBrainScene()
  const [over, setOver] = useState<string | null>(null)
  const tag = useRef<HTMLSpanElement>(null)
  useEffect(() => () => scene?.reveal(null), [scene])
  const point = (track: string | null) => {
    scene?.reveal(track)
    setOver(track)
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    point(scene?.regionAt(e.clientX, e.clientY) ?? null)
    const r = e.currentTarget.getBoundingClientRect()
    const [x, y] = [e.clientX - r.left, e.clientY - r.top]
    // On whichever side of the pointer there's room for it.
    const [left, up] = [x > r.width / 2, y > r.height - 48]
    if (tag.current) tag.current.style.transform = `translate(${x + (left ? -14 : 14)}px, ${y + (up ? -10 : 16)}px) translate(${left ? '-100%' : 0}, ${up ? '-100%' : 0})`
  }
  const track = brain.tracks.find((t) => t.id === over)
  return (
    <div className="absolute inset-0" onPointerMove={onMove} onPointerLeave={() => point(null)}>
      <span
        ref={tag}
        aria-hidden
        className={clsx(
          'pointer-events-none absolute top-0 left-0 z-10 border border-border bg-bg/90 px-2 py-1 font-mono text-xs whitespace-nowrap transition-opacity duration-100',
          track ? 'opacity-100' : 'opacity-0',
        )}
      >
        {track?.name}{' '}
        <span className="text-muted">
          {track?.lit}/{track?.total} lit
        </span>
      </span>
    </div>
  )
}
