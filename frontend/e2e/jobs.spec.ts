import { expect, test } from './app.ts'

/** What the server says of a long job, made up: a real one asks Claude. */
const job = {
  id: 'research1', kind: 'curriculum_research', about: 'swe', subject: 'swe', title: '', keep: true, seen: false, result: null,
  started: new Date(Date.now() - 90_000).toISOString(), finished: new Date().toISOString(), state: 'failed', error: 'Claude is busy. Try again.', code: 'llm',
}
const idea = (id: number) => ({
  id, title: `Lesson idea ${id}`, covers: ['One thing', 'Another'], level: 2, status: 'suggested', fit: 'new', topic: null, new_topic: 'Timeouts', track: 'Networking',
  checks_first: 0, extended: false, best_after: [], sources: [{ kind: 'request', id, title: '', why: 'You asked for it.', points: [] }],
})

test('the header takes you to the part of a page a long job is on, and it stays there while what’s above it loads', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('tutor.subject', 'swe')) // not a new device, which asks for everything twice
  let seen = false
  await page.route('**/api/jobs**', (route) => {
    seen ||= route.request().method() === 'POST'
    return route.fulfill({ json: [{ ...job, seen }] })
  })
  let load = () => {}
  const held = new Promise<void>((go) => (load = go))
  await page.route('**/api/lesson-suggestions', async (route) => {
    await held
    await route.fulfill({ json: [1, 2, 3, 4, 5, 6].map(idea) }) // taller than the window
  })
  await page.goto('/progress')
  const header = page.getByRole('button', { name: /^In the background/ })
  await header.click()
  await page.getByRole('menuitem', { name: /^Curriculum research/ }).click()
  const why = page.getByRole('main').getByText('Claude is busy. Try again.')
  await expect(why).toBeInViewport()
  load()
  await expect(page.getByText('Lesson idea 6')).toBeAttached()
  await expect(why).toBeInViewport()
  await expect(page.getByText('Lesson idea 1')).not.toBeInViewport()
  await expect(header).toHaveCount(0) // you've seen how it went
  await page.mouse.move(700, 500)
  await page.mouse.wheel(0, -5000) // and the page is yours again
  await expect(page.getByText('Lesson idea 1')).toBeInViewport()
})
