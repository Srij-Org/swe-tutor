// Short messages that grow out of the top of the screen and shrink back, like the iPhone's Dynamic
// Island: a level learned, a note saved, a warning, something that failed. One at a time, in order.
import clsx from 'clsx'
import { Check, CircleAlert, Info, Sparkles, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorText } from '../api'

export type IslandKind = 'learned' | 'saved' | 'info' | 'warn' | 'bad'
type Message = { id: number; text: string; kind: IslandKind }

const EVENT = 'tutor:island'
export const SHOW_MS = 2600
/** A warning or a failure stays long enough to read. */
export const PROBLEM_MS = 6000
export const LEAVE_MS = 450
const ICON = { learned: Sparkles, saved: Check, info: Info, warn: TriangleAlert, bad: CircleAlert }
const showFor = (kind: IslandKind) => (kind === 'warn' || kind === 'bad' ? PROBLEM_MS : SHOW_MS)

let next = 0

/** Show a short message at the top of the screen. */
export function island(text: string, kind: IslandKind = 'info') {
  window.dispatchEvent(new CustomEvent<Message>(EVENT, { detail: { id: ++next, text, kind } }))
}

/** Say that something failed (an action whose error isn't drawn where it was pressed). */
export function islandError(error: unknown) {
  island(errorText(error), 'bad')
}

export function IslandHost() {
  const [queue, setQueue] = useState<Message[]>([])
  const [leavingId, setLeavingId] = useState<number | null>(null)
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
  useEffect(() => {
    if (!current) return
    const ms = showFor(current.kind)
    const leave = window.setTimeout(() => setLeavingId(current.id), ms)
    const gone = window.setTimeout(() => setQueue((q) => q.slice(1)), ms + LEAVE_MS)
    return () => {
      window.clearTimeout(leave)
      window.clearTimeout(gone)
    }
  }, [current])
  const Icon = current ? ICON[current.kind] : Info
  const leaving = !!current && leavingId === current.id
  return (
    <div role={current?.kind === 'bad' ? 'alert' : 'status'} aria-live={current?.kind === 'bad' ? 'assertive' : 'polite'} className="island-wrap">
      {current && (
        <div key={current.id} className={clsx('island', `island-${current.kind}`, leaving && 'island-leaving')}>
          <Icon className="island-icon h-4 w-4 shrink-0" />
          <span className="island-text">{current.text}</span>
        </div>
      )}
    </div>
  )
}
