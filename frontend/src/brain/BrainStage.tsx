// The ember brain behind the Mac's pages (Layout). One canvas for the whole visit, so the brain stays
// alive as you move between pages and only moves to its place on each: forward beside Today's plan, a small dim
// glyph in a corner elsewhere. It boots once when the app opens onto Today (BootSequence). Each topic is a
// disc whose heat is its depth times your recall (GET /brain), so what you're forgetting cools, ringed
// by how deep you've gone. What a page says about it is the page's own (BrainRoom, the Map).
//
// three.js loads only where WebGL works, in either theme (glowing obsidian on charcoal, or rust and
// charcoal dust on paper in Ash); elsewhere (and in tests) a still warm glow stands in.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { api, type BrainData, type Pulse, type StatusData, type Today } from '../api'
import { motionAllowed } from '../calm'
import { crackle } from '../sound'
import { BootSequence, bootLines } from './BootSequence'
import { pickCallouts } from './callouts'
import { bootFraming, FORWARD, framingFor, GLIDE_MS } from './framing'
import type { BrainScene } from './scene'
import { faceLabels, heatsOf, placeBrain, publishBooting, publishRetry, publishScene, useBrainClaim, useBrainDrawable, useBrainHalf, useBrainRoom, useLightTheme } from './stage'

/** The boot plays once each time the app opens (not on every page). */
let booted = false
/** If the brain isn't ready this soon after opening, the app opens without a boot rather than wait. */
const BOOT_WAIT_MS = 1500
/** How long the boot takes, and when it ends regardless (a slow or throttled frame loop mustn't keep the
 * page hidden). */
const BOOT_MS = 1700
const BOOT_CAP_MS = BOOT_MS + 600

/** The boot plays only when the app opens onto Today: opening straight into another page goes straight in. */
export const bootsOn = (path: string) => path === '/'

/** Where the brain carries information (Today, the Map, Progress) it moves; elsewhere it's a still
 * frame: decoration shouldn't cost a laptop's battery. */
export const liveHere = (path: string) => path === '/' || path.startsWith('/map') || path.startsWith('/progress')

