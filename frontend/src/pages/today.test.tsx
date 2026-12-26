// Today, beside the brain: the launch block says what today's session holds, Enter starts it when
// nothing else has the keyboard, and the counter under the brain says how much of it is lit.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type BrainData, type Today } from '../api'
import { TodayPage } from './Today'
import { expectAccessible } from '../test/axe'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const TODAY = {
  streak: 3, minutes_today: 0, minutes_this_week: 40, weekly_target_minutes: 300, due_reviews: 9, due_tomorrow: 2,
  frontier: [{ topic_id: 'py-gen', name: 'Generators', level: 1, target: 3, testout_level: 3, track: 'Python', in_progress: false, toward_goal: false }],
  goals: [], open_session: null, diagnosed_tracks: [], tracks: [], leetcode_due: 0, leetcode_next: [], project: null,
  path_next: null, budget: { spent: 0, budget: 20, warn: false, exceeded: false }, api_key: true, onboarded: true,
  topics_done: 0, topics_total: 3, pace: null, resting: [],
} as unknown as Today

const BRAIN = { tracks: [], topics: [], edges: [], summary: { lit: 61, total: 224, cooling: 9 } } as unknown as BrainData

let graphWaits = false
let features: string[]
let posted: string[]
let written: unknown[] // which sessions it had written ahead
let today: Today
let plan: { minutes?: number; quick?: boolean }
const fetchToday = (t: Today) => (today = t)

beforeEach(() => {
  posted = []
  written = []
  today = TODAY
  plan = {}
  localStorage.clear()
  graphWaits = false
  features = ['leetcode', 'projects']
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (url.endsWith('/prepare')) written.push(JSON.parse(String(init.body)))
        else posted.push(url)
        return json({ session_id: 42 })
      }
      if (url.endsWith('/status')) return json({ features })
      if (url.endsWith('/today')) return json(today)
      if (url.endsWith('/brain')) return json(BRAIN)
      if (url.includes('/catchups')) return json([])
      if (url.endsWith('/graph')) return graphWaits ? new Promise<Response>(() => {}) : json({ tracks: [], topics: [], edges: [] })
      if (url.endsWith('/progress')) return json({ hero: { this_week: { learned: 4 } }, daily_minutes: [] })
      if (url.includes('/prepare')) return json({ total_steps: 0, ready_steps: 0, ...plan })
      return json({})
    }),
  )
})

