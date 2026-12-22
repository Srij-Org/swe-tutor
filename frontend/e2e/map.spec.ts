import type { Page } from '@playwright/test'
import { expect, test } from './app.ts'

const topics = (page: Page) => page.locator('.react-flow__node')
const openGraph = (page: Page) => page.getByRole('radio', { name: 'Graph' }).click()

test('the Graph opens on what you can start next, and shows the whole map when asked', async ({ page }) => {
  await page.goto('/map')
  await openGraph(page)
  await expect(topics(page).filter({ hasText: 'Next' }).first()).toBeInViewport()
  await page.keyboard.press('0')
  for (const end of [topics(page).first(), topics(page).last()]) await expect(end).toBeInViewport()
})

test('topics that unlock while the Graph is shut get their own places on it', async ({ page }) => {
  await page.goto('/map')
  await openGraph(page)
  await expect(topics(page).first()).toBeVisible()
  const before = await topics(page).count()
  const later = await (await page.request.get('/api/graph')).json()
  for (const t of later.topics.slice(-3)) t.state = 'frontier'
  await page.route('**/api/graph', (route) => route.fulfill({ json: later }))
  await page.getByRole('link', { name: 'Today' }).click()
  await expect(page.getByRole('heading', { name: 'Your frontier' })).toBeVisible()
  await page.getByRole('link', { name: 'Map' }).click()
  await openGraph(page)
  await expect.poll(() => topics(page).count()).toBeGreaterThan(before)
  const places = await topics(page).evaluateAll((all) => all.map((t) => (t as HTMLElement).style.transform))
  expect(new Set(places).size).toBe(places.length)
})

test('a double-click on the brain opens the topic you clicked', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }) // the brain still moves to the topic you click, but in one step
  await page.goto('/map')
  // Along the middle of the brain until the pointer is over a topic.
  const over = () => page.evaluate(() => [...document.querySelectorAll('canvas')].some((c) => c.style.cursor === 'pointer'))
  let x = 600
  await expect
    .poll(async () => {
      x = x < 840 ? x + 20 : 600
      await page.mouse.move(x, 420)
      return over()
    }, { intervals: [50] })
    .toBe(true)
  await page.mouse.click(x, 420)
  const clicked = await page.getByRole('heading', { level: 3 }).innerText()
  await page.mouse.down({ clickCount: 2 }) // (mouse.click with a count of 2 would click twice more)
  await page.mouse.up({ clickCount: 2 })
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(clicked)
})
