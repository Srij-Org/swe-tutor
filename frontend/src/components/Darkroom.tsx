// Keeps Darkroom on time: Auto turns it on at 21:00 and off at 07:00 (theme.ts), checked every
// minute and whenever the app comes back to the front. The red filter itself is CSS
// (:root[data-darkroom]::after in index.css), so it's there from the first paint.
import { useEffect } from 'react'
import { applyTheme, darkroomMode, isDarkroom } from '../theme'
import { island } from './Island'

export function DarkroomClock() {
  useEffect(() => {
    const check = () => {
      if (applyTheme() && darkroomMode() === 'auto') {
        island(isDarkroom() ? "Darkroom on: it's night, so the screen goes red" : 'Darkroom off: good morning', 'night')
      }
    }
    const timer = window.setInterval(check, 60_000)
    const visible = () => document.visibilityState === 'visible' && check()
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])
  return null
}
