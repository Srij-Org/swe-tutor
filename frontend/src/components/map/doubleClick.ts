// A double-click on the Map opens the topic its first click picked. Picking one opens a card and moves the view, so by
// the second click something else is under the pointer: another topic, or the card's Study button.
import { useCallback, useEffect, useEffectEvent, useRef, type MouseEvent as ReactMouseEvent } from 'react'

/** Two clicks this close together are one double-click, even where the browser counts them apart (what was under the
 * pointer changed between them). */
const WITHIN_MS = 500
const WITHIN_PX = 6

/** Returns what to call when a click picks a topic. A second click there, whatever it lands on, does only this: `open`s
 * that topic. */
export function useDoubleClick(open: (id: string) => void) {
  const first = useRef<{ id: string; x: number; y: number; at: number } | null>(null)
  const again = useEffectEvent((e: MouseEvent) => {
    const was = first.current
    first.current = null
    if (!was || e.detail === 0) return // (0: a button pressed from the keyboard)
    const soon = e.timeStamp - was.at < WITHIN_MS && Math.hypot(e.clientX - was.x, e.clientY - was.y) <= WITHIN_PX
    if (e.detail < 2 && !soon) return
    e.preventDefault()
    e.stopPropagation()
    open(was.id)
  })
  useEffect(() => {
    const listen = (e: MouseEvent) => again(e)
    window.addEventListener('click', listen, true) // before anything it lands on
    return () => window.removeEventListener('click', listen, true)
  }, [])
  return useCallback((id: string, e: MouseEvent | ReactMouseEvent) => {
    first.current = { id, x: e.clientX, y: e.clientY, at: e.timeStamp }
  }, [])
}
