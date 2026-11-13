// Pages flow into each other (the View Transitions API, through react-router's data router): the
// old page fades out as the new one fades in and settles (index.css), while the top frame stays
// put (vt-frame, Layout). Where the API is missing, or motion is off,
// navigation just cuts, as before.
//
// Two rules keep it from ever being in the way: a navigation you started from the keyboard doesn't
// animate (it's something you do fast and often), and a click or key press during a transition
// finishes it at once.
import type { createBrowserRouter } from 'react-router'
import { motionAllowed } from './calm'

type Router = ReturnType<typeof createBrowserRouter>

export const canMorph = () => typeof document !== 'undefined' && 'startViewTransition' in document

const WAIT_MS = 350
// A navigation this soon after a key press (and after any click) came from the keyboard.
const KEY_WINDOW_MS = 600

let lastKey = -Infinity
let lastPointer = -Infinity
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', () => (lastKey = performance.now()), { capture: true, passive: true })
  window.addEventListener('pointerdown', () => (lastPointer = performance.now()), { capture: true, passive: true })
}

/** The navigation happening now was started from the keyboard (⌘K, an arrow key, Enter). */
export function fromKeyboard(now = performance.now()): boolean {
  return lastKey > lastPointer && now - lastKey < KEY_WINDOW_MS
}

// Whether the page just arrived at should rise in by itself (Layout): when nothing morphed it in. A
// click where View Transitions are missing, and Back or Forward (the browser's own navigation, which
// never comes through `router.navigate`), unless it came from the keyboard.
let rises = !canMorph()
if (typeof window !== 'undefined') window.addEventListener('popstate', () => (rises = !fromKeyboard()), { capture: true })

/** The page you just arrived at wasn't morphed in, so it plays its own entrance. */
export const entersAlone = () => rises

/** Every navigation (links, NavLinks and navigate() alike) runs as a View Transition: one place,
 * instead of `viewTransition` on each of the app's links. `prepare` fetches what the next page
 * shows first (briefly), so the new page fades in with its content, not a loading state. */
export function morphEveryNavigation(router: Router, prepare?: (path: string) => Promise<unknown> | undefined): Router {
  const navigate = router.navigate.bind(router)
  router.navigate = ((to: Parameters<Router['navigate']>[0], opts?: Parameters<Router['navigate']>[1]) => {
    if (typeof to === 'number') return navigate(to as never, opts)
    const path = typeof to === 'string' ? to : (to?.pathname ?? '')
    const morph = canMorph() && motionAllowed() && !fromKeyboard()
    rises = !canMorph() && !fromKeyboard()
    const go = () => navigate(to as never, morph ? { viewTransition: true, ...opts } : opts)
    const ready = prepare?.(path)
    if (!ready) return go()
    return Promise.race([ready.catch(() => {}), new Promise((r) => setTimeout(r, WAIT_MS))]).then(go)
  }) as Router['navigate']
  return router
}

/** A click, tap or key press during a page transition finishes it straight away, so the app is never
 * slower to answer because something is animating (Chrome's and Shopify's guidance for INP). */
export function cancelOnInteraction() {
  if (!canMorph()) return
  const start = document.startViewTransition.bind(document)
  document.startViewTransition = ((update?: Parameters<typeof start>[0]) => {
    const transition = start(update)
    const skip = () => transition.skipTransition()
    const opts = { capture: true, once: true } as const
    document.addEventListener('pointerdown', skip, opts)
    document.addEventListener('keydown', skip, opts)
    transition.finished.finally(() => {
      document.removeEventListener('pointerdown', skip, opts)
      document.removeEventListener('keydown', skip, opts)
    })
    return transition
  }) as typeof document.startViewTransition
}
