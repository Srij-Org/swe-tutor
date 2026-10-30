// The theme: dark (Ember brain) unless "Light theme" is on (Settings, or More on the phone). This
// browser only, applied before the app's first paint (index.css).

const THEME_KEY = 'tutor.theme'

const BG = { dark: '#0d0b0a', light: '#efebe6' }

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // applies for this visit only
  }
}

export function lightSaved(): boolean {
  return read(THEME_KEY) === 'light'
}

/** True while the light palette is showing. */
export function isLight(): boolean {
  return document.documentElement.dataset.theme === 'light'
}

/** Show the saved theme. Returns whether anything changed. */
export function applyTheme(): boolean {
  const root = document.documentElement
  const light = lightSaved()
  const changed = light !== isLight()
  if (light) root.dataset.theme = 'light'
  else delete root.dataset.theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? BG.light : BG.dark)
  if (changed) window.dispatchEvent(new Event('tutor:theme'))
  return changed
}

export function setLight(on: boolean) {
  write(THEME_KEY, on ? 'light' : 'dark')
  applyTheme()
}