function show(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<TodayPage />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Today', () => {
  it('has no LeetCode, projects or coding in a subject without them', async () => {
    features = []
    show()
    expect(await screen.findByText('Map what you already know')).toBeTruthy()
    expect(screen.queryByText('LeetCode')).toBeNull()
    expect(screen.queryByText('Project')).toBeNull()
    for (const length of ['15 min', '30 min', '45 min', 'Full']) {
      fireEvent.click(screen.getByRole('radio', { name: length }))
      expect(document.body.textContent).not.toMatch(/coding|build task/i)
    }
    features = ['leetcode', 'projects']
    cleanup()
    show()
    expect(await screen.findByText('LeetCode')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: '30 min' }))
    expect(screen.getByText(/start of the coding block/)).toBeTruthy()
  })

  it('offers 15 minutes only when something is due, and says about how long the plan takes', async () => {
    localStorage.setItem('tutor.sessionMinutes', '15')
    plan = { minutes: 32, quick: false }
    fetchToday({ ...TODAY, due_reviews: 0 } as unknown as Today)
    show()
    expect(await screen.findByText('About 30 min.')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: '15 min' })).toBeNull()
    expect(screen.getByRole('radio', { name: '30 min' }).getAttribute('aria-checked')).toBe('true') // the saved 15 has nothing to ask
    expect(screen.getByText(/appears here when some are due/)).toBeTruthy()
    cleanup()
    plan = { minutes: 9, quick: true } // a follow-up is waiting, though no review is due
    show()
    expect((await screen.findByRole('radio', { name: '15 min' })).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText(/New lessons need 30 minutes/)).toBeTruthy()
    expect(screen.queryByText(/appears here when/)).toBeNull()
  })

  it("says what today's session holds and how much of the brain is lit", async () => {
    show()
    expect(await screen.findByRole('button', { name: /Start session/ })).toBeTruthy()
    expect(screen.getByText(/9 reviews due, mixed across topics\. Next: Generators\./)).toBeTruthy()
    expect(await screen.findByText('topics lit')).toBeTruthy()
    expect(screen.getByText('61')).toBeTruthy()
  })

  it('says what a session parked for you, and nothing when it parked none', async () => {
    fetchToday({ ...TODAY, parked: [{ topic_id: 'net-tcp-udp', name: 'TCP and UDP' }] } as unknown as Today)
    show()
    expect(await screen.findByText(/1 topic parked for you/)).toBeTruthy()
    cleanup()
    fetchToday(TODAY)
    show()
    expect(await screen.findByRole('button', { name: /Start session/ })).toBeTruthy()
    expect(screen.queryByText(/parked for you/)).toBeNull()
  })

  it('counts an open custom session by its levels, and any other by its steps', async () => {
    const open = { id: 7, kind: 'custom', done: 6, total: 10, minutes_left: 160, goal: { total: 10, left: 9 } }
    fetchToday({ ...TODAY, open_session: open } as unknown as Today)
    show()
    expect(await screen.findByText('Your custom session: 1 of 10 levels learned, about 2 h 40 min left.')).toBeTruthy()
    expect(screen.getByRole('progressbar', { name: 'Open session progress' }).getAttribute('aria-valuenow')).toBe('10')
    cleanup()
    fetchToday({ ...TODAY, open_session: { ...open, kind: 'daily', minutes_left: 18, goal: undefined } } as unknown as Today)
    show()
    expect(await screen.findByText('Your daily session: step 7 of ~10, about 18 min left.')).toBeTruthy()
  })

  it('shows the streak with the week, links to Practice, and leaves listing goals to Plan', async () => {
    fetchToday({ ...TODAY, goals: [{ id: 'py-gen', name: 'Generators', edge: 0, target: 3, to_go: 0 }] } as unknown as Today)
    show()
    expect(await screen.findByText('3 days in a row')).toBeTruthy()
    expect(screen.queryByText('Working toward')).toBeNull()
    expect(screen.getByRole('link', { name: 'All problems' }).getAttribute('href')).toBe('/practice/leetcode')
    expect(screen.getByRole('link', { name: 'All projects' }).getAttribute('href')).toBe('/practice/projects')
  })

  it("doesn't say there's nothing to diagnose before it knows", async () => {
    graphWaits = true // the map hasn't loaded yet
    show()
    expect(await screen.findByText('Map what you already know')).toBeTruthy()
    expect(screen.queryByText('Nothing to diagnose right now.')).toBeNull()
  })

  it('passes axe', async () => {
    show()
    await screen.findByText('topics lit')
    await expectAccessible()
  })

  it('starts the session on Enter when nothing else has the keyboard', async () => {
    show()
    await screen.findByRole('button', { name: /Start session/ })
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(posted.some((u) => u.endsWith('/sessions/daily'))).toBe(true)
  })

  it('leaves Enter to a focused button', async () => {
    show()
    const chip = (await screen.findAllByRole('radio'))[0]
    chip.focus()
    fireEvent.keyDown(chip, { key: 'Enter' })
    await waitFor(() => expect(screen.getByRole('button', { name: /Start session/ })).toBeTruthy())
    expect(posted).toEqual([])
  })
})

describe('Today without an API key', () => {
  it('holds Start back (the button and Enter) and points at Settings', async () => {
    const usual = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      String(url).endsWith('/today') && init?.method !== 'POST' ? json({ ...TODAY, api_key: false }) : usual(url, init),
    )
    show()
    const start = (await screen.findByText('Start session')).closest('button')!
    expect(start.disabled).toBe(true)
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings/claude')
    fireEvent.keyDown(window, { key: 'Enter' })
    await new Promise((r) => setTimeout(r, 20))
    expect(posted).toEqual([])
  })
})

