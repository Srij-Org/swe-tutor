import { useEffect, useState } from 'react'

// After this long on a question without reaching for the header, what's around it fades.
export const FOCUS_AFTER_MS = 3000
// The pointer this near the top (the header) brings everything back.
const HEADER_ZONE_PX = 90

/** Focus mode: true once you've been on a question (`eligible`) for a few quiet seconds. Moving
 * the pointer up to the header, or a key that belongs to it (? or ←), wakes it; typing and
 * answering don't. Off as soon as the question is answered or something else is on screen. */
export function useFocusMode(eligible: boolean) {
  const [focus, setFocus] = useState(false)
  useEffect(() => {
    if (!eligible) return
    let timer = window.setTimeout(() => setFocus(true), FOCUS_AFTER_MS)
    const wake = () => {
      setFocus(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setFocus(true), FOCUS_AFTER_MS)
    }
    const onMove = (e: PointerEvent) => e.clientY < HEADER_ZONE_PX && wake()
    const onKey = (e: KeyboardEvent) => (e.key === '?' || e.key === 'ArrowLeft') && wake()
    window.addEventListener('pointermove', onMove)
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('keydown', onKey)
      setFocus(false)
    }
  }, [eligible])
  return eligible && focus
}
