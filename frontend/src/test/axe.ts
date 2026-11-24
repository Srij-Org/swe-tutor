// axe-core in jsdom: the WCAG A/AA rules that don't need layout. Colour contrast and target size
// need a real browser (jsdom draws nothing), so the browser scan covers those.
import axe from 'axe-core'
import { expect } from 'vitest'

export async function expectAccessible(root: Element = document.body) {
  const result = await axe.run(root, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
    rules: { 'color-contrast': { enabled: false }, 'target-size': { enabled: false } },
  })
  const found = result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)
  expect(found).toEqual([])
}
