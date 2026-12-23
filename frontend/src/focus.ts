// Keyboard focus, kept where you'd expect it: shortcuts stay out of the way of typing and of the
// control you're on, a layer that opens over the page holds the Tab key while it's open, and closing
// it puts you back where you were.
import { useEffect, useEffectEvent, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'

/** Keys pressed here are text, not shortcuts: a field, an editable region, the code editor. */
export function typing(target: EventTarget | null): boolean {
  return !!(target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .monaco-editor')
}

/** Enter pressed here belongs to this control (a button, a link, a disclosure, a field), so a
 * page-wide "Enter continues" must leave it alone. */
export function acting(target: EventTarget | null): boolean {
  return typing(target) || !!(target as HTMLElement | null)?.closest?.('button, a[href], summary, [role="button"], [role="radio"], [role="option"]')
}

/** A key the page itself may act on: a fresh press (a key held down would arm an answer and then send
 * it), not one the control under it has already used, and with no dialog open over the page. */
export function forPage(e: KeyboardEvent): boolean {
  return !e.repeat && !e.defaultPrevented && !document.querySelector('[role="dialog"][aria-modal="true"]')
}

/** What keys do on a page, while `on`: `onKey` hears the presses that are the page's to act on (`forPage`).
 * It's listened for once, not again after every render: a browser may draw between two listeners of the
 * same press, and one that was put back by that misses it. */
export function usePageKeys(onKey: (e: KeyboardEvent) => void, on = true) {
  const press = useEffectEvent((e: KeyboardEvent) => {
    if (forPage(e)) onKey(e)
  })
  useEffect(() => {
    if (!on) return
    const listen = (e: KeyboardEvent) => press(e)
    window.addEventListener('keydown', listen)
    return () => window.removeEventListener('keydown', listen)
  }, [on])
}

/** Enter held down on a button presses it once. The browser presses it over and over, which would give
 * a button that asks for a second press just that. For the whole app: main.tsx. */
export function heldEnter(e: KeyboardEvent) {
  if (e.key === 'Enter' && e.repeat && (e.target as HTMLElement | null)?.closest?.('button, a[href], summary')) e.preventDefault()
}

/** The arrow keys in a group of radio buttons: they move to the next one and pick it. */
export function onRadioArrows(e: ReactKeyboardEvent<HTMLElement>, pick: (index: number) => void) {
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
  if (!step || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
  const radios = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not([disabled])')]
  if (radios.length === 0) return
  e.preventDefault()
  const next = (Math.max(0, radios.indexOf(document.activeElement as HTMLElement)) + step + radios.length) % radios.length
  pick(next)
  radios[next].focus()
}

/** A radio button's tabIndex: the group is one Tab stop, at the one picked (the first, while none is). */
export function radioStop(index: number, picked: number | undefined): 0 | -1 {
  return index === Math.max(0, picked ?? 0) ? 0 : -1
}

/** A search field with its results under it. The keyboard stays in the field: ↑↓ mark a result, which is read out
 * and scrolled into view, and Enter takes it. Spread `field` on the input, `list` on what holds the results (give
 * it a name) and `row(i)` on each. */
export function useResults(count: number, take: (index: number) => void) {
  const id = useId()
  const [at, setAt] = useState(0)
  const marked = at < count ? at : 0
  useEffect(() => {
    document.getElementById(`${id}-${marked}`)?.scrollIntoView({ block: 'nearest' })
  }, [id, marked])
  return {
    marked,
    /** Marks the first again, for when what's typed changes. */
    restart: () => setAt(0),
    field: {
      role: 'combobox',
      'aria-autocomplete': 'list' as const,
      'aria-expanded': count > 0,
      'aria-controls': count > 0 ? id : undefined,
      'aria-activedescendant': count > 0 ? `${id}-${marked}` : undefined,
      onKeyDown: (e: ReactKeyboardEvent) => {
        if (count === 0 || !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
        e.preventDefault()
        if (e.key !== 'Enter') setAt((marked + (e.key === 'ArrowDown' ? 1 : count - 1)) % count)
        else if (!e.repeat) take(marked) // (held down since it opened this: not a choice)
      },
    },
    list: { id, role: 'listbox' },
    row: (i: number) => ({
      id: `${id}-${i}`,
      role: 'option',
      'aria-selected': i === marked,
      onMouseMove: () => setAt(i),
      onMouseDown: (e: ReactMouseEvent) => e.preventDefault(), // the keyboard stays in the field
      onClick: () => take(i),
    }),
  }
}

/** The keys in an open menu (its items are out of the Tab order): the arrows, Home and End go between its items, and Tab
 * closes it on the way out. */
export function onMenuKeys(e: ReactKeyboardEvent<HTMLElement>, close: () => void) {
  if (e.key === 'Tab') return close()
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
  const at = items.indexOf(document.activeElement as HTMLElement)
  const to = { ArrowDown: at + 1, ArrowUp: Math.max(at, 0) - 1, Home: 0, End: -1 }[e.key]
  if (to === undefined || !items.length) return
  e.preventDefault()
  items[(to + items.length) % items.length].focus()
}

/** Something open over the page (a menu, a picker) closes on a press anywhere else, or on Esc: that press
 * of Esc is spent, and the keyboard goes back to the button that opened it. `box` holds them both. */
export function useDismiss(box: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      close()
      box.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus()
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', onKey)
    }
  })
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
