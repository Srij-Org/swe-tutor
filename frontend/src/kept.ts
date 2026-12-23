// Coming Back to a page finds it as you left it: how far down you were, and what you'd typed, ticked or opened there.
// All of it is kept by the page's place in the browser's history, so the same page opened afresh starts afresh.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useLocation, useNavigationType } from 'react-router'

const kept = new Map<string, unknown>()

/** `useState` that Back and Forward find again. `name` tells it from the page's others. */
export function useKept<T>(name: string, initial: T) {
  const { pathname, key } = useLocation()
  const slot = `${pathname} ${key} ${name}`
  const [value, setValue] = useState(() => (kept.has(slot) ? (kept.get(slot) as T) : initial))
  useEffect(() => void kept.set(slot, value), [slot, value])
  return [value, setValue] as const
}

// How far down each page was. Kept here, not in the layout: a session has the window to itself, and the layout is
// made again when you leave it.
const scrolls = new Map<string, number>()
let opened = false // the app has shown a page

/** Forgets it all (between tests, whose pages all open at the same place in the history). */
export function forgetKept() {
  kept.clear()
  scrolls.clear()
  opened = false
}

/** Scrolls a page that's still loading: `go` puts it where it should be and says if that's settled. Until it is, it's
 * put there again each frame, unless you move it yourself or a few seconds have gone. Returns a way to stop. */
export function untilSettled(go: () => boolean): () => void {
  const yours = ['wheel', 'touchstart', 'pointerdown', 'keydown']
  const giveUp = performance.now() + 5000
  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    for (const type of yours) window.removeEventListener(type, stop, true)
  }
  const again = () => {
    if (go() || performance.now() > giveUp) stop()
    else frame = requestAnimationFrame(again)
  }
  for (const type of yours) window.addEventListener(type, stop, { capture: true, passive: true })
  again()
  return stop
}

/** (Not there yet: its page is still too short, as what's on it hasn't loaded.) */
const scrollBack = (el: Element, top: number) =>
  untilSettled(() => {
    el.scrollTop = top
    return el.scrollTop >= top - 1
  })

/** A layout's part: a new page opens at its top and takes the keyboard (Tab starts in it, not back at the frame); Back
 * and Forward return to where you were on that page. `main` holds every page in turn, so without this each opened
 * wherever the last was scrolled to. It's `main` that scrolls, or on the phone the whole document (`whole`). */
export function useScrollKept(main: RefObject<HTMLElement | null>, whole = false) {
  const { key, pathname } = useLocation()
  const arrivedBy = useNavigationType()
  const last = useRef(opened ? '' : null)
  useEffect(() => {
    if (whole) window.history.scrollRestoration = 'manual' // the browser's own runs before the page is back
  }, [whole])
  // (Before it's painted: a browser moves a page that got shorter, and that isn't where you were.)
  useLayoutEffect(() => {
    const el = whole ? (document.scrollingElement ?? document.documentElement) : main.current
    if (!el) return
    const first = last.current === null
    const moved = !first && last.current !== pathname
    last.current = pathname
    opened = true
    const was = arrivedBy === 'POP' && !first ? scrolls.get(key) : undefined
    let stop = () => {}
    const save = () => void scrolls.set(key, el.scrollTop)
    if (moved) main.current?.focus({ preventScroll: true })
    if (moved || was !== undefined) stop = scrollBack(el, was ?? 0)
    else save() // the same page under a new address (another tab of it): you're still where you were
    const scrolling = whole ? document : el
    scrolling.addEventListener('scroll', save, { passive: true })
    return () => {
      stop()
      scrolling.removeEventListener('scroll', save)
    }
  }, [key, pathname, arrivedBy, main, whole])
}
