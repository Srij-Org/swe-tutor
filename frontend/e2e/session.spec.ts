import { expect, test } from './app.ts'

declare global {
  interface Window {
    whiteHot: number
  }
}

test('what you learned flares in the brain when a session ends', async ({ page, seed }) => {
  // The most white-hot pixels in any frame the brain has drawn. Embers are orange: only a flare goes white. Read
  // just after each frame is drawn (a canvas is blank by the next one), as a flash is too short for screenshots.
  await page.addInitScript(() => {
    window.whiteHot = 0
    const copy = new OffscreenCanvas(1440, 900).getContext('2d', { willReadFrequently: true })!
    const next = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (draw) =>
      next((now) => {
        draw(now)
        for (const brain of document.querySelectorAll('canvas')) {
          copy.clearRect(0, 0, 1440, 900)
          copy.drawImage(brain, 0, 0, 1440, 900)
          const { data } = copy.getImageData(0, 0, 1440, 900)
          let white = 0
          for (let i = 0; i < data.length; i += 4) if (data[i + 1] > 190) white++
          window.whiteHot = Math.max(window.whiteHot, white)
        }
      })
  })
  await page.goto(`/session/${seed.finished}`)
  await expect(page.getByRole('heading', { name: '3 levels learned' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.whiteHot), { timeout: 8000 }).toBeGreaterThan(5)
})
