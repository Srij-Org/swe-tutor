// The ember brain behind the Mac's pages (Layout). One canvas for the whole visit, so the brain stays
// alive as you move between pages and only re-frames itself: forward beside Today's plan, a small dim
// glyph in a corner elsewhere. It boots once each time the app opens (BootSequence). Each topic is a
// disc whose heat is its depth times your recall (GET /brain), so what you're forgetting cools, ringed
// by how deep you've gone.
//
// three.js loads only where WebGL works, in either theme (molten rock on charcoal, or rust and
// charcoal dust on paper in Ash); elsewhere (and in tests) a still warm glow stands in.
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { api, type BrainData, type StatusData, type Today } from '../api'
import { motionAllowed } from '../calm'
import { crackle } from '../sound'
import { BootSequence, bootLines } from './BootSequence'
import { BOOT, FORWARD, framingFor, WIDE } from './framing'
import { sharedRegion } from './regions'
import type { BrainScene } from './scene'
import { heatsOf, publishScene, useBrainClaim, useBrainDrawable, useLightTheme } from './stage'

/** The boot plays once each time the app opens (not on every page). */
let booted = false
/** If the brain isn't ready this soon after opening, the app opens without a boot rather than wait. */
const BOOT_WAIT_MS = 1500

/** Lobe labels show while the pointer is over the brain on Today (the left of the window). */
const overBrain = (x: number, y: number) => x < window.innerWidth * 0.6 && y > 56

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
  const today = useQuery({ queryKey: ['today'], queryFn: () => api.get<Today>('/today'), enabled: canDraw })
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), enabled: canDraw })
  const canvas = useRef<HTMLCanvasElement>(null)
  const labels = useRef<HTMLDivElement>(null)
  const latest = useRef<BrainData | undefined>(undefined)
  useEffect(() => {
    latest.current = brain.data
  }, [brain.data])
  const [scene, setScene] = useState<BrainScene | null>(null)
  const [booting, setBooting] = useState(false)
  const shape = brain.data ? `${brain.data.topics.length}:${brain.data.edges.length}` : null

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
      made.live = motionAllowed()
      setScene(made)
      publishScene(made)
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
  }, [shape, light])

  // New heat from the server: embers cool or light where they are.
  useEffect(() => {
    if (scene && brain.data) scene.setHeats(heatsOf(brain.data))
  }, [scene, brain.data])

  // Fewer animations: a still frame.
  useEffect(() => {
    if (!scene) return
    const calm = () => {
      scene.live = motionAllowed()
      scene.wake()
    }
    window.addEventListener('tutor:calm', calm)
    return () => window.removeEventListener('tutor:calm', calm)
  }, [scene])

  // The boot, once per opening: only with motion on and a brain ready in time.
  useEffect(() => {
    if (booted) return
    const late = window.setTimeout(() => (booted = true), BOOT_WAIT_MS)
    if (!scene) return () => window.clearTimeout(late)
    window.clearTimeout(late)
    booted = true
    if (!motionAllowed()) return
    setBooting(true)
    document.documentElement.setAttribute('data-booting', '')
    scene.setFraming(BOOT, false)
    scene.boot(1900, () => {
      setBooting(false)
      document.documentElement.removeAttribute('data-booting')
    })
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

  // Lobe labels on Today: they follow the lobes, and show while the pointer is over the brain.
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
      layer.style.opacity = overBrain(e.clientX, e.clientY) && !document.documentElement.hasAttribute('data-booting') ? '1' : '0'
    }
    window.addEventListener('pointermove', hover)
    return () => {
      unlisten()
      layer.style.opacity = '0'
      window.removeEventListener('pointermove', hover)
    }
  }, [scene, location.pathname])

  if (!canDraw) return <div aria-hidden className="brain-still pointer-events-none fixed inset-0" />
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
      {booting && <BootSequence lines={bootLines(brain.data, today.data, status.data)} onSkip={skip} />}
    </>
  )
}

