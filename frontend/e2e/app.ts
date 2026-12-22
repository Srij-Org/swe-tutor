import { expect, test as base } from '@playwright/test'

/** A test of the running app: `seed` is what tests/ui/serve.py made for it (session ids, by name), and an error
 * thrown in the page fails it. */
export const test = base.extend<{ seed: Record<string, number> }>({
  seed: async ({ request }, provide) => provide(await (await request.get('/seed.json')).json()),
  page: async ({ page }, provide) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await provide(page)
    expect(errors, 'errors thrown in the page').toEqual([])
  },
})
export { expect }
