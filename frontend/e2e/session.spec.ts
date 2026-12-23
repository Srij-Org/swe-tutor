import type { Locator } from '@playwright/test'
import { expect, test } from './app.ts'

declare global {
  interface Window {
    whiteHot: number
  }
}

test('what you learned flares in the brain when a session ends', async ({ page, seed }) => {
  // The most white-hot pixels in any frame the brain has drawn. Embers are orange: only a flare goes white. Read
  // just after each frame is drawn (a canvas is blank by the next one), as a flash is too short for screenshots.
  await page.addInitScript(() => {
    window.whiteHot = 0
    const copy = new OffscreenCanvas(1440, 900).getContext('2d', { willReadFrequently: true })!
    const next = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (draw) =>
      next((now) => {
        draw(now)
        for (const brain of document.querySelectorAll('canvas')) {
          copy.clearRect(0, 0, 1440, 900)
          copy.drawImage(brain, 0, 0, 1440, 900)
          const { data } = copy.getImageData(0, 0, 1440, 900)
          let white = 0
          for (let i = 0; i < data.length; i += 4) if (data[i + 1] > 190) white++
          window.whiteHot = Math.max(window.whiteHot, white)
        }
      })
  })
  await page.goto(`/session/${seed.finished}`)
  await expect(page.getByRole('heading', { name: '3 levels learned' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.whiteHot), { timeout: 8000 }).toBeGreaterThan(5)
})

test('an answer goes when its key is pressed a second time, never for holding it down', async ({ page, seed }) => {
  const sent: string[] = []
  page.on('request', (r) => r.url().endsWith('/answer') && sent.push(r.url()))
  const hold = async (key: string) => {
    for (let i = 0; i < 6; i++) await page.keyboard.down(key) // down again before it's up: the key repeating
    await page.keyboard.up(key)
  }
  await page.goto(`/session/${seed.choices}`)
  const certain = page.getByRole('button', { name: 'Certain' })
  await expect(certain).toBeVisible()
  await page.keyboard.press('a')
  await hold('3')
  await expect(page.getByRole('button', { name: 'Fairly sure' })).toHaveAttribute('aria-pressed', 'true')
  await certain.focus()
  await hold('Enter')
  await expect(certain).toHaveAttribute('aria-pressed', 'true')
  expect(sent).toEqual([])
  await page.keyboard.press('4')
  await expect(page.getByRole('button', { name: 'Continue' })).toBeVisible()
  expect(sent).toHaveLength(1)
})

test('the first key after a quiet spell still counts', async ({ page, seed }) => {
  await page.goto(`/session/${seed.untouched}`)
  const option = page.getByRole('radio').first()
  await expect(option).toBeVisible()
  await expect(page.locator('[data-focus="true"]')).toBeVisible() // a few seconds on, what's around it has faded
  await page.keyboard.press('a')
  await expect(option).toBeChecked()
})

test('the model answer to a code question keeps its lines', async ({ page, seed }) => {
  await page.goto(`/session/${seed.change}`)
  const dontKnow = page.getByRole('button', { name: "I don't know" })
  await dontKnow.click()
  await dontKnow.click()
  const answer = page.getByRole('group').filter({ hasText: 'Model answer' })
  await expect(answer).toBeVisible()
  // As it's drawn: text that isn't laid out as code comes back as one line.
  expect(await answer.innerText()).toContain('    for w in text.lower().split():\n        counts[w]')
})

test('your code is beside the model answer, and above it when there is no room', async ({ page, seed }) => {
  await page.goto(`/session/${seed.answered}`)
  await page.locator('.monaco-editor').first().click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('# counted')
  await expect(page.getByRole('button', { name: 'Fairly sure' })).toBeEnabled() // typed faster than the page draws
  for (const key of ['ControlOrMeta+Enter', '3', '3']) await page.keyboard.press(key)
  const [yours, model] = ['Yours', 'Model answer'].map((name) => page.getByRole('region', { name }))
  await expect(yours.locator('mark')).toHaveText(['for w in text.split():', '# counted'])
  await expect(model.locator('mark')).toHaveText(['for w in text.lower().split():'])
  const [left, right] = [(await yours.boundingBox())!, (await model.boundingBox())!]
  expect(right.x).toBeGreaterThan(left.x + left.width)
  // The lines they share sit level.
  const last = async (side: Locator) => (await side.getByText('return counts').boundingBox())!.y
  await expect.poll(async () => Math.abs((await last(yours)) - (await last(model)))).toBeLessThan(1)
  await page.setViewportSize({ width: 700, height: 900 })
  const [above, below] = [(await yours.boundingBox())!, (await model.boundingBox())!]
  expect(below.y).toBeGreaterThan(above.y + above.height)
  expect(below.x).toBe(above.x)
})

test('how sure you are is one row of equal buttons', async ({ page, seed }) => {
  await page.goto(`/session/${seed.editor}`)
  const sure = page.getByRole('group', { name: 'How sure are you?' }).getByRole('button')
  await expect(sure).toHaveCount(4)
  const boxes = await Promise.all((await sure.all()).map((button) => button.boundingBox()))
  for (const box of boxes) {
    expect(box!.y).toBe(boxes[0]!.y)
    expect(box!.width).toBeCloseTo(boxes[0]!.width, 0)
  }
})

test('lines are put in order by dragging them', async ({ page, seed }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }) // each line is where it's going at once
  await page.goto(`/session/${seed.order}`)
  const middle = async (of: Locator, down = 0) => {
    const box = (await of.boundingBox())!
    return [box.x + box.width / 2, box.y + box.height / 2 + down] as const
  }
  const line = (text: string) => page.getByRole('button', { name: text, exact: true })
  const drag = async (text: string, to: readonly [number, number], esc = false) => {
    await page.mouse.move(...(await middle(line(text))))
    await page.mouse.down()
    await page.mouse.move(...to, { steps: 8 })
    if (esc) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  const order = page.getByRole('list', { name: 'Your program (in order)' }).getByRole('button')
  const [name, hello, bye] = ["greeting = 'Hello'", 'print(greeting)', "print('Bye')"]

  const empty = page.getByText('Drag lines here, or click them.')
  await drag(hello, await middle(empty), true) // Esc: it goes back
  await drag(bye, await middle(empty))
  await expect(order).toHaveText([bye])
  await drag(bye, await middle(page.getByText('Lines (click or drag to add)'))) // out again
  await drag(hello, await middle(empty))
  await expect(order).toHaveText([hello])
  await drag(bye, await middle(line(hello), 30)) // below it
  await expect(order).toHaveText([hello, bye])
  await drag(name, await middle(line(hello), -10)) // above
  await expect(order).toHaveText([name, hello, bye])
  await expect(line(name)).toBeFocused()

  await drag(name, await middle(line(bye), 10), true)
  await expect(order).toHaveText([name, hello, bye])
  await drag(name, await middle(line(bye), 10))
  await expect(order).toHaveText([hello, bye, name])
  await drag(bye, await middle(page.getByText('Every line is placed.')))
  await expect(order).toHaveText([hello, name])
  await expect(page.getByRole('list', { name: 'Lines to place' }).getByRole('button')).toHaveText([bye])
})
