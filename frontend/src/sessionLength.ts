// The session length last chosen on Today (engine/session.py SESSION_LENGTHS); null is the full session.

export const LENGTH_KEY = 'tutor.sessionMinutes'

export function savedLength(): number | null {
  try {
    const v = localStorage.getItem(LENGTH_KEY)
    return v === null || v === 'full' ? null : Number(v) || null
  } catch {
    return null
  }
}
