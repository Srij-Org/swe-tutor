// Small pieces of wording shared across pages.

/** "1 thing", "3 things": the count with its noun, plural unless it's one (`many` for an irregular one). */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** The day it is where you are, as YYYY-MM-DD (`toISOString` gives London's winter day: some evenings, the wrong one). */
export function localDay(d = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** Days from now until then, as you'd count them on a calendar: 0 later today, 1 tomorrow. */
export function daysUntil(iso: string, now = new Date()): number {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  return Math.round((midnight(new Date(iso)) - midnight(now)) / 86_400_000) // (rounded: a day the clocks change isn't 24 hours)
}

/** When a review falls due, as you'd say it. */
export function when(iso: string): string {
  if (new Date(iso).getTime() <= Date.now()) return 'due now'
  const days = daysUntil(iso)
  return days === 0 ? 'later today' : days === 1 ? 'tomorrow' : `in ${days} days`
}

/** A length of time as a clock shows it: m:ss, or h:mm:ss over an hour. */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** A question's words on one line, for a list of them: its code left out, its maths drawn in the line. */
export function oneLine(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\$\$\s*([\s\S]*?)\s*\$\$/g, '$$$1$$')
    .replace(/\s+/g, ' ')
    .trim()
}
