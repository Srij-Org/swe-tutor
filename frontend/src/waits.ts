// How long things you wait for usually take here, so the next wait can say. The last 20 of each kind are kept on this
// device: it's what you waited, close calls marked twice and all, and the server isn't asked.

const KEY = 'tutor.waits'
const KEEP = 20
/** Fewer than this say little about the next. */
const ENOUGH = 3
/** Sooner than this, it was there already: nothing was written or marked, so it says nothing of the next that has to be. */
const AT_ONCE_MS = 1000

function kept(): Record<string, unknown> {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}
const of = (kind: string, all = kept()) => (Array.isArray(all[kind]) ? (all[kind] as number[]) : [])

/** One of this kind took this long. */
export function noteWait(kind: string, ms: number) {
  if (ms < AT_ONCE_MS) return
  const all = kept()
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...all, [kind]: [...of(kind, all), Math.round(ms)].slice(-KEEP) }))
  } catch {
    // nowhere to keep it: the next says nothing of how long
  }
}

/** Runs it, noting how long it took if it worked. */
export async function timed<T>(kind: string, run: () => Promise<T>): Promise<T> {
  const start = performance.now()
  const out = await run()
  noteWait(kind, performance.now() - start)
  return out
}

/** What one usually comes to, in seconds: the middle one of those kept (a slow one doesn't move it), or `guess` until
 * there have been a few. */
export function usualWait(kind: string, guess?: number): number | undefined {
  const took = [...of(kind)].sort((a, b) => a - b)
  return took.length < ENOUGH ? guess : took[Math.floor(took.length / 2)] / 1000
}

/** A length of time as "usually about …" says it; '' for one too short to mention. */
export function inWords(seconds: number): string {
  if (seconds < 2.5) return ''
  if (seconds < 50) return `${seconds < 12 ? Math.round(seconds) : Math.round(seconds / 5) * 5} seconds`
  const minutes = Math.round(seconds / 60)
  return minutes <= 1 ? 'a minute' : `${minutes} minutes`
}
