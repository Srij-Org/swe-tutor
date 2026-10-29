// Short messages that grow out of the top of the screen and shrink back, like the iPhone's Dynamic
// Island: a level learned, a note saved, Darkroom coming on. One at a time, in order.
import clsx from 'clsx'
import { Check, Info, Moon, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'

export type IslandKind = 'learned' | 'saved' | 'night' | 'info'
type Message = { id: number; text: string; kind: IslandKind }

const EVENT = 'tutor:island'
export const SHOW_MS = 2600
export const LEAVE_MS = 450
const ICON = { learned: Sparkles, saved: Check, night: Moon, info: Info }

let next = 0

/** Show a short message at the top of the screen. */
export function island(text: string, kind: IslandKind = 'info') {
  window.dispatchEvent(new CustomEvent<Message>(EVENT, { detail: { id: ++next, text, kind } }))
}

export function IslandHost() {
  const [queue, setQueue] = useState<Message[]>([])
  const [leavingId, setLeavingId] = useState<number | null>(null)
  useEffect(() => {
    const on = (e: Event) => setQueue((q) => [...q, (e as CustomEvent<Message>).detail])
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  const current = queue[0]
  useEffect(() => {
    if (!current) return
    const leave = window.setTimeout(() => setLeavingId(current.id), SHOW_MS)
    const gone = window.setTimeout(() => setQueue((q) => q.slice(1)), SHOW_MS + LEAVE_MS)
    return () => {
      window.clearTimeout(leave)
      window.clearTimeout(gone)
    }
  }, [current])
  const Icon = current ? ICON[current.kind] : Info
  const leaving = !!current && leavingId === current.id
  return (
    <div role="status" aria-live="polite" className="island-wrap">
      {current && (
        <div key={current.id} className={clsx('island', `island-${current.kind}`, leaving && 'island-leaving')}>
          <Icon className="island-icon h-4 w-4 shrink-0" />
          <span className="island-text">{current.text}</span>
        </div>
      )}
    </div>
  )
}
