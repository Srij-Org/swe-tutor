import { expect, test } from './app.ts'

// The phone's app in its own mode, beside the Mac's (tests/ui/serve.py): you sign in to it, and it has its own pages
// and only the requests it's allowed (src/swe_tutor/capabilities.py). A refused one is an error on the page.
test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 })

test('a review on a phone, from signing in to what it did', async ({ page, seed }) => {
  const refused: string[] = []
  page.on('response', (r) => r.status() === 403 && refused.push(r.url()))
  const code: string[] = []
  page.on('request', (r) => code.push(/assets\/([A-Z]\w+)-[^/]+\.js$/.exec(r.url())?.[1] ?? ''))

  await page.goto(`http://127.0.0.1:${seed.phone}/`)
  await page.getByLabel('Password').fill('made up for the tests')
  await page.getByRole('button', { name: 'Sign in' }).tap()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  expect(code).not.toContain('Session') // it opens with Today's own code
  await page.evaluate(() => Object.assign(window, { sameWindow: true }))

  await page.getByRole('radio', { name: '5 min', exact: true }).tap()
  await page.getByRole('button', { name: 'Start review' }).tap()
  for (const place of ['1 of 3', '2 of 3', '3 of 3']) {
    await expect(page.getByText(place)).toBeVisible()
    await page.getByRole('radio', { name: 'This one' }).first().tap()
    const sure = page.getByRole('button', { name: 'Fairly sure' })
    await sure.tap()
    await expect(page.getByText('tap again to confirm')).toBeVisible()
    await sure.tap()
    await expect(page.getByText('Correct')).toBeVisible()
    await page.getByRole('button', { name: 'Continue' }).tap()
  }
  await expect(page.getByRole('heading', { name: /confirmed by review$/ })).toBeVisible()
  await expect(page.getByText('100%')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0) // nothing sticks out

  await page.getByRole('link', { name: 'See your topics' }).tap()
  await expect(page.getByRole('heading', { name: 'Topics' })).toBeVisible()
  await page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: 'More' }).tap()
  await page.getByRole('link', { name: 'Stats' }).tap()
  await expect(page.getByRole('heading', { name: 'Stats' })).toBeVisible()
  await expect.poll(() => code).toContain('TopicPage') // nobody has been there: the rest come by themselves
  expect(await page.evaluate(() => 'sameWindow' in window)).toBe(true) // with no update, it never loads again
  expect(refused).toEqual([])
})
