// The theme: Ember (dark) unless "Light theme" is on (Settings, or More on the phone), and Darkroom
// at night. This browser only, applied before the app's first paint (index.css).
//
// Darkroom puts everything behind a red filter (Darkroom.tsx): blue becomes 0 and green nearly 0,
// in text, the code editor, shaders and images alike. Short-wavelength light suppresses melatonin
// most; red far less (not to zero, so it's dim too). Auto turns it on from 21:00 to 07:00.

const THEME_KEY = 'tutor.theme'
const DARKROOM_KEY = 'tutor.darkroom'

export type DarkroomMode = 'auto' | 'on' | 'off'
export const NIGHT_FROM = 21
export const NIGHT_TO = 7

const BG = { dark: '#0a0606', light: '#faf6f3', darkroom: '#000000' }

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

export function darkroomMode(): DarkroomMode {
  const v = read(DARKROOM_KEY)
  return v === 'on' || v === 'off' ? v : 'auto'
}

/** Whether Darkroom is on at `now` in `mode`: Auto means from NIGHT_FROM to NIGHT_TO, local time. */
export function darkroomOn(now: Date, mode: DarkroomMode): boolean {
  if (mode !== 'auto') return mode === 'on'
  const h = now.getHours()
  return h >= NIGHT_FROM || h < NIGHT_TO
}

/** True while the light palette is showing (not while Darkroom is on: it's always dark underneath). */
export function isLight(): boolean {
  return document.documentElement.dataset.theme === 'light'
}

export function isDarkroom(): boolean {
  return document.documentElement.hasAttribute('data-darkroom')
}

/** Show the saved theme and Darkroom as they should be now. Returns whether anything changed. */
export function applyTheme(now = new Date()): boolean {
  const root = document.documentElement
  const darkroom = darkroomOn(now, darkroomMode())
  const light = lightSaved() && !darkroom
  const changed = darkroom !== isDarkroom() || light !== isLight()
  root.toggleAttribute('data-darkroom', darkroom)
  if (light) root.dataset.theme = 'light'
  else delete root.dataset.theme
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', darkroom ? BG.darkroom : light ? BG.light : BG.dark)
  if (changed) window.dispatchEvent(new Event('tutor:theme'))
  return changed
}

export function setLight(on: boolean) {
  write(THEME_KEY, on ? 'light' : 'dark')
  applyTheme()
}

export function setDarkroomMode(mode: DarkroomMode) {
  write(DARKROOM_KEY, mode)
  applyTheme()
}
