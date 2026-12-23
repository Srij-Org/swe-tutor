// The pictures a help card can carry: a trace you step through (guessing the next state first where
// it asks), and a small chart with its numbers in a table.
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { HelpChart as Chart, HelpTrace } from '../../api'
import { expectAccessible } from '../../test/axe'
import HelpChart from './HelpChart'
import { TraceStepper } from './HelpVisuals'

const trace: HelpTrace = {
  title: 'Two appends',
  columns: ['command', 'log.txt'],
  steps: [
    { label: 'start', state: { command: '', 'log.txt': '(missing)' }, note: 'No file yet.', predict: '' },
    { label: 'first', state: { command: 'echo a >> log.txt', 'log.txt': 'a' }, note: '>> created it.', predict: 'What does log.txt hold now?' },
    { label: 'second', state: { command: 'echo b >> log.txt', 'log.txt': 'a, b' }, note: 'Added at the end.', predict: '' },
  ],
}

const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1) // under the header

describe('a trace', () => {
  it('starts on the first state, asks for a guess before a step that wants one, and marks what changed', async () => {
    render(<TraceStepper trace={trace} />)
    expect(rows()).toHaveLength(1)
    expect(screen.getByText('No file yet.')).toBeTruthy()
    expect(screen.getByText('Step 1 of 3')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Next/ }))
    expect(screen.getByText('What does log.txt hold now?')).toBeTruthy() // asked before it's shown
    expect(rows()).toHaveLength(1)
    fireEvent.change(screen.getByRole('textbox', { name: /Your guess/ }), { target: { value: 'a' } })
    fireEvent.click(screen.getByRole('button', { name: /Show the step/ }))
    expect(rows()).toHaveLength(2)
    expect(screen.getByText(/You guessed: a/)).toBeTruthy()
    expect(screen.getByText('>> created it.')).toBeTruthy()
    const changed = rows()[1].querySelectorAll('[data-changed]')
    expect([...changed].map((c) => c.textContent)).toEqual(['echo a >> log.txt', 'a'])

    fireEvent.click(screen.getByRole('button', { name: /Next/ })) // no guess asked: straight on
    expect(rows()).toHaveLength(3)
    expect(screen.getByText('Step 3 of 3')).toBeTruthy()
    expect((screen.getByRole('button', { name: /Next/ }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    expect(rows()).toHaveLength(2)
    await expectAccessible()
  })

  it('Back while it is asking only puts the question away', () => {
    render(<TraceStepper trace={{ ...trace, steps: [trace.steps[0], { ...trace.steps[2] }, { ...trace.steps[1], label: 'third' }] }} />)
    fireEvent.click(screen.getByRole('button', { name: /Next/ })) // straight on: no question
    fireEvent.click(screen.getByRole('button', { name: /Next/ })) // the third one asks first
    expect(rows()).toHaveLength(2)
    expect(screen.getByText('What does log.txt hold now?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    expect(screen.queryByText('What does log.txt hold now?')).toBeNull()
    expect(rows()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /Back/ }))
    expect(rows()).toHaveLength(1)
  })

  it('shows every step at once when you want', () => {
    render(<TraceStepper trace={trace} />)
    fireEvent.click(screen.getByRole('button', { name: /Show every step/ }))
    expect(rows()).toHaveLength(3)
    expect(screen.queryByRole('textbox', { name: /Your guess/ })).toBeNull()
  })
})

describe('a chart', () => {
  const chart: Chart = {
    kind: 'line',
    x_label: 'n',
    y_label: 'steps',
    log_y: true,
    series: [
      { name: 'O(n)', points: [[1, 1], [10, 10], [100, 100]] },
      { name: 'O(n²)', points: [[1, 1], [10, 100], [0, 0]] },
    ],
    notice: 'The square pulls away fast.',
  }

  it('says what it shows, and keeps its numbers in a table by x', async () => {
    render(<HelpChart chart={chart} />, { wrapper: MemoryRouter })
    expect(screen.getByRole('img', { name: /steps against n: O\(n\) and O\(n²\)\. The square pulls away fast\./ })).toBeTruthy()
    expect(screen.getByText('The square pulls away fast.')).toBeTruthy()
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['n', 'O(n)', 'O(n²)'])
    expect(within(table).getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual(['111', '1010100', '100100'])
    await expectAccessible()
  })
})
