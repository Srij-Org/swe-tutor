// The theme: dark unless the light theme is chosen, saved in this browser, and announced when it
// changes so canvases and the code editor can re-read their colours.
import { afterEach, describe, expect, it } from 'vitest'
import { applyTheme, isLight, lightSaved, setLight } from './theme'

afterEach(() => {
  localStorage.clear()
  delete document.documentElement.dataset.theme
})

describe('theme', () => {
  it('is dark until the light theme is chosen, and remembers the choice', () => {
    applyTheme()
    expect(isLight()).toBe(false)
    setLight(true)
    expect(isLight()).toBe(true)
    expect(lightSaved()).toBe(true)
    setLight(false)
    expect(isLight()).toBe(false)
  })

  it('says when it changed, and only then', () => {
    let heard = 0
    const on = () => heard++
    window.addEventListener('tutor:theme', on)
    setLight(true)
    expect(applyTheme()).toBe(false)
    setLight(false)
    window.removeEventListener('tutor:theme', on)
    expect(heard).toBe(2)
  })

  it('leaves no Darkroom behind', () => {
    setLight(true)
    expect(document.documentElement.hasAttribute('data-darkroom')).toBe(false)
  })
})
