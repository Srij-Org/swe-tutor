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

test('an answer goes when its key is pressed a second time, never for holding it down', async ({ page, seed }) => {
  const sent: string[] = []
  page.on('request', (r) => r.url().endsWith('/answer') && sent.push(r.url()))
  const hold = async (key: string) => {
    for (let i = 0; i < 6; i++) await page.keyboard.down(key) // down again before it's up: the key repeating
    await page.keyboard.up(key)
  }
  await page.goto(`/session/${seed.choices}`)
  const certain = page.getByRole('button', { name: 'Certain' })
  await expect(certain).toBeVisible()
  await page.keyboard.press('a')
  await hold('3')
  await expect(page.getByRole('button', { name: 'Fairly sure' })).toHaveAttribute('aria-pressed', 'true')
  await certain.focus()
  await hold('Enter')
  await expect(certain).toHaveAttribute('aria-pressed', 'true')
  expect(sent).toEqual([])
  await page.keyboard.press('4')
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
  expect(sent).toHaveLength(1)
})

test('the first key after a quiet spell still counts', async ({ page, seed }) => {
  await page.goto(`/session/${seed.untouched}`)
  const option = page.getByRole('radio').first()
  await expect(option).toBeVisible()
  await expect(page.locator('[data-focus="true"]')).toBeVisible() // a few seconds on, what's around it has faded
  await page.keyboard.press('a')
  await expect(option).toBeChecked()
})

test('the model answer to a code question keeps its lines', async ({ page, seed }) => {
  await page.goto(`/session/${seed.change}`)
  const dontKnow = page.getByRole('button', { name: "I don't know" })
  await dontKnow.click()
  await dontKnow.click()
  const answer = page.getByRole('group').filter({ hasText: 'Model answer' })
  await expect(answer).toBeVisible()
  // As it's drawn: text that isn't laid out as code comes back as one line.
  expect(await answer.innerText()).toContain('    for w in text.lower().split():\n        counts[w]')
})
