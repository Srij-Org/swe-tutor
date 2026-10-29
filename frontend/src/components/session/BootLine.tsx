import { useEffect, useState } from 'react'
import { motionAllowed } from '../../calm'

/** A session's first line, typed out like a terminal starting up (about a second), then a caret
 * that blinks a few times and rests. All at once with motion off. */
export function BootLine({ text }: { text: string }) {
  const [shown, setShown] = useState(() => (motionAllowed() ? 0 : text.length))
  useEffect(() => {
    if (shown >= text.length) return
    const timer = window.setTimeout(() => setShown((n) => n + 1), 900 / text.length)
    return () => window.clearTimeout(timer)
  }, [shown, text.length])
  return (
    <p className="boot-line mb-5" aria-label={text}>
      <span aria-hidden>{text.slice(0, shown)}</span>
      <span className="caret" aria-hidden />
    </p>
  )
}
