// The week's pace on Today, a hint when nothing new came in a week, and resting levels.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { PaceLine } from './PaceLine'

const now = new Date('2026-10-29T12:00:00')
const show = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>)

describe('pace on Today', () => {
  it('counts the week, and says nothing more when new topics are coming', () => {
    show(<PaceLine pace={{ new_topics: 2, levels: 5, new_recently: true }} resting={[]} now={now} />)
    expect(screen.getByText(/This week:/).textContent).toBe('This week: 2 new topics · 5 levels learned')
    expect(screen.queryByText(/No new topic/)).toBeNull()
    expect(screen.queryByText(/Resting/)).toBeNull()
  })

  it('hints when a week passed without a new topic, and lists resting levels with when they come back', () => {
    show(
      <PaceLine
        pace={{ new_topics: 0, levels: 1, new_recently: false }}
        resting={[
          { topic_id: 'tool-shell', name: 'Terminal and shell basics', level: 3, until: '2026-10-31T12:00:00', reason: 'struggle' },
          { topic_id: 'net-dns', name: 'DNS', level: 2, until: '2026-10-30T00:00:00', reason: 'today' },
          { topic_id: 'be-resilience', name: 'Resilience', level: 4, until: '2026-10-30T00:00:00', reason: 'confirm' },
          { topic_id: 'db-indexes', name: 'Indexes', level: 2, until: '2026-10-29T18:00:00', reason: 'struggle' },
        ]}
        now={now}
      />,
    )
    expect(screen.getByText(/This week:/).textContent).toBe('This week: 0 new topics · 1 level learned')
    expect(screen.getByText(/No new topic in the last week/)).toBeTruthy()
    const shell = screen.getByRole('link', { name: 'Terminal and shell basics L3' })
    expect(shell.getAttribute('href')).toBe('/topic/tool-shell')
    expect(shell.parentElement!.textContent).toMatch(/back Sat with a new lesson/)
    expect(screen.getByRole('link', { name: 'DNS L2' }).parentElement!.textContent).toMatch(/back tomorrow\)/)
    expect(screen.getByRole('link', { name: 'Indexes L2' }).parentElement!.textContent).toMatch(/back later today with a new lesson/)
    expect(screen.getByRole('link', { name: 'Resilience L4' }).parentElement!.textContent).toMatch(
      /right today, asked again from tomorrow\)/,
    )
  })
})
