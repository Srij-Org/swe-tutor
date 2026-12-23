import type { Page } from '@playwright/test'
import { expect, test } from './app.ts'

type Box = { left: number; top: number; right: number; bottom: number }

/** The box the brain is drawn in, each frame for `ms` (one frame, if 0). Its pixels are read just after it's drawn, as
 * a canvas is blank by the next frame. A row or column counts once enough of it is bright, so drifting embers don't. */
const watch = (page: Page, ms = 0) =>
  page.evaluate((ms) => new Promise<Box[]>((done) => {
    const seen: Box[] = []
    const began = performance.now()
    const look = () => {
      const [w, h] = [innerWidth >> 1, innerHeight >> 1]
      const copy = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!
      copy.drawImage(document.querySelector('canvas')!, 0, 0, w, h)
      const { data } = copy.getImageData(0, 0, w, h)
      const [across, down] = [new Uint32Array(w), new Uint32Array(h)]
      for (let i = 0; i < w * h; i++)
        if (data[4 * i] > data[0] + 12) {
          across[i % w]++
          down[Math.floor(i / w)]++
        }
      const [columns, rows] = [[...across].map((n) => n > h / 60), [...down].map((n) => n > w / 60)]
      if (columns.includes(true) && rows.includes(true))
        seen.push({ left: 2 * columns.indexOf(true), top: 2 * rows.indexOf(true), right: 2 * columns.lastIndexOf(true), bottom: 2 * rows.lastIndexOf(true) })
      if (performance.now() - began < ms || !seen.length) requestAnimationFrame(look)
      else done(seen)
    }
    requestAnimationFrame(look)
  }), ms)

const labels = (page: Page) => page.getByRole('list', { name: 'On your brain' }).getByRole('link')

/** What's wrong with how the brain and its labels sit between the rail and the plan. */
async function misplaced(page: Page) {
  const [brain] = await watch(page)
  return page.evaluate((brain) => {
    const from = document.querySelector('nav[aria-label="Main"]')!.getBoundingClientRect().right
    const to = document.querySelector('h1')!.getBoundingClientRect().left
    const under = [...document.querySelectorAll('[aria-label="On your brain"] a')].map((a) => a.getBoundingClientRect())
    const gap = Math.min(...under.map((l) => l.top)) - brain.bottom
    const wrong: string[] = []
    if (brain.left < from || brain.right > to) wrong.push('the brain is cut off')
    if (brain.right - brain.left < 0.7 * (to - from)) wrong.push('the brain is small')
    if (gap < 0 || gap > 40) wrong.push('the brain isn’t just above its labels')
    under.forEach((a, i) => {
      if (a.left < from || a.right > to) wrong.push(`label ${i + 1} is cut off`)
      for (const b of under.slice(i + 1)) if (a.right > b.left && b.right > a.left && a.bottom > b.top && b.bottom > a.top) wrong.push(`label ${i + 1} is over another`)
    })
    return wrong
  }, brain)
}

async function openToday(page: Page) {
  await page.addInitScript(() => localStorage.setItem('tutor.subject', 'swe')) // not a new device, which asks for everything twice
  await page.goto('/')
  await page.keyboard.press('Escape') // no need to see it start up
  await expect(labels(page)).toHaveCount(3)
}

test('the brain fills the space beside your plan in any window, over labels that never overlap', async ({ page }) => {
  await openToday(page)
  // (The second only moves its space, which stays the same size.)
  for (const [width, height] of [[1440, 900], [1440, 1040], [1024, 768], [2560, 1300], [1280, 720], [1920, 1080]]) {
    await page.setViewportSize({ width, height })
    await expect.poll(() => misplaced(page), `at ${width} by ${height}`).toEqual([])
  }
})

// Three tracks on each half of the brain (brain/layout.ts), for Today's labels to be about.
for (const [half, hot, due, next] of [['left', 'backend', 'ml', 'networking'], ['right', 'databases', 'ai-eng', 'systems']])
  test(`Today’s labels end on what they’re about when that’s on the brain’s ${half} half`, async ({ page }) => {
    let start = ''
    await page.route('**/api/brain', async (route) => {
      const response = await route.fetch()
      const brain = await response.json()
      for (const t of brain.topics)
        Object.assign(t, t.track_id === hot ? { edge: 3, heat: 0.9, cooling: false } : t.track_id === due ? { edge: 2, heat: 0.3, cooling: true } : { edge: 0, heat: 0, cooling: false })
      start = brain.topics.findLast((t: { track_id: string }) => t.track_id === next).id
      await route.fulfill({ response, json: brain })
    })
    await page.route('**/api/today*', async (route) => {
      const response = await route.fetch()
      const today = await response.json()
      await expect.poll(() => start).not.toBe('')
      await route.fulfill({ response, json: { ...today, frontier: [{ ...today.frontier[0], topic_id: start }] } })
    })
    await openToday(page)
    // (A line to something out of sight is dashed, and stops at the brain's edge.)
    const lines = page.getByRole('list', { name: 'On your brain' }).locator('xpath=preceding-sibling::*').locator('line:not([stroke-dasharray])')
    await expect.poll(() => lines.count()).toBeGreaterThanOrEqual(2)
  })

test('the brain glides to the Map and back, never by way of the corner', async ({ page }) => {
  const across = async (ms: number) => (await watch(page, ms)).map(({ left, right }) => (left + right) / 2)
  const atRest = async () => {
    await page.waitForTimeout(700)
    return (await across(0))[0]
  }
  // The Map opens before its topics have come, as when it's the first thing you click.
  let send = () => {}
  const opened = new Promise<void>((resolve) => (send = resolve))
  await page.route('**/api/graph', async (route) => {
    await opened
    await route.continue()
  })
  await openToday(page)
  const today = await atRest()
  const there = across(1000)
  await page.getByRole('link', { name: 'Map', exact: true }).first().click()
  await expect(page.getByRole('status').getByText('Loading the map')).toBeAttached()
  setTimeout(send, 400)
  const way = await there
  const map = await atRest()
  expect(map).toBeGreaterThan(today + 100)
  const back = across(1000)
  await page.goBack()
  way.push(...(await back))
  expect(Math.min(...way)).toBeGreaterThan(today - 30)
  expect(Math.max(...way)).toBeLessThan(map + 30)
  expect(Math.abs((await atRest()) - today)).toBeLessThan(10)
})

test('a label under the brain opens its track on the Map', async ({ page }) => {
  await openToday(page)
  const label = labels(page).first()
  const track = new URL((await label.getAttribute('href'))!, page.url()).searchParams.get('track')
  await label.click()
  await expect(page).toHaveURL(new RegExp(`/map\\?track=${track}$`))
  await expect(page.getByRole('navigation', { name: 'Regions' }).getByRole('button', { pressed: true })).toHaveCount(1)
})
