// Keyboard focus, kept where you'd expect it: shortcuts stay out of the way of typing and of the
// control you're on, a layer that opens over the page holds the Tab key while it's open, and closing
// it puts you back where you were.
import { useEffect, useRef, type RefObject } from 'react'

/** Keys pressed here are text, not shortcuts: a field, an editable region, the code editor. */
export function typing(target: EventTarget | null): boolean {
  return !!(target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .monaco-editor')
}

/** Enter pressed here belongs to this control (a button, a link, a disclosure, a field), so a
 * page-wide "Enter continues" must leave it alone. */
export function acting(target: EventTarget | null): boolean {
  return typing(target) || !!(target as HTMLElement | null)?.closest?.('button, a[href], summary, [role="button"], [role="radio"], [role="option"]')
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'

/** While mounted (and `on`), remember what had focus and give it back afterwards: for a layer that
 * opens over the page (the command palette, a dialog). */
export function useRestoreFocus(on = true) {
  // Noted while rendering, before the layer's own field takes focus (and once: an effect would run
  // twice in development and remember the layer's field instead).
  const before = useRef<HTMLElement | null>(null)
  if (on && before.current === null) before.current = document.activeElement as HTMLElement | null
  if (!on) before.current = null
  useEffect(() => {
    if (!on) return
    return () => {
      const el = before.current
      // Deferred a moment: only if the layer is really gone and nothing else took focus meanwhile (a
      // navigation moves it to the new page).
      queueMicrotask(() => {
        if (el?.isConnected && (document.activeElement === document.body || !document.activeElement)) el.focus({ preventScroll: true })
      })
    }
  }, [on])
}

/** Keep Tab inside `ref` while `on`: it cycles from the last control to the first and back. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, on = true) {
  useEffect(() => {
    const box = ref.current
    if (!on || !box) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement)
      if (items.length === 0) return e.preventDefault()
      const first = items[0]
      const last = items[items.length - 1]
      const at = document.activeElement
      if (!box.contains(at)) {
        e.preventDefault()
        first.focus()
      } else if (e.shiftKey && at === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && at === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [ref, on])
}
