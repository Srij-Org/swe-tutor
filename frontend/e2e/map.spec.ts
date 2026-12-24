import type { Page } from '@playwright/test'
import { expect, test } from './app.ts'

const topics = (page: Page) => page.locator('.react-flow__node')
const place = (page: Page) => page.locator('main#content').evaluate((m) => m.scrollTop)

/** The topic picked on the Graph, and how far it stands from its card, once the Graph has stopped moving. (Just after
 * a key it's still the one before, and then it glides.) */
const picked = (page: Page) =>
  page.evaluate(() => new Promise<{ name: string; gap: number }>((done) => {
    let [was, still] = ['', 0]
    const look = () => {
      const topic = document.getElementById(document.querySelector('.react-flow')!.getAttribute('aria-activedescendant') ?? '')
      const now = topic ? `${topic.id} ${topic.getBoundingClientRect().x} ${topic.getBoundingClientRect().y}` : ''
      still = now && now === was ? still + 1 : 0
      was = now
      if (still < 10) return void requestAnimationFrame(look)
      const card = document.querySelector('aside')!
      done({ name: card.querySelector('h3')!.textContent!, gap: card.getBoundingClientRect().left - topic!.getBoundingClientRect().right })
    }
    look()
  }))

test('the Graph opens on what you can start next, all of it in sight and readable, and shows the whole map when asked', async ({ page }) => {
  await page.goto('/map?view=graph')
  await expect(page.getByText(/ready to start, with what each builds on/)).toBeVisible()
  const cramped = await page.evaluate(() => {
    const frame = document.querySelector('.react-flow')!.getBoundingClientRect()
    return [...document.querySelectorAll<HTMLElement>('.react-flow__node')].flatMap((node) => {
      const [box, name] = [node.getBoundingClientRect(), node.querySelector<HTMLElement>('.font-medium')!]
      const size = (parseFloat(getComputedStyle(name).fontSize) * box.width) / node.offsetWidth
      const inside = box.left >= frame.left && box.right <= frame.right && box.top >= frame.top && box.bottom <= frame.bottom
      return inside && size >= 12 ? [] : [`${name.textContent}: ${size}px, ${inside ? 'in' : 'out of'} sight`]
    })
  })
  expect(cramped).toEqual([])
  expect(await topics(page).count()).toBeGreaterThan(5)
  await page.keyboard.press('0')
  await expect(page.getByText(/^All \d+ topics\.$/)).toBeVisible()
  for (const end of [topics(page).first(), topics(page).last()]) await expect(end).toBeInViewport()
})

test('topics you start while the Graph is shut get their own places on it, and Back finds it as you left it', async ({ page }) => {
  await page.goto('/map?view=graph&show=mine')
  await expect(topics(page).first()).toBeVisible()
  const before = await topics(page).count()
  const later = await (await page.request.get('/api/graph')).json()
  for (const t of later.topics.filter((t: { edge: number }) => t.edge === 0).slice(-3)) Object.assign(t, { edge: 1, state: 'learning' })
  await page.route('**/api/graph', (route) => route.fulfill({ json: later }))
  await page.getByRole('link', { name: 'Today' }).click()
  await expect(page.getByRole('heading', { name: 'Your frontier' })).toBeVisible()
  await page.goBack()
  await expect.poll(() => topics(page).count()).toBe(before + 3)
  const places = await topics(page).evaluateAll((all) => all.map((t) => (t as HTMLElement).style.transform))
  expect(new Set(places).size).toBe(places.length)
})

test('the Graph takes one press of Tab to pass; its arrows go from topic to topic, clear of the card, and Enter opens one', async ({ page }) => {
  await page.goto('/map?view=graph')
  await expect(topics(page).first()).toBeVisible()
  await page.getByRole('application').focus()
  const inGraph = () => page.evaluate(() => !!document.activeElement!.closest('.react-flow'))
  await page.keyboard.press('Tab')
  expect(await inGraph()).toBe(false)
  await page.keyboard.press('Shift+Tab')
  expect(await inGraph()).toBe(true)
  const been: string[] = []
  for (const key of ['ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowUp']) {
    await page.keyboard.press(key)
    const { name, gap } = await picked(page)
    expect(gap, `${name} from its card`).toBeGreaterThan(0)
    been.push(name)
  }
  expect(new Set(been).size).toBeGreaterThan(2)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(been.at(-1)!)
})

test('Back finds the List as you left it: the tracks you opened, and how far down you were', async ({ page }) => {
  await page.goto('/map?view=list')
  await page.getByRole('button', { name: 'Open all' }).click()
  await page.evaluate(async () => void (await document.fonts.ready)) // until then long names take a second line, and rows move
  const row = page.locator('a[data-row]').nth(-25)
  await row.scrollIntoViewIfNeeded()
  const before = await place(page)
  expect(before).toBeGreaterThan(1000)
  await row.click()
  await expect(page).toHaveURL(/\/topic\//)
  await expect.poll(() => place(page)).toBe(0)
  await page.goBack()
  await expect.poll(() => place(page)).toBe(before)
  await expect(page.getByRole('button', { name: 'Fold all' })).toBeVisible()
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
