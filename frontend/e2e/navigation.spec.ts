import type { Page } from '@playwright/test'
import { expect, test } from './app.ts'

/** Opens a page and goes on to the Map: whether that loaded the app again, rather than only changing page. */
async function reloadsOnTheWayToTheMap(page: Page) {
  const known = page.waitForResponse('**/api/status')
  await page.goto('/plan/rhythm')
  await known
  const before = await page.evaluateHandle(() => document)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map', exact: true }).click() // (Plan links to it too)
  await expect(page).toHaveURL(/\/map$/)
  return before.evaluate((d) => d !== document).catch(() => true) // gone with its page
}

test('changing page loads the app again only once a newer build is being served', async ({ page }) => {
  expect(await reloadsOnTheWayToTheMap(page)).toBe(false)
  const status = await (await page.request.get('/api/status')).json() // (once, so no answer is still being read as the test ends)
  await page.route('**/api/status', (route) => route.fulfill({ json: { ...status, build: '/assets/index-newer.js' } }))
  expect(await reloadsOnTheWayToTheMap(page)).toBe(true)
})

test('a page’s code comes when you point at a link to it, and no sooner', async ({ page }) => {
  const code: string[] = []
  page.on('request', (r) => code.push(/assets\/([A-Z]\w+)-[^/]+\.js$/.exec(r.url())?.[1] ?? ''))
  await page.goto('/practice/leetcode')
  const map = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Map', exact: true })
  await expect(map).toBeVisible()
  await expect(page.locator('main details').first()).toBeVisible()
  expect(code).toContain('Practice')
  expect(code.filter((name) => ['MapPage', 'Today', 'Session', 'Settings', 'Plan'].includes(name))).toEqual([])
  await map.hover()
  await expect.poll(() => code).toContain('MapPage')
  await expect(page).toHaveURL(/\/practice\/leetcode$/)
})

test('a page whose file has gone since an update loads the new version, at the page you asked for', async ({ page }) => {
  await page.goto('/practice/leetcode')
  const rail = page.getByRole('navigation', { name: 'Main' })
  await expect(page.locator('main details').first()).toBeVisible()
  await page.evaluate(() => Object.assign(window, { sameWindow: true }))
  await page.route('**/assets/Plan-*.js', (r) => r.fulfill({ status: 404 }))
  await rail.getByRole('link', { name: 'Plan', exact: true }).click()
  await expect(page.getByRole('heading', { name: "This page didn't load" })).toBeVisible() // still gone after a reload: it says so, once
  await expect(page).toHaveURL(/\/plan\/rhythm$/)
  expect(await page.evaluate(() => 'sameWindow' in window)).toBe(false)
  await page.unroute('**/assets/Plan-*.js')
  await page.getByRole('button', { name: 'Reload' }).click()
  await expect(page.getByLabel(/Weekly study target/)).toBeVisible()
})

test('a page rises in, and a click while it does still counts', async ({ page }) => {
  const middle = async (name: string) => {
    const link = page.getByRole('link', { name, exact: true }).first()
    await expect(link).toBeVisible() // (some come once it's known what your subject has)
    const box = (await link.boundingBox())!
    return [box.x + box.width / 2, box.y + box.height / 2] as const
  }
  await page.goto('/practice/library')
  await middle('Interviews') // the last of the rail to come: nothing in it moves after
  const [inPage, inRail] = [await middle('LeetCode'), await middle('Plan')]
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/claude$/)
  for (const [link, tab, then, end] of [['Practice', '/practice/leetcode', inPage, /leetcode$/], ['Progress', '/progress/memory', inRail, /plan\/rhythm$/]] as const) {
    await page.getByRole('link', { name: link, exact: true }).click()
    await page.waitForSelector(`main a[href="${tab}"]`, { state: 'attached' }) // the next page is there, and still rising
    await page.mouse.click(...then)
    await expect(page).toHaveURL(end)
  }
})

test('a number just typed into a setting is saved, even if you reload before it says so', async ({ page }) => {
  await page.goto('/plan/rhythm')
  const target = page.getByLabel(/Weekly study target/)
  await target.fill('455')
  await page.reload()
  await expect(target).toHaveValue('455')
  await target.fill('460')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.reload()
  await expect(target).toHaveValue('460')
})

test('a section opens from its address, with its place in the menu in view in any window', async ({ page }) => {
  for (const [width, height] of [[1440, 900], [600, 800]]) {
    await page.setViewportSize({ width, height })
    await page.goto('/settings/about')
    const menu = page.getByRole('navigation', { name: 'Settings sections' })
    await expect(menu.getByRole('link', { name: 'About' })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('heading', { name: 'Quit', exact: true })).toBeVisible()
    expect(await page.locator('main#content').evaluate((m) => m.scrollWidth - m.clientWidth)).toBe(0) // only the menu goes sideways
  }
})

