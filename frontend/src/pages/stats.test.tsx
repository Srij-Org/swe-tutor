// Progress → Memory and calibration, and the phone's whole Stats page with spend: each chart says what
// it shows in words, with its numbers a table away, and the calibration marks are read out, not just drawn.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Stats } from '../api'
import { expectAccessible } from '../test/axe'
import { StatsPage } from './Stats'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const STATS: Stats = {
  calibration: [
    { confidence: 1, label: 'Guessing', count: 4, accuracy: 0.25, expected: 0.25 },
    { confidence: 3, label: 'Fairly sure', count: 30, accuracy: 0.63, expected: 0.75 },
  ],
  activity: [
    { day: '2026-11-20', questions: 12, correct: 9, reviews: 3 },
    { day: '2026-11-21', questions: 0, correct: 0, reviews: 0 },
  ],
  retention: { reviews_30d: 3, review_success: 1, units: 16, avg_retrievability: 0.83 },
  tracks: [],
  weak_spots: [{ topic_id: 'net-tcp-udp', name: 'TCP and UDP', weight: 7 }],
  spend: { by_day: [{ day: '2026-11-20', usd: 0.42 }], by_purpose: { grade: 0.3, batch: 0.12 }, month_total: 0.42 },
  budget: { spent: 0.42, budget: 20, warn: false, exceeded: false },
  streak: 2,
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => json(STATS)))
})

function show(part: 'memory' | 'all') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <StatsPage part={part} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Memory and calibration', () => {
  it('says each chart in words, and reads the calibration marks out', async () => {
    show('memory')
    expect(await screen.findByRole('img', { name: /Questions per day over the last 30 days: 12 in all, 3 of them reviews, on 1 days/ })).toBeTruthy()
    expect(screen.getByText('Show as a table')).toBeTruthy()
    expect(screen.getByText(/well calibrated: 75%/)).toBeTruthy()
    expect(screen.getByText(/30 answers/)).toBeTruthy()
    // Topics needing work are on Progress → Growth, and spend in Settings: not here as well.
    expect(screen.queryByText('Weak spots')).toBeNull()
    expect(screen.queryByText('API spend per day')).toBeNull()
    await expectAccessible()
  })
})

describe('Spend on the phone', () => {
  it('says the spend chart in words and names each purpose', async () => {
    show('all')
    expect(await screen.findByRole('img', { name: /API spend per day over the last 30 days: \$0\.42 in all/ })).toBeTruthy()
    expect(screen.getByText('Questions written overnight (half price)')).toBeTruthy()
    await expectAccessible()
  })
})
