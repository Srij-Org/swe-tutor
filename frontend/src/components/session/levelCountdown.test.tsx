// The countdown beside a question: how many more right answers its level needs, and what else.
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { countdownText, LevelCountdown } from './LevelCountdown'

describe('the level countdown', () => {
  it('says how many more right answers, and what else the level needs', () => {
    expect(countdownText({ level: 2, needed: 2, streak: 0, gate: null })).toBe('2 more right answers')
    expect(countdownText({ level: 2, needed: 1, streak: 2, gate: null })).toBe('1 more right answer')
    expect(countdownText({ level: 2, needed: 1, streak: 1, gate: 'written' })).toBe('1 more right answer · one of them written')
    expect(countdownText({ level: 2, needed: 3, streak: 0, gate: 'concepts', concepts_left: 3 })).toBe('3 more ideas to get right')
    expect(countdownText({ level: 2, needed: 2, streak: 0, gate: 'concepts', concepts_left: 1 })).toBe('2 more right answers, 1 idea still to show')
    expect(countdownText({ level: 3, needed: 1, streak: 1, gate: 'applied', concepts_left: 0 })).toBe('1 more right answer · one of them using the idea')
    expect(countdownText({ level: 3, needed: 2, streak: 0, gate: 'later_day' })).toBe('2 more right answers, then confirm on a later day')
    expect(countdownText({ level: 3, needed: 0, streak: 3, gate: 'later_day' })).toBe('L3 · confirm it on a later day')
    expect(countdownText({ level: 2, learned: true })).toBe('L2 learned')
  })

  it('fills one pip per right answer in a row, out of the most it can take', () => {
    render(<LevelCountdown progress={{ level: 2, needed: 1, streak: 2, gate: null }} />)
    const pips = screen.getByTestId('countdown-pips').children
    expect(pips).toHaveLength(3)
    expect([...pips].filter((p) => p.className.includes('bg-accent'))).toHaveLength(2)
    expect(screen.getByText('1 more right answer').parentElement?.textContent).toBe('Level 2: 1 more right answer')
  })

  it.each([
    [2, /three in a row/, /two right answers/],
    [4, /Level 4 needs right answers on two different days/, /whole pieces of work/],
    [5, /two right answers, to different questions on different days/, /three in a row/],
  ])('explains the rule for the level the question is on: L%i', (level, says, not) => {
    render(<LevelCountdown progress={{ level, needed: 1, streak: 0, gate: null }} />)
    const tip = screen.getByRole('tooltip', { hidden: true }).textContent
    expect(tip).toMatch(says)
    expect(tip).not.toMatch(not)
  })

  it('shows nothing where no level is being learned', () => {
    const { container } = render(<LevelCountdown progress={null} />)
    expect(container.textContent).toBe('')
  })
})
