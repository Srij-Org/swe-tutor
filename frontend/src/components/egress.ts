// The shared database's free monthly allowance (db/meter.py), in words, and how often pages may ask.
import type { StatusData } from '../api'

/** "0.42 GB", "13.28 GB", "5 GB"; small amounts in MB. */
export function gb(bytes: number): string {
  if (bytes < 10_000_000) return `${+(bytes / 1e6).toFixed(1)} MB`
  return `${+(bytes / 1e9).toFixed(2)} GB`
}

/** "2 January", from a date or a time. */
export function day(iso: string): string {
  const d = iso.length === 10 ? new Date(`${iso}T12:00:00`) : new Date(iso)
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
}

/** How often the status and the menu's numbers are asked for: in saver mode, much less. */
export function pollEvery(what: 'status' | 'phone-status' | 'pulse', s: StatusData | undefined): number {
  if (s?.egress?.saver) return what === 'pulse' ? 1_800_000 : 300_000
  return { status: 60_000, 'phone-status': 120_000, pulse: 300_000 }[what]
}
