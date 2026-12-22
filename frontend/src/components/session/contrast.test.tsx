// "Tell them apart": each situation matched to one of the confusable ideas, then marked situation by situation.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import type { ItemPayload } from '../../api'
import { kindLabel } from '../../labels'
import { hasAnswer, ItemInput, toResponse, type Draft } from './ItemInputs'

const item = {
  id: 1, kind: 'contrast', prompt: 'For each situation, which protocol fits?', level: 1, difficulty: 2,
  choices: ['TCP', 'UDP'], cases: ['A bank transfer that must arrive in order.', 'A live call where late audio is useless.'],
} as unknown as ItemPayload

function Harness({ marked }: { marked?: boolean }) {
  const [draft, setDraft] = useState<Draft>(marked ? { answers: [0, 0] } : {})
  return (
    <>
      <ItemInput item={item} draft={draft} setDraft={setDraft} disabled={!!marked}
        correctCases={marked ? [0, 1] : undefined} caseWhy={marked ? ['Order matters.', 'A late packet is worthless.'] : undefined} />
      <p data-testid="ready">{String(hasAnswer(item, draft))}</p>
      <p data-testid="response">{JSON.stringify(toResponse(item, draft))}</p>
    </>
  )
}

describe('tell them apart', () => {
  it('needs every situation matched before it can be sent', () => {
    render(<Harness />)
    expect(kindLabel('contrast')).toBe('Tell them apart')
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Situation 1' })).getByRole('radio', { name: 'TCP' }))
    expect(screen.getByTestId('ready').textContent).toBe('false')
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Situation 2' })).getByRole('radio', { name: 'UDP' }))
    expect(screen.getByTestId('ready').textContent).toBe('true')
    expect(JSON.parse(screen.getByTestId('response').textContent!)).toEqual({ answers: [0, 1] })
    expect(within(screen.getByRole('radiogroup', { name: 'Situation 2' })).getByRole('radio', { name: 'UDP' }).getAttribute('aria-checked')).toBe('true')
  })

  it('reads each situation, idea and reason as written: code as code, not in backticks', () => {
    const coded = { ...item, cases: ['`x = []` is shared.', 'It is `None`.'], choices: ['`global`', 'Default'] } as ItemPayload
    const { container } = render(
      <ItemInput item={coded} draft={{ answers: [0, 1] }} setDraft={() => {}} disabled correctCases={[0, 1]} caseWhy={['One `list` for all.', '']} />,
    )
    expect([...container.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['x = []', 'global', 'list', 'None', 'global'])
    expect(container.textContent).not.toContain('`')
  })

  it('moves between a situation\'s ideas with the arrow keys', () => {
    render(<Harness />)
    const row = within(screen.getByRole('radiogroup', { name: 'Situation 1' }))
    row.getByRole('radio', { name: 'TCP' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(row.getByRole('radio', { name: 'UDP' }))
    expect(JSON.parse(screen.getByTestId('response').textContent!)).toEqual({ answers: [1, null] })
  })

  it('shows, once marked, the right idea for each situation and why', () => {
    render(<Harness marked />)
    const second = screen.getByRole('radiogroup', { name: 'Situation 2' })
    expect(within(second).getByRole('radio', { name: 'UDP' }).className).toContain('text-good')
    expect(within(second).getByRole('radio', { name: 'TCP' }).className).toContain('text-bad')
    expect(screen.getByText('A late packet is worthless.')).toBeTruthy()
  })
})
