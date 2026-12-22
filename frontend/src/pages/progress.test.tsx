// Progress: on the Mac, where the brain is drawn, its first screen replays the brain from before your
// first level to today (scrub or play), beside the week's numbers; the charts follow. Elsewhere (the
// phone, the light theme) it opens on the numbers.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const week = { minutes: 90, days: 3, right: 0.8, questions: 20 }
const TODAY = '2026-10-30'

const PROGRESS = {
  hero: { learned: 3, confirmed: 1, this_week: week, last_week: week, right_7d: 0.8, right_prev_7d: 0.7, answers_7d: 20 },
  growth: [{ day: '2026-10-27', learned: 1, confirmed: 0 }, { day: TODAY, learned: 3, confirmed: 1 }],
  estimated_until: null,
  accuracy_weekly: [{ week: '2026-10-26', right: 0.8, count: 20 }],
  lasting: { aim: 0.7, enough: 40, since: '2026-12-18', before: { right: null, count: 0 }, after: { right: null, count: 0 }, levels: [] },
  daily_minutes: [{ day: TODAY, minutes: 30 }],
  best_week: { ...week, week: '2026-10-26' },
  best: [],
  worst: [],
  hard: [],
  tracks: [
    { track_id: 'python', name: 'Python', done: 2, total: 10, depth_fraction: 0.3, levels_left: 20 },
    { track_id: 'systems', name: 'Systems', done: 0, total: 5, depth_fraction: 0, levels_left: 10 },
  ],
  forecast: {
    levels_left: 30, per_week: 1, weeks_at_pace: 30, minutes_per_level: 60, weeks_at_target: 4.3,
    weekly_minutes: 420, minutes_today: 30, default_track: 'systems',
    tracks: [
      { track_id: 'systems', levels_left: 10, recent: 4, per_week: 1, weeks: 10 },
      { track_id: 'python', levels_left: 20, recent: 0, per_week: 0, weeks: null },
    ],
  },
  practice_accuracy: { recent: null, aim: 0.85 },
  facts: {
    total_minutes: 2465, study_days: 63, questions: 1284, first_right: 0.72,
    longest_streak: 12, current_streak: 4, best_hour: { hour: 20, right: 0.81, answers: 140 },
  },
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

    fireEvent.change(day, { target: { value: '1' } }) // one level so far, in one topic
    expect(replay.getByText((_, el) => /^1 level, 1 topic lit$/.test(el?.textContent ?? ''))).toBeTruthy()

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

  it("says when your history didn't load, rather than that you have none, and asks again", async () => {
    const answers = [json({ detail: 'Internal Server Error' }, 500), json(HISTORY)]
    const usual = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => (String(url).endsWith('/brain/history') ? answers.shift()! : usual(url, init)))
    show()
    const replay = within((await screen.findByRole('heading', { name: 'Replay' })).closest('.frame') as HTMLElement)
    fireEvent.click(await replay.findByRole('button', { name: 'Try again' }))
    expect(replay.queryByText(/starts with the first level you learn/)).toBeNull()
    expect(await screen.findByRole('slider', { name: 'Day' })).toBeTruthy()
  })

  it('opens on the numbers where the brain is not drawn', async () => {
    brainView.drawable = false
    show()
    expect(await screen.findByRole('heading', { name: 'Progress' })).toBeTruthy()
    expect(screen.getByText('1 confirmed by a spaced review')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Replay' })).toBeNull()
  })

  it('says when your current track is done at today\'s rate, your weekly target and hours you type', async () => {
    brainView.drawable = false
    show()
    const track = await screen.findByRole('combobox', { name: 'Track' })
    expect((track as HTMLSelectElement).value).toBe('systems') // most learned lately
    const finish = within(track.closest('section') as HTMLElement)
    expect(finish.getByText('about 3 weeks')).toBeTruthy() // 10 levels x 60 min / (30 min x 7 days)
    expect(finish.getByText('about 1 week')).toBeTruthy() // 600 min / 420 a week
    expect(finish.getByText((_, el) => el?.tagName === 'P' && el.textContent === '7 h a week · change')).toBeTruthy()
    const typed = finish.getByRole('textbox', { name: 'Hours a week' })
    fireEvent.change(typed, { target: { value: '2-3' } })
    expect(finish.getByText('about 3–5 weeks')).toBeTruthy() // 600 min at 180 or 120 a week

    fireEvent.change(track, { target: { value: 'python' } })
    expect(finish.getByText('about 7 weeks to 2 months')).toBeTruthy() // 1200 min at 180 or 120 a week
  })

  it('shows a few fun facts', async () => {
    brainView.drawable = false
    show()
    const facts = within((await screen.findByRole('heading', { name: 'Fun facts' })).closest('.frame') as HTMLElement)
    expect(facts.getByText('across 63 days')).toBeTruthy()
    expect(facts.getByText('72% right first go')).toBeTruthy()
    expect(facts.getByText('now 4 days')).toBeTruthy()
    expect(facts.getByText('81% right first go then, over 140 answers')).toBeTruthy()
  })

  it('lists levels taking it slower, with why, and puts one back on the usual pace', async () => {
    brainView.drawable = false
    let unflagged = ''
    let hard = [{ topic_id: 'tool-shell', name: 'The shell', level: 3, track: 'Tooling', reason: '14 answers without learning it', answers: 14, lapses: 0 }]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          unflagged = url
          hard = []
          return json({ ok: true })
        }
        if (url.endsWith('/progress')) return json({ ...PROGRESS, hard })
        return json({})
      }),
    )
    show()
    expect(await screen.findByRole('heading', { name: 'Taking it slower' })).toBeTruthy()
    expect(screen.getByText('The shell L3')).toBeTruthy()
    expect(screen.getByText('Tooling · 14 answers without learning it')).toBeTruthy()
    await expectAccessible()
    fireEvent.click(screen.getByRole('button', { name: 'Back to the usual pace' }))
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Taking it slower' })).toBeNull())
    expect(unflagged).toMatch(/\/topics\/tool-shell\/levels\/3\/hard$/)
  })

  it('counts every day from the first to the last', () => {
    expect(dayRange('2026-10-29', '2026-11-02')).toEqual(['2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02'])
    expect(dayRange(daysBefore(TODAY, 1), TODAY)).toHaveLength(2)
  })
})
