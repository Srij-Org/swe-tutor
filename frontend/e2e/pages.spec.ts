import { expect, test } from './app.ts'

test('a LeetCode problem to solve again shows its whole name', async ({ page }) => {
  await page.goto('/practice/leetcode')
  const due = page.locator('.frame').filter({ has: page.getByRole('heading', { name: 'Re-solve from scratch' }) })
  const names = due.getByRole('link').locator('span')
  await expect(names).toHaveCount(3)
  expect(await names.evaluateAll((all) => all.filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.textContent))).toEqual([])
})

test('the light theme is light from the first paint, before the app runs', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tutor.theme', 'light'))
  await page.route('**/assets/*.js', (route) => route.abort())
  await page.goto('/')
  const ground = (el: Element) => getComputedStyle(el).backgroundColor
  expect(await page.locator('html').evaluate(ground)).toBe('rgb(239, 235, 230)')
  expect(await page.locator('body').evaluate(ground)).toBe('rgb(239, 235, 230)')
})