export function BrainStage() {
  const canDraw = useBrainDrawable()
  const light = useLightTheme() // the scene is built for a theme (light on charcoal, or colour on paper)
  const claim = useBrainClaim()
  const room = useBrainRoom()
  const half = useBrainHalf()
  const { pathname } = useLocation()
  const qc = useQueryClient()
  const brain = useQuery({
    queryKey: ['brain'],
    queryFn: () => api.get<BrainData>('/brain'),
    enabled: canDraw,
    staleTime: 60_000,
  })
  const pulse = useQuery({ queryKey: ['pulse'], queryFn: () => api.get<Pulse>('/pulse'), enabled: canDraw })
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status'), enabled: canDraw })
  const canvas = useRef<HTMLCanvasElement>(null)
  const latest = useRef<BrainData | undefined>(undefined)
  useEffect(() => {
    latest.current = brain.data
  }, [brain.data])
  const [scene, setScene] = useState<BrainScene | null>(null)
  const [unbuilt, setUnbuilt] = useState(false) // its code didn't load
  const [attempt, setAttempt] = useState(0)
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

  // The boot, once per opening onto Today, with motion on: from the first paint, so the page never shows only to go
  // again. Any key ends it, and so does a brain that isn't ready in time, or won't load.
  const [starting, setStarting] = useState(() => !booted && canDraw && bootsOn(pathname) && motionAllowed())
  const booting = starting && !failed
  const enter = useCallback(() => setStarting(false), [])
  useLayoutEffect(() => {
    booted = true
    publishBooting(booting)
    document.documentElement.toggleAttribute('data-booting', booting)
    return () => {
      publishBooting(false)
      document.documentElement.removeAttribute('data-booting')
    }
  }, [booting])
  useEffect(() => {
    if (!booting) return
    if (!scene) {
      const late = window.setTimeout(enter, BOOT_WAIT_MS)
      return () => window.clearTimeout(late)
    }
    placeBrain(bootFraming(window.innerWidth, window.innerHeight), 0)
    if (canvas.current) canvas.current.style.opacity = '1'
    scene.boot(BOOT_MS, enter)
    const cap = window.setTimeout(() => scene.skipBoot(), BOOT_CAP_MS)
    return () => window.clearTimeout(cap)
  }, [booting, scene, enter])
  const skip = useCallback(() => (scene ? scene.skipBoot() : enter()), [scene, enter])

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
      setScene(made)
      publishScene(made)
      // (Asked again once Today shows them, BrainRoom: this is so that it needn't turn round as the start-up ends.)
      faceLabels(pickCallouts(d, qc.getQueryData<Today>(['today'])))
    }).catch(() => {
      if (!gone) setUnbuilt(true)
    })
    return () => {
      gone = true
      if (!made) return
      made.dispose()
      enter() // a boot under way goes with its scene (the theme or the subject changed)
      setScene(null)
      publishScene(null)
    }
  }, [shape, light, attempt, enter, qc])

  // New heat from the server: embers cool or light where they are.
  useEffect(() => {
    if (scene && brain.data) scene.setHeats(heatsOf(brain.data))
  }, [scene, brain.data])

  // It moves by itself on Today, the Map and Progress; elsewhere, and with Fewer animations, it's a still frame.
  useEffect(() => {
    if (!scene) return
    const calm = () => {
      scene.live = motionAllowed() && liveHere(pathname)
      scene.wake()
    }
    calm()
    window.addEventListener('tutor:calm', calm)
    return () => window.removeEventListener('tutor:calm', calm)
  }, [scene, pathname])

  // Its place on each page (after the boot): the brain moves, it doesn't cut. A page holding the brain (the Map)
  // gives its own, and the brain takes the pointer: main lets it through (index.css). Settled before anything is
  // drawn, so a page that says where a moment later (BrainRoom, the Map) doesn't show it going elsewhere first. Placed
  // again when the other half is wanted (placeBrain shows it).
  const size = useRef('')
  useLayoutEffect(() => {
    const el = canvas.current
    if (!scene || booting || !el) return
    if (claim) {
      placeBrain(claim.framing)
      scene.setRecede(0, GLIDE_MS)
      el.style.transitionDuration = ''
      el.style.opacity = '1'
      document.documentElement.setAttribute('data-brain-held', '')
      return () => document.documentElement.removeAttribute('data-brain-held')
    }
    // Scrolling the second layer (Today's, Progress's) up draws the brain back and dims it.
    const main = FORWARD.has(pathname) ? document.querySelector('main') : null
    let strength = 1
    let back = -1
    const recede = (ms: number) => {
      const p = main ? Math.min(1, main.scrollTop / (window.innerHeight * 0.9)) : 0
      if (p === back && !ms) return
      back = p
      scene.setRecede(p, ms)
      // (Its fade follows the scroll exactly: the canvas's slow opacity transition is for moving between
      // pages, and under a scroll it would trail by half a second.)
      el.style.transitionDuration = ms ? '' : '0s'
      el.style.opacity = String(strength * (1 - 0.6 * p))
    }
    const place = () => {
      // As the window changes size it goes at once, to keep up with it.
      const now = `${window.innerWidth}x${window.innerHeight}`
      const ms = size.current && size.current !== now ? 0 : GLIDE_MS
      size.current = now
      const { framing, opacity } = framingFor(pathname, window.innerWidth, window.innerHeight, room)
      placeBrain(framing, ms)
      strength = opacity
      back = -1
      recede(ms)
    }
    place()
    const onScroll = () => recede(0)
    window.addEventListener('resize', place)
    main?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('resize', place)
      main?.removeEventListener('scroll', onScroll)
    }
  }, [scene, booting, pathname, claim, room, half])

  // Sound, if it's on: the crackle of embers while Today is open (and the window is in front).
  useEffect(() => {
    const update = () => crackle(pathname === '/')
    update()
    window.addEventListener('tutor:sound', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.removeEventListener('tutor:sound', update)
      document.removeEventListener('visibilitychange', update)
      crackle(false)
    }
  }, [pathname])

  if (!canDraw || failed) return <div aria-hidden className="brain-still pointer-events-none fixed inset-0" />
  return (
    <>
      <canvas
        ref={canvas}
        aria-hidden
        style={{ opacity: 0 }} // until it has its place, where it fades in
        className={clsx('fixed inset-0 h-full w-full transition-opacity duration-500', claim ? 'cursor-grab' : 'pointer-events-none')}
      />
      {booting && <BootSequence lines={bootLines(brain.data, pulse.data, status.data)} ms={BOOT_MS} started={!!scene} onSkip={skip} />}
    </>
  )
}
