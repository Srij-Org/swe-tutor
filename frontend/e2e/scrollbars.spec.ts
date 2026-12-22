import { expect, test } from './app.ts'

// Playwright hides scrollbars, and a Mac with a trackpad floats them over the page: here they take up room, as
// they do with a mouse. (In its own file: a browser started another way needs one.)
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

test('a page that scrolls is as wide as one that does not', async ({ page }) => {
  const room = () => page.locator('main#content').evaluate((m) => ({ scrolls: m.scrollHeight > m.clientHeight, width: m.clientWidth }))
  await page.goto('/practice/leetcode')
  await page.addStyleTag({ content: '* { scrollbar-color: auto !important } *::-webkit-scrollbar { width: 12px !important }' })
  await expect.poll(async () => (await room()).scrolls).toBe(true)
  const long = (await room()).width
  await page.getByRole('link', { name: 'Map' }).click()
  await expect(page.getByRole('radio', { name: 'Graph' })).toBeVisible()
  await expect.poll(room).toEqual({ scrolls: false, width: long })
})
