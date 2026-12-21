// Theory lessons list the research they rest on, each finding labelled with how well it holds up.
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { kindLabel } from '../../labels'
import { Findings } from './LessonStep'

describe('Findings', () => {
  it('labels each finding with how well it holds up', () => {
    render(
      <Findings findings={[
        { claim: 'Testing yourself beats rereading.', source: 'Dunlosky et al., 2013', strength: 'established' },
        { claim: 'Power poses raise testosterone.', source: 'Ranehill et al., 2015', strength: 'failed_to_replicate' },
      ]} />,
    )
    const section = screen.getByRole('region', { name: 'What the evidence says' })
    const items = within(section).getAllByRole('listitem')
    expect(items[0].textContent).toContain('Well established')
    expect(items[0].textContent).toContain('(Dunlosky et al., 2013)')
    expect(items[1].textContent).toContain("Didn't replicate")
  })

  it('shows nothing without findings', () => {
    const { container } = render(<Findings findings={[]} />)
    expect(container.innerHTML).toBe('')
  })

  it('names the theory question kinds plainly', () => {
    expect(kindLabel('critique')).toBe('Judge the argument')
    expect(kindLabel('argue')).toBe('Build an argument')
  })
})
