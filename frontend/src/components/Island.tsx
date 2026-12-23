// Short messages that grow out of the top of the screen and shrink back, like the iPhone's Dynamic
// Island: a level learned, a note saved, a warning, something that failed. One at a time, in order. One about
// something you can go to takes you there when it's clicked.
import clsx from 'clsx'
import { Check, ChevronRight, CircleAlert, Info, Sparkles, TriangleAlert } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { errorText } from '../api'

export type IslandKind = 'learned' | 'saved' | 'info' | 'warn' | 'bad'
type Message = { id: number; text: string; kind: IslandKind; go?: () => void }

const EVENT = 'tutor:island'
export const SHOW_MS = 2600
/** A warning, a failure or one you can click stays long enough to. */
export const PROBLEM_MS = 6000
export const LEAVE_MS = 450
const ICON = { learned: Sparkles, saved: Check, info: Info, warn: TriangleAlert, bad: CircleAlert }
const showFor = ({ kind, go }: Message) => (go || kind === 'warn' || kind === 'bad' ? PROBLEM_MS : SHOW_MS)

let next = 0

/** Show a short message at the top of the screen. `go` takes you to what it's about. */
export function island(text: string, kind: IslandKind = 'info', go?: () => void) {
  window.dispatchEvent(new CustomEvent<Message>(EVENT, { detail: { id: ++next, text, kind, go } }))
}

/** Say that something failed (an action whose error isn't drawn where it was pressed). */
export function islandError(error: unknown) {
  island(errorText(error), 'bad')
}

/** Where a message `width` wide goes along the header, whose ends are taken up to `left` and from `right` on: in the middle
 * of the window (`across` wide) if that's clear, or as near to it as is, or under the header. `x` is the message's middle. */
export function place(width: number, across: number, left: number, right: number): { x: number; under: boolean } {
  const gap = 12
  const [first, last] = [left + gap + width / 2, right - gap - width / 2]
  if (first > last) return { x: across / 2, under: true }
  return { x: Math.min(Math.max(across / 2, first), last), under: false }
}

/** Keeps a message clear of the header's trail and buttons (`place`), whatever their size. A session has no header. */
function usePlace(message: Message | undefined) {
  const wrap = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<ReturnType<typeof place>>()
  useLayoutEffect(() => {
    const header = document.querySelector('.top-frame')
    if (!message || !header) return setAt(undefined)
    const [left, right] = [header.firstElementChild!, header.lastElementChild!]
    const measure = () =>
      setAt(place(wrap.current!.offsetWidth, document.documentElement.clientWidth, left.getBoundingClientRect().right, right.getBoundingClientRect().left))
    measure()
    const watch = new ResizeObserver(measure)
    for (const part of [header, left, right]) watch.observe(part)
    return () => watch.disconnect()
  }, [message])
  return { wrap, at }
}

export function IslandHost() {
  const [queue, setQueue] = useState<Message[]>([])
  const [leavingId, setLeavingId] = useState<number | null>(null)
  const [held, setHeld] = useState(false) // the pointer or the keyboard is on it, so it stays
  useEffect(() => {
    // The same message twice in a row (one failure behind several actions) shows once.
    const on = (e: Event) => {
      const m = (e as CustomEvent<Message>).detail
      setQueue((q) => (q.some((x) => x.text === m.text && x.kind === m.kind) ? q : [...q, m]))
    }
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  const current = queue[0]
  const { wrap, at } = usePlace(current)
  useEffect(() => {
    if (!current || held) return
    const ms = showFor(current)
    const leave = window.setTimeout(() => setLeavingId(current.id), ms)
    const gone = window.setTimeout(() => setQueue((q) => q.slice(1)), ms + LEAVE_MS)
    return () => {
      window.clearTimeout(leave)
      window.clearTimeout(gone)
    }
  }, [current, held])
  const Icon = current ? ICON[current.kind] : Info
  const leaving = !!current && leavingId === current.id
  const look = clsx('island', current && `island-${current.kind}`, leaving && 'island-leaving')
  const says = current && (
    <>
      <Icon className="island-icon h-4 w-4 shrink-0" />
      <span className="island-text">{current.text}</span>
    </>
  )
  const hold = () => {
    setHeld(true)
    setLeavingId(null)
  }
  return (
    <div
      ref={wrap}
      role={current?.kind === 'bad' ? 'alert' : 'status'}
      aria-live={current?.kind === 'bad' ? 'assertive' : 'polite'}
      className={clsx('island-wrap', at?.under && 'island-under')}
      style={at && ({ '--island-x': `${at.x}px` } as CSSProperties)}
    >
      {current?.go ? (
        <button
          key={current.id}
          type="button"
          className={clsx(look, 'island-go')}
          onPointerEnter={hold}
          onPointerLeave={() => setHeld(false)}
          onFocus={hold}
          onBlur={() => setHeld(false)}
          onClick={() => {
            setHeld(false)
            setQueue((q) => q.slice(1))
            current.go!()
          }}
        >
          {says}
          <ChevronRight className="island-text h-4 w-4 shrink-0 text-muted" />
        </button>
      ) : (
        current && <div key={current.id} className={look}>{says}</div>
      )}
    </div>
  )
}
