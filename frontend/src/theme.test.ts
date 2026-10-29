// Darkroom: red on black at night (from 21:00 to 07:00 when automatic), over whichever theme is chosen.
import { afterEach, describe, expect, it } from 'vitest'
import { applyTheme, darkroomOn, isDarkroom, isLight, setDarkroomMode, setLight } from './theme'

const at = (h: number, m = 0) => new Date(2026, 9, 29, h, m)

afterEach(() => {
  localStorage.clear()
  document.documentElement.removeAttribute('data-darkroom')
  delete document.documentElement.dataset.theme
})

describe('Darkroom', () => {
  it('comes on at 9pm and goes off at 7am when automatic', () => {
    expect(darkroomOn(at(20, 59), 'auto')).toBe(false)
    expect(darkroomOn(at(21), 'auto')).toBe(true)
    expect(darkroomOn(at(2, 30), 'auto')).toBe(true)
    expect(darkroomOn(at(6, 59), 'auto')).toBe(true)
    expect(darkroomOn(at(7), 'auto')).toBe(false)
  })

  it('stays as you set it when on or off', () => {
    expect(darkroomOn(at(12), 'on')).toBe(true)
    expect(darkroomOn(at(23), 'off')).toBe(false)
  })

  it('is always dark underneath, and the light theme comes back after', () => {
    setLight(true)
    setDarkroomMode('off')
    expect(isLight()).toBe(true)
    setDarkroomMode('on')
    expect(isDarkroom() && !isLight()).toBe(true)
    expect(document.querySelector('meta[name="theme-color"]')).toBeNull() // jsdom has no head meta: no error either
    setDarkroomMode('auto')
    applyTheme(at(12))
    expect(isDarkroom()).toBe(false)
    expect(isLight()).toBe(true)
  })

  it('says when it changed, so the light behind pages can re-read its colours', () => {
    let heard = 0
    const on = () => heard++
    window.addEventListener('tutor:theme', on)
    expect(applyTheme(at(22))).toBe(true)
    expect(applyTheme(at(23))).toBe(false)
    window.removeEventListener('tutor:theme', on)
    expect(heard).toBe(1)
  })
})
