// "Fewer animations" (Settings): this browser only, applied before the first paint. Turns motion
// off as macOS's Reduce motion does (index.css, :root[data-calm]).

const CALM_KEY = 'tutor.calm'

export function calmSaved(): boolean {
  try {
    return localStorage.getItem(CALM_KEY) === '1'
  } catch {
    return false
  }
}

export function setCalm(on: boolean) {
  document.documentElement.toggleAttribute('data-calm', on)
  try {
    localStorage.setItem(CALM_KEY, on ? '1' : '0')
  } catch {
    // applies for this visit only
  }
  window.dispatchEvent(new Event('tutor:calm'))
}

/** Motion is on: neither Reduce motion (macOS, iOS) nor "Fewer animations". */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined') return false
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false
  return !document.documentElement.hasAttribute('data-calm')
}