describe("Today's frontier", () => {
  it('opens a topic from anywhere on its row, with Study and Test out still their own', async () => {
    show()
    const topic = await screen.findByRole('link', { name: 'Generators' })
    expect(topic.getAttribute('href')).toBe('/topic/py-gen')
    const row = topic.closest('li')!
    expect(row.className).toContain('relative') // the link is stretched over the row…
    expect(topic.className).toContain('after:inset-0')
    const study = within(row).getByRole('button', { name: /Study/ })
    expect(study.closest('.z-10')).toBeTruthy() // …and the buttons sit above it
    expect(within(row).getByRole('button', { name: /Test out/ })).toBeTruthy()
  })

  it('tests a topic out at the level the questions are really at, and not at all with only L5 left', async () => {
    const topic = { ...TODAY.frontier[0], target: 5 }
    fetchToday({ ...TODAY, frontier: [{ ...topic, level: 4, testout_level: 4 }, { ...topic, topic_id: 'py-dec', name: 'Decorators', level: 5, testout_level: null }] } as Today)
    show()
    const [button, ...more] = await screen.findAllByRole('button', { name: /Test out/ })
    expect(more).toEqual([])
    expect(button.closest('li')!.textContent).toContain('Generators')
    expect(button.closest('[aria-describedby]')!.textContent).toMatch(/Two harder level 4 questions/)
  })
})

describe('starting from the frontier', () => {
  const TWO = { ...TODAY, frontier: [...TODAY.frontier, { ...TODAY.frontier[0], topic_id: 'py-dec', name: 'Decorators' }] } as Today
  const hang = (fail?: boolean) => {
    const usual = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method === 'POST' && !String(url).endsWith('/prepare')) {
        posted.push(String(url))
        if (fail) return new Response(JSON.stringify({ detail: 'No questions ready for Generators' }), { status: 409, headers: { 'Content-Type': 'application/json' } })
        return new Promise(() => {})
      }
      return usual(url, init)
    })
  }

  it('starts one session at a time: the other buttons wait while one is starting', async () => {
    fetchToday(TWO)
    hang()
    show()
    const studies = await screen.findAllByRole('button', { name: /^Study/ })
    fireEvent.click(studies[0])
    await waitFor(() => expect((studies[1] as HTMLButtonElement).disabled).toBe(true))
    fireEvent.click(studies[1])
    expect(screen.getAllByRole('button', { name: /Test out/ }).every((b) => (b as HTMLButtonElement).disabled)).toBe(true)
    fireEvent.keyDown(window, { key: 'Enter' })
    await new Promise((r) => setTimeout(r, 20))
    expect(posted).toHaveLength(1)
  })

  it('ignores a held-down Enter repeating', async () => {
    hang()
    show()
    await screen.findByRole('button', { name: /Start session/ })
    fireEvent.keyDown(window, { key: 'Enter', repeat: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(posted).toEqual([])
  })

  it('says beside the list why a topic could not start', async () => {
    hang(true)
    show()
    fireEvent.click(await screen.findByRole('button', { name: /^Study/ }))
    expect(await screen.findByText(/No questions ready for Generators/)).toBeTruthy()
  })
})

describe("writing today's session ahead", () => {
  it('is asked for once the page has its data, for the session it shows', async () => {
    show()
    await screen.findByRole('button', { name: /Start session/ })
    await waitFor(() => expect(written).toEqual([{ session_id: null }]))
    cleanup()
    fetchToday({ ...TODAY, open_session: { id: 7, kind: 'daily', done: 1, total: 9 } } as Today)
    show()
    await waitFor(() => expect(written).toEqual([{ session_id: null }, { session_id: 7 }]))
  })

  it('is asked for by the page, though a look ahead at its data was under way when it opened', async () => {
    let arrive = () => {}
    const here = new Promise<void>((r) => (arrive = r))
    const usual = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/today')) await here
      return usual(url, init)
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    void qc.prefetchQuery({ queryKey: ['today'], queryFn: () => api.get('/today') }) // you pointed at the link
    await new Promise((r) => setTimeout(r, 20))
    show(qc)
    await new Promise((r) => setTimeout(r, 20))
    expect(written).toEqual([])
    arrive()
    await waitFor(() => expect(written).toEqual([{ session_id: null }]))
  })
})

describe('interview drills on Today', () => {
  it('suggests a drill per active application and starts it', async () => {
    Object.assign(TODAY, {
      interviews: [{ id: 3, company: 'Acme AI', role: 'Backend Engineer', due: 2, rounds: ['coding', 'design'], weakest: 'design',
        open_session_id: null }],
    })
    show()
    expect(await screen.findByText('Interview drills')).toBeTruthy()
    expect(screen.getByText(/Starts on system design · 2 re-solves due/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start drill' }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(posted.some((u) => u.endsWith('/interviews/3/drill'))).toBe(true)
    delete (TODAY as { interviews?: unknown }).interviews
  })
})
