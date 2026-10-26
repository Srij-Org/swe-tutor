// The theme: dark unless "Light theme" is on (Settings, or More on the phone). This browser only,
// applied before the first paint (index.css, :root[data-theme="light"]).

const THEME_KEY = 'tutor.theme'

export function lightSaved(): boolean {
  try {
    return localStorage.getItem(THEME_KEY) === 'light'
  } catch {
    return false
  }
}

export function setLight(on: boolean) {
  if (on) document.documentElement.dataset.theme = 'light'
  else delete document.documentElement.dataset.theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', on ? '#f6f6f8' : '#08090d')
  try {
    localStorage.setItem(THEME_KEY, on ? 'light' : 'dark')
  } catch {
    // applies for this visit only
  }
  window.dispatchEvent(new Event('tutor:theme'))
}