test('a question whose editor can’t load keeps the rest, and offers a reload', async ({ page, seed }) => {
  await page.route('**/assets/CodeEditor-*.js', (r) => r.abort())
  await page.goto(`/session/${seed.editor}`)
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible()
  await expect(page.getByText('so it ignores upper and lower case')).toBeVisible()
  await page.unroute('**/assets/CodeEditor-*.js')
  await page.getByRole('button', { name: 'Reload' }).click()
  await expect(page.locator('.monaco-editor').first()).toBeVisible()
})

test('the Map shows the graph when the brain can’t load, and the brain once it can', async ({ page }) => {
  await page.route('**/assets/scene-*.js', (r) => r.abort())
  await page.goto('/map')
  await expect(page.getByRole('alert')).toContainText("The brain didn't load")
  await expect(page.getByRole('application', { name: 'Topics, and what each needs' })).toBeVisible()
  await page.unroute('**/assets/scene-*.js')
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('html[data-brain-held]')).toBeAttached() // drawn, and yours to turn
  await expect(page.getByRole('navigation', { name: 'Regions' })).toBeVisible()
})

test('Page Down moves a topic page, and Back returns to your place on it', async ({ page }) => {
  await page.goto('/practice/leetcode')
  await page.getByRole('button', { name: 'Jump to a page or topic' }).click()
  await page.keyboard.type('strings and formatting')
  await expect(page.getByRole('option', { name: 'Strings and formatting' })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: 'Strings and formatting' })).toBeVisible()
  const place = () => page.locator('main#content').evaluate((m) => m.scrollTop)
  await page.keyboard.press('PageDown')
  await expect.poll(place).toBeGreaterThan(300)
  const needed = page.locator('.frame').filter({ has: page.getByRole('heading', { name: 'Prerequisites' }) }).getByRole('link').first()
  await needed.scrollIntoViewIfNeeded()
  const before = await place()
  await needed.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Strings and formatting' })).toHaveCount(0)
  await expect.poll(place).toBe(0)
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Strings and formatting' })).toBeVisible()
  await expect.poll(place).toBe(before)
})

test('Back finds a long list as you left it: what you had opened, and your place in it', async ({ page }) => {
  await page.goto('/practice/leetcode')
  const patterns = page.locator('main details')
  await expect(patterns.nth(5)).toBeAttached()
  const count = await patterns.count()
  for (const n of [count - 3, count - 1]) await patterns.nth(n).locator('summary').click()
  const opened = () => patterns.evaluateAll((all) => all.map((d) => (d as HTMLDetailsElement).open))
  const place = () => page.locator('main#content').evaluate((m) => m.scrollTop)
  const topic = patterns.last().locator('a[href^="/topic/"]').last()
  await topic.scrollIntoViewIfNeeded()
  const [before, open] = [await place(), await opened()]
  expect(before).toBeGreaterThan(500)
  await topic.click()
  await expect(page).toHaveURL(/\/topic\//)
  await expect.poll(place).toBe(0)
  await page.goBack()
  await expect(patterns).toHaveCount(count)
  await expect.poll(place).toBe(before)
  expect(await opened()).toEqual(open)
})

test('the trail goes back up, and ⌘K starts with where you were', async ({ page }) => {
  await page.goto('/topic/py-strings')
  const trail = page.getByRole('navigation', { name: 'Where you are' })
  await expect(trail).toContainText('Strings and formatting')
  await expect(page).toHaveTitle(/^Strings and formatting – .+ – Map – Personal Tutor$/)
  await trail.getByRole('link').last().click() // its track
  await expect(page).toHaveURL(/\/map\?track=python$/)
  await expect(trail.locator('[aria-current="page"]')).toHaveText(/Programming foundations/)
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByRole('option').first()).toContainText('Strings and formatting')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/topic\/py-strings$/)
})

test('the tutor on a topic page has the keyboard while it’s open, and stays in view as you scroll', async ({ page }) => {
  await page.goto('/topic/py-strings')
  const open = page.getByRole('button', { name: 'Ask', exact: true })
  await open.click()
  const box = page.getByPlaceholder(/Ask about/)
  await expect(box).toBeFocused()
  await page.locator('main#content').evaluate((m) => (m.scrollTop = 500))
  await expect(box).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(box).toHaveCount(0)
  await expect(open).toBeFocused()
})
