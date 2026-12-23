// The brain's stage, shared between BrainStage (which draws the one brain behind every page) and the pages:
// one that leaves it a space of its own (BrainRoom), and one that takes it over (the Map flies it about and
// picks its topics). Nothing here loads three.js, so pages and tests can use it freely.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { BrainData } from '../api'
import { isLight } from '../theme'
import type { Room } from './fit'
import { GLIDE_MS, TURN_MS, type Half } from './framing'
import type { BrainScene, Framing, Heat } from './scene'

/** WebGL2, and not a test browser (jsdom has no canvas). */
export function webglAvailable(): boolean {
  if (typeof navigator === 'undefined' || /jsdom/i.test(navigator.userAgent)) return false
  try {
    return !!document.createElement('canvas').getContext('webgl2')
  } catch {
    return false
  }
}

export function heatsOf(d: BrainData): Map<string, Heat> {
  return new Map(d.topics.map((t) => [t.id, { heat: t.heat, edge: t.edge, target: t.target, state: t.state, cooling: t.cooling }]))
}

/** A page holding the brain: where it sits, and that it takes the pointer (orbit, click, hover). */
export type Claim = { framing: Framing }

let scene: BrainScene | null = null
let claim: Claim | null = null
let retry: (() => void) | null = null
let room: Room | null = null
let half: Half = 'left'
let shown: Half = half // when it was last sent to its place
let booting = false
const subs = new Set<() => void>()
const changed = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => {
  subs.add(f)
  return () => subs.delete(f)
}

export function publishScene(s: BrainScene | null) {
  scene = s
  changed()
}

/** While the brain can't be drawn because its code or its data didn't load: how to try again. */
export function publishRetry(again: (() => void) | null) {
  retry = again
  changed()
}

/** Take the brain over until the returned function is called. */
export function claimBrain(c: Claim): () => void {
  claim = c
  changed()
  return () => {
    if (claim !== c) return
    claim = null
    changed()
  }
}

/** Where a box is on the window (CSS px) while its page is at the top: not where it is scrolled to, nor where it is
 * as its page rises in. Null while it isn't shown. */
export function roomOf(box: HTMLElement): Room | null {
  let [left, top] = [0, 0]
  for (let el: Element | null = box; el instanceof HTMLElement; el = el.offsetParent) {
    left += el.offsetLeft
    top += el.offsetTop
  }
  const [width, height] = [box.offsetWidth, box.offsetHeight]
  return width && height ? { left, top, right: left + width, bottom: top + height } : null
}

/** Leave the brain the place of this box, wherever the window's size puts it, until the returned function is called. */
export function giveRoom(box: HTMLElement): () => void {
  const give = (r: Room | null) => {
    if (r?.left === room?.left && r?.top === room?.top && r?.right === room?.right && r?.bottom === room?.bottom) return
    room = r
    changed()
  }
  const measure = () => give(roomOf(box))
  const watch = new ResizeObserver(measure)
  watch.observe(box)
  window.addEventListener('resize', measure)
  measure()
  return () => {
    watch.disconnect()
    window.removeEventListener('resize', measure)
    give(null)
  }
}

/** Send the brain to its place on the page, over `ms` (BrainStage), or as long as it takes to turn to its other half
 * on the way, and tell what stands round it there. */
export function placeBrain(framing: Framing, ms = GLIDE_MS) {
  scene?.setFraming({ ...framing, half }, ms && half !== shown ? TURN_MS : ms)
  shown = half
  changed()
}

/** Show the half of the brain that most of these labels are about (each, its topics), on this page and those after:
 * the half you see already, unless more are about the other. */
export function faceLabels(labels: { topics: string[] }[]) {
  const to = scene?.halfOf(labels.map((l) => l.topics), half) ?? half
  if (to === half) return
  half = to
  changed()
}

/** Whether the app is starting up, the brain assembling in front of the page (BrainStage). */
export function publishBooting(on: boolean) {
  if (on === booting) return
  booting = on
  changed()
}

export const useBrainScene = () => useSyncExternalStore(subscribe, () => scene)
/** The space the page leaves the brain (null: none of its own). */
export const useBrainRoom = () => useSyncExternalStore(subscribe, () => room)
/** The half of the brain being shown. */
export const useBrainHalf = () => useSyncExternalStore(subscribe, () => half)
/** The brain's place on the page, side on; null while it is free to turn, or not there yet. */
export const useBrainRest = () => useSyncExternalStore(subscribe, () => scene?.resting ?? null)
/** Whether the brain has been handed over to the page holding it, free to turn: before that, flying it is undone. */
export const useBrainFree = () => useSyncExternalStore(subscribe, () => scene?.free ?? false)
export const useBrainBooting = () => useSyncExternalStore(subscribe, () => booting)
export const useBrainClaim = () => useSyncExternalStore(subscribe, () => claim)
/** Set only while the brain didn't load (publishRetry): a page about it shows something else, and offers this. */
export const useBrainRetry = () => useSyncExternalStore(subscribe, () => retry)

/** Whether the brain is drawn at all: where WebGL works (in either theme: embers on charcoal, or
 * rust on paper in Ash). */
export function useBrainDrawable(): boolean {
  const [webgl] = useState(webglAvailable)
  return webgl
}

/** Whether the light theme (Ash) is showing, following Settings as it changes. */
export function useLightTheme(): boolean {
  const [light, setLight] = useState(isLight)
  useEffect(() => {
    const again = () => setLight(isLight())
    window.addEventListener('tutor:theme', again)
    return () => window.removeEventListener('tutor:theme', again)
  }, [])
  return light
}
