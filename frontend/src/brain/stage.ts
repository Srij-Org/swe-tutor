// The brain's stage, shared between BrainStage (which draws the one brain behind every page) and a
// page that takes the brain over: the Map flies it about and picks its topics. Nothing here loads
// three.js, so pages and tests can use it freely.
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { BrainData } from '../api'
import { isLight } from '../theme'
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

export const useBrainScene = () => useSyncExternalStore(subscribe, () => scene)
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
