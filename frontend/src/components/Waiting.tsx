// What a wait on Claude says: what's happening, how long that usually takes here (waits.ts), and more if it runs long.
import { useEffect, useState } from 'react'
import { inWords, usualWait } from '../waits'

/** `now` is what's happening, with no full stop: how long it usually takes comes after it. The others are for when
 * there's something better to say than that it's slow. */
export type Say = { now: string; slow?: string; long?: string }

/** Marking an answer. */
export const MARKING: Say = {
  now: 'Marking your answer',
  slow: 'Still marking: longer answers and close calls take a little while.',
  long: 'Still marking. Your answer is kept here: it can take a minute or two when Claude is busy.',
}
/** The interviewer, over your answer or your plan. */
export const THINKING: Say = {
  now: 'The interviewer is thinking',
  slow: 'Still thinking: a long answer takes a little while to read.',
  long: 'Still thinking. What you wrote is kept here: it can take a minute or two when Claude is busy.',
}

/** The words, `seconds` in, for a wait that usually takes `usual`. (Past about ten seconds people need to hear that it's
 * still working, and past a minute what's become of what they gave it: NN/g. Later for what usually takes longer.) */
export function waitingText(seconds: number, say: Say, usual?: number): string {
  const known = usual !== undefined
  if (seconds >= Math.max(60, 3 * (usual ?? 0))) return say.long ?? `Still going${known ? ', and much slower than usual' : ''}: Claude may be busy.`
  if (seconds >= Math.max(10, 1.5 * (usual ?? 0))) return say.slow ?? `Still going: this ${known ? 'is taking longer than usual' : 'can take a little while'}.`
  const about = known && inWords(usual)
  return about ? `${say.now}, usually about ${about}.` : `${say.now}…`
}

const secondsSince = (at: number) => Math.max(0, Math.floor((Date.now() - at) / 1000))

/** Whole seconds since `on` turned on, or since `since` (one that began before this was on screen); 0 while it's off.
 * A new `restart` counts again from 0 (a request sent again). */
export function useSeconds(on: boolean, since?: string, restart?: unknown): number {
  const [seconds, setSeconds] = useState(() => (since ? secondsSince(Date.parse(since)) : 0))
  useEffect(() => {
    const start = since ? Date.parse(since) : Date.now()
    setSeconds(secondsSince(start))
    if (!on) return
    const timer = setInterval(() => setSeconds(secondsSince(start)), 1000)
    return () => clearInterval(timer)
  }, [on, since, restart])
  return on ? seconds : 0
}

/** A wait's words as it goes on, while `on`, and how many seconds it's been. `kind` is what `timed` notes it under;
 * `guess` is how long one usually takes, in seconds, until a few of yours say. */
export function useWaiting(on: boolean, kind: string, say: Say, { guess, since, restart }: { guess?: number; since?: string; restart?: unknown } = {}) {
  const seconds = useSeconds(on, since, restart)
  return { text: on ? waitingText(seconds, say, usualWait(kind, guess)) : '', seconds }
}

/** The line under a button that's waiting on Claude, while it is. (What it waits for is `timed` under the same `kind`.) */
export function Waiting({ kind, say, guess, className = 'text-sm text-muted' }: { kind: string; say: Say; guess?: number; className?: string }) {
  const { text } = useWaiting(true, kind, say, { guess })
  return <p role="status" className={className}>{text}</p>
}
