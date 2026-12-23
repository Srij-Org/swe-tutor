// The ember brain behind the Mac's pages (Layout). One canvas for the whole visit, so the brain stays
// alive as you move between pages and only re-frames itself: forward beside Today's plan, a small dim
// glyph in a corner elsewhere. It boots once when the app opens onto Today (BootSequence). Each topic is a
// disc whose heat is its depth times your recall (GET /brain), so what you're forgetting cools, ringed
// by how deep you've gone.
//
// three.js loads only where WebGL works, in either theme (glowing obsidian on charcoal, or rust and
// charcoal dust on paper in Ash); elsewhere (and in tests) a still warm glow stands in.
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { api, type BrainData, type Pulse, type StatusData } from '../api'
import { motionAllowed } from '../calm'
import { crackle } from '../sound'
import { BootSequence, bootLines } from './BootSequence'
import { calloutSlots, pickCallouts, type Callout } from './callouts'
import { BOOT, FORWARD, framingFor, sideEye, WIDE } from './framing'
import { sharedRegion } from './regions'
import type { BrainScene } from './scene'
import { heatsOf, publishRetry, publishScene, useBrainClaim, useBrainDrawable, useLightTheme } from './stage'

/** The boot plays once each time the app opens (not on every page). */
let booted = false
/** If the brain isn't ready this soon after opening, the app opens without a boot rather than wait. */
const BOOT_WAIT_MS = 1500
/** How long the boot takes, and when it ends regardless (a slow or throttled frame loop mustn't keep the
 * page hidden). */
const BOOT_MS = 1900
const BOOT_CAP_MS = BOOT_MS + 600

/** The boot plays only when the app opens onto Today: opening straight into another page goes straight in. */
export const bootsOn = (path: string) => path === '/'

/** Each callout's colour, from the heat ramp: what's hot, what's cooling, what's next (the accent). */
const CALLOUT_TONE: Record<Callout['kind'], string> = { hot: 'var(--heat-4)', cooling: 'var(--heat-2)', next: 'var(--accent)' }

/** The ring at the end of a callout's line, round its topic's mark. */
const RING = 12

/** Lobe labels show while the pointer is over the brain on Today (the left of the window). */
const overBrain = (x: number, y: number) => x < window.innerWidth * 0.6 && y > 56

/** Where the brain carries information (Today, the Map, Progress) it moves; elsewhere it's a still
 * frame: decoration shouldn't cost a laptop's battery. */
export const liveHere = (path: string) => path === '/' || path.startsWith('/map') || path.startsWith('/progress')

