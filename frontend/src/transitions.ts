// Changing page: the next one rises in with its content already there (components/ui.tsx PageIn), and of two
// clicks the later one is where you go. It isn't a View Transition: while the browser takes its picture of a
// page nothing on it can be clicked, and a quick second click was lost.
//
// A navigation you started from the keyboard doesn't animate: it's something you do fast and often.
import type { createBrowserRouter } from 'react-router'

type Router = ReturnType<typeof createBrowserRouter>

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

let rises = false
// Counts what you've asked for, so a navigation still waiting for its page's data can tell that you've
// clicked something else, or pressed Back, since: the last one wins.
let asked = 0
if (typeof window !== 'undefined')
  window.addEventListener(
    'popstate',
    () => {
      asked++
      rises = !fromKeyboard()
    },
    { capture: true },
  )

/** The page you just arrived at rises in: you came by a click, a tap, Back or Forward, not from the keyboard. */
export const risesIn = () => rises

/** Every navigation (links, NavLinks and navigate() alike). `prepare` fetches what the next page shows first
 * (briefly), so it comes in with its content, not a loading state. A change to the query alone (a tab, a
 * region of the page you're on) is made at once. */
export function openWhenReady(router: Router, prepare?: (path: string) => Promise<unknown> | undefined): Router {
  const navigate = router.navigate.bind(router)
  router.navigate = ((to: Parameters<Router['navigate']>[0], opts?: Parameters<Router['navigate']>[1]) => {
    const mine = ++asked
    if (typeof to === 'number') return navigate(to as never, opts)
    const path = typeof to === 'string' ? to : (to?.pathname ?? '')
    const page = path.split(/[?#]/)[0]
    if (!page || page === window.location.pathname) return navigate(to as never, opts)
    const moves = !fromKeyboard()
    const go = () => {
      rises = moves
      return navigate(to as never, opts)
    }
    const ready = prepare?.(path)
    if (!ready) return go()
    return Promise.race([ready.catch(() => {}), new Promise((r) => setTimeout(r, WAIT_MS))]).then(() => {
      if (mine === asked) return go()
    })
  }) as Router['navigate']
  return router
}
