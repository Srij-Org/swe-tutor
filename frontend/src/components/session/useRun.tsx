// Trying an answer without submitting it (Run, Run tests, Try it): one way for every kind that can.
import { useState, type ReactNode } from 'react'
import { ErrorBox } from '../ui'

export type Run<T> = { running: boolean; error: unknown; result: T | null; stale: boolean; run: (send: () => Promise<T>) => Promise<void> }

/** `run` sends the answer to be tried. What came back stays up while you change the answer, `stale` as
 * soon as it's about something else than what's in the box now (undo the change and it's current again). */
export function useRun<T>(answer: unknown): Run<T> {
  const now = JSON.stringify(answer) ?? ''
  const [last, setLast] = useState<{ result: T; of: string } | null>(null)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const run = async (send: () => Promise<T>) => {
    setRunning(true)
    setError(null)
    try {
      setLast({ result: await send(), of: now })
    } catch (e) {
      setError(e)
    } finally {
      setRunning(false)
    }
  }
  return { running, error, result: last?.result ?? null, stale: last !== null && last.of !== now, run }
}

/** Under the button: why it couldn't run, or what it showed (`children` draws it). */
export function Ran<T>({ run, children }: { run: Run<T>; children: (result: T) => ReactNode }) {
  return (
    <>
      {run.error != null && <ErrorBox error={run.error} />}
      {run.result !== null && (
        <div className="space-y-1.5">
          {run.stale && <p className="text-xs text-warn">From before your last change: run it again to see what it does now.</p>}
          {children(run.result)}
        </div>
      )}
    </>
  )
}