export function BrainStage() {
  const canDraw = useBrainDrawable()
  const light = useLightTheme() // the scene is built for a theme (light on charcoal, or colour on paper)
  const claim = useBrainClaim()
  const location = useLocation()
  const brain = useQuery({
    queryKey: ['brain'],
    queryFn: () => api.get<BrainData>('/brain'),
    enabled: canDraw,
    staleTime: 60_000,
  })
  const today = useQuery({ queryKey: ['pulse'], queryFn: () => api.get<Pulse>('/pulse'), enabled: canDraw })
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), enabled: canDraw })
  const canvas = useRef<HTMLCanvasElement>(null)
  const labels = useRef<HTMLDivElement>(null)
  const callLayer = useRef<HTMLDivElement>(null)
  const callouts = useMemo(() => (brain.data ? pickCallouts(brain.data, today.data) : []), [brain.data, today.data])
  const latest = useRef<BrainData | undefined>(undefined)
  useEffect(() => {
    latest.current = brain.data
  }, [brain.data])
  const [scene, setScene] = useState<BrainScene | null>(null)
  const [unbuilt, setUnbuilt] = useState(false) // its code didn't load
  const [attempt, setAttempt] = useState(0)
  const [booting, setBooting] = useState(false)
  const shape = brain.data ? `${brain.data.topics.length}:${brain.data.edges.length}` : null

  // It can't be drawn: the still glow stands in, and the Map (stage.ts) shows the Graph and offers another try.
  const { refetch } = brain
  const failed = unbuilt || (brain.isError && !brain.data)
  useEffect(() => {
    if (!failed) return
    publishRetry(() => {
      setUnbuilt(false)
      setAttempt((n) => n + 1)
      void refetch()
    })
    return () => publishRetry(null)
  }, [failed, refetch])

  // Build the scene (three.js loads here) once the brain's shape is known; rebuild if topics are added
  // or the theme changes.
  useEffect(() => {
    if (!shape) return
    let gone = false
    let made: BrainScene | null = null
    void Promise.all([import('./scene'), import('./layout')]).then(([{ BrainScene }, { place }]) => {
      const d = latest.current
      if (gone || !canvas.current || !d) return
      made = new BrainScene(canvas.current, place(d.tracks, d.topics, d.edges), heatsOf(d), d.edges)
      made.live = motionAllowed() && liveHere(window.location.pathname)
      setScene(made)
      publishScene(made)
    }).catch(() => {
      if (!gone) setUnbuilt(true)
    })
    return () => {
      gone = true
      made?.dispose()
      // A boot under way goes with its scene (a theme or look changed mid-boot): end it, or the page
      // would wait for it forever.
      setBooting(false)
      document.documentElement.removeAttribute('data-booting')
      setScene(null)
      publishScene(null)
    }
  }, [shape, light, attempt])

  // New heat from the server: embers cool or light where they are.
  useEffect(() => {
    if (scene && brain.data) scene.setHeats(heatsOf(brain.data))
  }, [scene, brain.data])

  // Fewer animations: a still frame.
  useEffect(() => {
    if (!scene) return
    const calm = () => {
      scene.live = motionAllowed() && liveHere(window.location.pathname)
      scene.wake()
    }
    window.addEventListener('tutor:calm', calm)
    return () => window.removeEventListener('tutor:calm', calm)
  }, [scene])

  // Moving between pages: live on Today, the Map and Progress, a still frame elsewhere.
  useEffect(() => {
    if (!scene) return
    scene.live = motionAllowed() && liveHere(location.pathname)
    scene.wake()
  }, [scene, location.pathname])

  // The boot, once per opening onto Today: only with motion on and a brain ready in time.
  const openedOn = useRef(location.pathname)
  useEffect(() => {
    if (booted) return
    if (!bootsOn(openedOn.current)) {
      booted = true
      return
    }
    const late = window.setTimeout(() => (booted = true), BOOT_WAIT_MS)
    if (!scene) return () => window.clearTimeout(late)
    window.clearTimeout(late)
    booted = true
    if (!motionAllowed()) return
    setBooting(true)
    document.documentElement.setAttribute('data-booting', '')
    scene.setFraming(BOOT, false)
    const cap = window.setTimeout(() => scene.skipBoot(), BOOT_CAP_MS)
    scene.boot(BOOT_MS, () => {
      window.clearTimeout(cap)
      setBooting(false)
      document.documentElement.removeAttribute('data-booting')
    })
    return () => window.clearTimeout(cap)
  }, [scene])
  useEffect(() => () => document.documentElement.removeAttribute('data-booting'), [])
  const skip = useCallback(() => scene?.skipBoot(), [scene])

  // Each page's framing (after the boot): the brain moves, it doesn't cut. (The attribute is set in the
  // same commit as the boot starts, before `booting` catches up.) A page holding the brain (the Map)
  // gives its own framing, and the brain takes the pointer: main lets it through (index.css).
  useEffect(() => {
    if (!scene || booting || document.documentElement.hasAttribute('data-booting')) return
    if (claim) {
      scene.setFraming(claim.framing, motionAllowed())
      if (canvas.current) canvas.current.style.opacity = '1'
      document.documentElement.setAttribute('data-brain-held', '')
      return () => document.documentElement.removeAttribute('data-brain-held')
    }
    const place = () => {
      const { framing, opacity } = framingFor(location.pathname, window.innerWidth)
      scene.setFraming(framing, motionAllowed())
      if (canvas.current) canvas.current.style.opacity = String(opacity)
      return opacity
    }
    const base = place()
    window.addEventListener('resize', place)
    // Scrolling the second layer (Today's, Progress's) draws the brain back and dims it.
    const main = document.querySelector('main')
    // (Its fade follows the scroll exactly: the canvas's slow opacity transition is for moving between
    // pages, and under a scroll it would trail by most of a second.)
    const scrolled = (byScroll = true) => {
      if (!FORWARD.has(location.pathname) || !main) return
      const p = Math.min(1, main.scrollTop / (window.innerHeight * 0.9))
      scene.setRecede(p)
      if (!canvas.current) return
      canvas.current.style.transitionDuration = byScroll ? '0s' : ''
      canvas.current.style.opacity = String(base * (1 - 0.6 * p))
    }
    const onScroll = () => scrolled()
    main?.addEventListener('scroll', onScroll, { passive: true })
    scrolled(false)
    return () => {
      window.removeEventListener('resize', place)
      main?.removeEventListener('scroll', onScroll)
      if (canvas.current) canvas.current.style.transitionDuration = ''
      scene.setRecede(0)
    }
  }, [scene, booting, location.pathname, claim])

  // Sound, if it's on: the crackle of embers while Today is open (and the window is in front).
  useEffect(() => {
    const update = () => crackle(location.pathname === '/')
    update()
    window.addEventListener('tutor:sound', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.removeEventListener('tutor:sound', update)
      document.removeEventListener('visibilitychange', update)
      crackle(false)
    }
  }, [location.pathname])

  // Lobe labels on Today: they follow the lobes, and show while the pointer is over the brain, with what isn't
  // started in the region it's on.
  useEffect(() => {
    const layer = labels.current
    if (!scene || !layer || location.pathname !== '/' || window.innerWidth < WIDE) return
    let anchors: Map<string, { pos: [number, number, number]; centre: [number, number, number] }> = new Map()
    void import('./scene').then(({ lobeAnchor }) =>
      import('./layout').then(({ place }) => {
        const d = latest.current
        if (!d) return
        const b = place(d.tracks, d.topics, d.edges)
        anchors = new Map(d.tracks.map((t) => [t.id, lobeAnchor(b, t.id)]))
      }),
    )
    const unlisten = scene.addFrameListener(() => {
      for (const el of layer.children as HTMLCollectionOf<HTMLElement>) {
        const a = anchors.get(el.dataset.track ?? '')
        if (!a) continue
        const p = scene.toScreen(a.pos, a.centre)
        el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)`
        el.style.opacity = p.front ? '1' : '0'
      }
    })
    const hover = (e: PointerEvent) => {
      const over = overBrain(e.clientX, e.clientY) && !document.documentElement.hasAttribute('data-booting')
      layer.style.opacity = over ? '1' : '0'
      scene.reveal(over ? scene.regionAt(e.clientX, e.clientY) : null)
      // The callouts make way for the lobe labels.
      if (callLayer.current) callLayer.current.dataset.hidden = over ? 'true' : ''
    }
    window.addEventListener('pointermove', hover)
    return () => {
      unlisten()
      scene.reveal(null)
      layer.style.opacity = '0'
      window.removeEventListener('pointermove', hover)
    }
  }, [scene, location.pathname])

  // Callouts on Today: each label sits under the brain, its leader line running up to a topic's mark (or, dashed,
  // to the brain's edge when what it points at is on the far side), and follows the brain as it moves.
  useEffect(() => {
    const layer = callLayer.current
    if (!scene || !layer || booting || location.pathname !== '/' || window.innerWidth < WIDE || !callouts.length) return
    let ends: { topic?: string; at: [number, number, number] }[] = []
    void Promise.all([import('./layout'), import('./marks')]).then(([{ place }, { leadTo }]) => {
      const d = latest.current
      if (!d) return
      const { byId } = place(d.tracks, d.topics, d.edges)
      const eye = sideEye(framingFor('/', window.innerWidth).framing.distance)
      ends = callouts.map(({ topics }) => {
        const { n, at } = leadTo(eye, topics.map((id) => byId.get(id)!.dir))
        return { topic: topics[n], at }
      })
      ends.forEach(({ topic }, i) => lines[i]?.parentElement?.toggleAttribute('data-behind', !topic))
      scene.wake()
    })
    const lines = layer.querySelectorAll<SVGLineElement>('[data-leader]')
    const dots = layer.querySelectorAll<SVGCircleElement>('[data-dot]')
    const tags = layer.querySelectorAll<HTMLElement>('[data-callout]')
    const unlisten = scene.addFrameListener(() => {
      const W = window.innerWidth
      const H = window.innerHeight
      // Like annotations on a specimen: the labels stand on a line under the brain, in the order of
      // what they point at from left to right, kept apart and clear of the plan's column; a leader runs
      // up from each to its place (fainter while that place is turned away).
      const pts = ends.map((e) => (e.topic && scene.screenOf(e.topic)) || scene.toScreen(e.at))
      const base = Math.min(H - 150, scene.toScreen([0, -0.62, 0]).y + 24)
      const { xs, rank } = calloutSlots(pts.map((p) => p.x), W)
      pts.forEach((p, i) => {
        const lx = xs[i] + 0.5
        const ly = base - 4
        const short = ends[i].topic ? RING / Math.max(RING, Math.hypot(lx - p.x, ly - p.y)) : 0
        lines[i]?.setAttribute('x1', String(p.x + (lx - p.x) * short))
        lines[i]?.setAttribute('y1', String(p.y + (ly - p.y) * short))
        lines[i]?.setAttribute('x2', String(lx))
        lines[i]?.setAttribute('y2', String(ly))
        dots[i]?.setAttribute('cx', String(p.x))
        dots[i]?.setAttribute('cy', String(p.y))
        const tag = tags[i]
        if (tag) {
          tag.style.transform = `translate(${lx}px, ${base}px)`
          // Numbered as they stand, left to right (their order follows what they point at, so leaders never cross).
          const num = tag.firstElementChild as HTMLElement | null
          const want = `0${rank[i] + 1}`
          if (num && num.textContent !== want) num.textContent = want
        }
        const far = p.front || !ends[i].topic ? '1' : '0.25'
        for (const el of [lines[i], dots[i]]) if (el) el.style.opacity = far
      })
    })
    layer.dataset.on = 'true'
    // Scrolling Today's second layer up over the brain: the callouts give way.
    const main = document.querySelector('main')
    const away = () => (layer.dataset.away = main && main.scrollTop > 24 ? 'true' : '')
    main?.addEventListener('scroll', away, { passive: true })
    away()
    return () => {
      unlisten()
      main?.removeEventListener('scroll', away)
      layer.dataset.on = layer.dataset.away = ''
    }
  }, [scene, booting, location.pathname, callouts])

  if (!canDraw || failed) return <div aria-hidden className="brain-still pointer-events-none fixed inset-0" />
  return (
    <>
      <canvas
        ref={canvas}
        aria-hidden
        className={clsx('fixed inset-0 h-full w-full transition-opacity duration-700', claim ? 'cursor-grab' : 'pointer-events-none')}
      />
      <div ref={labels} aria-hidden className="pointer-events-none fixed inset-0 z-[1] opacity-0 transition-opacity duration-300">
        {brain.data?.tracks.filter((t) => !sharedRegion(t.id)).map((t) => (
          <span key={t.id} data-track={t.id} className="absolute top-0 left-0 font-mono text-xs whitespace-nowrap text-muted transition-opacity duration-200">
            <span className="inline-block max-w-44 truncate align-bottom">{t.name.toLowerCase()}</span> <span className="text-text">{t.lit}</span>/{t.total}
          </span>
        ))}
      </div>
      <div
        ref={callLayer}
        aria-hidden
        className="pointer-events-none fixed inset-0 z-[1] opacity-0 transition-opacity duration-500 data-[on=true]:opacity-100 data-[away=true]:!opacity-0 data-[hidden=true]:!opacity-0"
      >
        <svg className="absolute inset-0 h-full w-full overflow-visible">
          {callouts.map((c) => (
            <g key={c.kind} className="group" style={{ color: CALLOUT_TONE[c.kind] }}>
              <line data-leader stroke="currentColor" strokeWidth="1" strokeOpacity="0.55" className="transition-opacity duration-300 group-data-behind:[stroke-dasharray:3_4]" />
              <circle data-dot r={RING} fill="none" stroke="currentColor" strokeWidth="1" className="transition-opacity duration-300 group-data-behind:hidden" />
            </g>
          ))}
        </svg>
        {callouts.map((c) => (
          <div key={c.kind} data-callout className="absolute top-0 left-0 grid w-48 gap-0.5 border-l border-border-strong pl-2 font-mono text-xs">
            <span className="text-faint" />
            <span className="truncate text-text">{c.label}</span>
            <span style={{ color: CALLOUT_TONE[c.kind] }}>{c.detail}</span>
          </div>
        ))}
      </div>
      {booting && <BootSequence lines={bootLines(brain.data, today.data, status.data)} onSkip={skip} />}
    </>
  )
}

