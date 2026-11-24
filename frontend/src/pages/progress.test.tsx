// Progress: on the Mac, where the brain is drawn, its first screen replays the brain from before your
// first level to today (scrub or play), beside the week's numbers; the charts follow. Elsewhere (the
// phone, the light theme) it opens on the numbers.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainData, ProgressData } from '../api'
import type { BrainHistory } from '../brain/replay'
import { daysBefore } from '../brain/replay'
import { dayRange } from '../components/progress/BrainReplay'
import { ProgressPage } from './Progress'
import { expectAccessible } from '../test/axe'

const brainView = vi.hoisted(() => ({ drawable: true }))
vi.mock('../brain/stage', async (original) => ({
  ...(await original<typeof import('../brain/stage')>()),
  useBrainDrawable: () => brainView.drawable,
}))

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
const week = { minutes: 90, days: 3, right: 0.8, questions: 20 }
const TODAY = '2026-10-30'

const PROGRESS = {
  hero: { learned: 3, confirmed: 1, this_week: week, last_week: week, right_7d: 0.8, right_prev_7d: 0.7, answers_7d: 20 },
  growth: [{ day: '2026-10-27', learned: 1, confirmed: 0 }, { day: TODAY, learned: 3, confirmed: 1 }],
  estimated_until: null,
  accuracy_weekly: [{ week: '2026-10-26', right: 0.8, count: 20 }],
  daily_minutes: [{ day: TODAY, minutes: 30 }],
  best_week: { ...week, week: '2026-10-26' },
  best: [],
  worst: [],
  tracks: [],
  milestones: [{ label: 'First level learned', day: '2026-10-27' }],
  time_by_kind: [],
  correct_score: 0.8,
} as unknown as ProgressData

const topic = (id: string, name: string, edge: number) => ({
  id, name, track_id: 'python', edge, target: 3, state: 'learning', heat: 0.5, recall: 0.9, cooling: false, added_on: null,
})
const BRAIN = {
  tracks: [], edges: [], summary: { lit: 2, total: 3, cooling: 0 },
  topics: [topic('py-loops', 'Loops', 2), topic('py-gen', 'Generators', 1), topic('py-async', 'Async', 0)],
} as unknown as BrainData
const HISTORY: BrainHistory = {
  today: TODAY,
  events: [
    { topic: 'py-loops', level: 1, kind: 'learned', day: '2026-10-27' },
    { topic: 'py-loops', level: 2, kind: 'learned', day: '2026-10-28' },
    { topic: 'py-gen', level: 1, kind: 'learned', day: '2026-10-28' },
  ],
}

beforeEach(() => {
  brainView.drawable = true
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/progress')) return json(PROGRESS)
      if (url.endsWith('/brain/history')) return json(HISTORY)
      if (url.endsWith('/brain')) return json(BRAIN)
      return json({})
    }),
  )
})

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ProgressPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Progress', () => {
  it('replays the brain: before the first level it is dark, and each day says what it lit', async () => {
    show()
    const day = await screen.findByRole('slider', { name: 'Day' })
    expect(day.getAttribute('aria-valuetext')).toBe('today')
    expect(day.getAttribute('max')).toBe('4') // 26th (dark) to the 30th
    expect(screen.getAllByText('Today').length).toBeGreaterThan(0)

    const replay = within(screen.getByRole('heading', { name: 'Replay' }).closest('.frame') as HTMLElement)
    fireEvent.change(day, { target: { value: '0' } })
    expect(replay.getByText((_, el) => el?.textContent === '0 levels, 0 topics lit')).toBeTruthy()
    expect(replay.queryByText('First level learned')).toBeNull()

    fireEvent.change(day, { target: { value: '2' } })
    expect(replay.getByText('+ Loops, Generators')).toBeTruthy()
    expect(replay.getByText((_, el) => el?.textContent === '3 levels, 2 topics lit')).toBeTruthy()
    expect(replay.getByText('First level learned')).toBeTruthy()
  })

  it('passes axe: charts, bars and the replay read as words', async () => {
    show()
    await screen.findByRole('slider', { name: 'Day' })
    await expectAccessible()
  })

  it('plays from the first day, and pauses', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Play the replay' }))
    expect(screen.getByRole('slider', { name: 'Day' }).getAttribute('value')).toBe('0')
    fireEvent.click(screen.getByRole('button', { name: 'Pause the replay' }))
    expect(screen.getByRole('button', { name: 'Play the replay' })).toBeTruthy()
  })

  it('opens on the numbers where the brain is not drawn', async () => {
    brainView.drawable = false
    show()
    expect(await screen.findByRole('heading', { name: 'Progress' })).toBeTruthy()
    expect(screen.getByText('1 confirmed by a spaced review')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Replay' })).toBeNull()
  })

  it('counts every day from the first to the last', () => {
    expect(dayRange('2026-10-29', '2026-11-02')).toEqual(['2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02'])
    expect(dayRange(daysBefore(TODAY, 1), TODAY)).toHaveLength(2)
  })
})
