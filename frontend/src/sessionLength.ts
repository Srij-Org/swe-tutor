// The session length last chosen on Today (engine/session.py SESSION_LENGTHS); null is the full session.
import { duration } from './customSession'

export const LENGTH_KEY = 'tutor.sessionMinutes'

export function savedLength(): number | null {
  try {
    const v = localStorage.getItem(LENGTH_KEY)
    return v === null || v === 'full' ? null : Number(v) || null
  } catch {
    return null
  }
}

/** "about 30 min": a plan's estimate, to the nearest 5 minutes (it's rough). */
export function about(minutes: number): string {
  return `about ${duration(minutes < 8 ? Math.max(1, minutes) : Math.round(minutes / 5) * 5)}`
}
