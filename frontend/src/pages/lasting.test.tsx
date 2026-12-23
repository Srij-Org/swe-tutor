// "Do your levels last?" on Progress: the first written review of each level, for ones learned since the
// rules for learning a level got stricter, beside the ones from before.
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { ProgressData } from '../api'
import { shortDay } from '../components/charts'
import { expectAccessible } from '../test/axe'
import { Lasting } from './Progress'

const none = { right: null, count: 0 }
const level = (n: number, before = none as object, after = none as object) => ({ level: n, before, after })
const LASTING = {
  aim: 0.7, enough: 40, since: '2026-12-18', before: { right: 0.64, count: 25 }, after: none,
  levels: [level(1, { right: 0.786, count: 14 }), level(2, { right: 0.5, count: 8 }), level(3, { right: 0.333, count: 3 }), level(4), level(5)],
}
const show = (lasting: object) => render(<Lasting lasting={{ ...LASTING, ...lasting } as unknown as ProgressData['lasting']} />, { wrapper: MemoryRouter })
const day = shortDay('2026-12-18')

describe('do your levels last', () => {
  it('compares levels learned since the rules changed with the ones before, and says how many reviews it takes', async () => {
    show({})
    expect(screen.getByRole('heading', { name: 'Do your levels last?' })).toBeTruthy()
    expect(screen.getByText('0 of about 40 reviews: that many will say whether the stricter rules work')).toBeTruthy()
    expect(screen.getByText('64%')).toBeTruthy()
    expect(screen.getByText('of 25 reviews, under the easier rules')).toBeTruthy()
    const chart = screen.getByRole('img').getAttribute('aria-label')!
    expect(chart).toContain(`before ${day}: L1 79% of 14, L2 50% of 8, L3 33% of 3`)
    expect(chart).toContain('aim of 70%')
    const rows = within(screen.getByRole('table', { hidden: true })).getAllByRole('row', { hidden: true }).map((r) => r.textContent)
    expect(rows).toEqual([`LevelBefore ${day}Since`, 'L179% of 14–', 'L250% of 8–', 'L333% of 3–', 'All64% of 25–'])
    await expectAccessible()
  })

  it('says the rules can stay at the aim, and what to try under it, once there are enough', () => {
    const { unmount } = show({ after: { right: 0.35, count: 20 } })
    expect(screen.getByText(/of 20 reviews so far: about 40 will say/)).toBeTruthy() // too few to judge yet
    unmount()
    const good = show({ after: { right: 0.7, count: 40 } })
    expect(screen.getByText('of 40 reviews: the stricter rules work, so they can stay')).toBeTruthy()
    good.unmount()
    show({ after: { right: 0.65, count: 43 } })
    expect(screen.getByText('of 43 reviews, under 70%: a level should take more right answers to learn')).toBeTruthy()
  })

  it('has no comparison for someone who started since, and nothing until a first written review', () => {
    const { unmount } = show({ before: none, after: { right: 0.75, count: 4 }, levels: [level(1, none, { right: 0.75, count: 4 }), level(2)] })
    expect(screen.queryByText(new RegExp(day))).toBeNull()
    expect(screen.getByText('of 4 reviews so far: about 40 will say whether your levels last')).toBeTruthy()
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('L1 75% of 4')
    unmount()
    show({ before: none })
    expect(document.body.textContent).toBe('')
  })
})
