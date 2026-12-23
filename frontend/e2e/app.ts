import { expect, test as base } from '@playwright/test'

/** A test of the running app: `seed` is what tests/ui/serve.py made for it (session ids, by name), and an error
 * thrown in the page fails it. The browser has been here before: one that hasn't draws its first page twice, the
 * second time once it's told which subject you're in. */
export const test = base.extend<{ seed: Record<string, number> }>({
  seed: async ({ request }, provide) => provide(await (await request.get('/seed.json')).json()),
  page: async ({ page }, provide) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript(() => localStorage.getItem('tutor.subject') ?? localStorage.setItem('tutor.subject', 'swe'))
    await provide(page)
    expect(errors, 'errors thrown in the page').toEqual([])
  },
})
export { expect }
