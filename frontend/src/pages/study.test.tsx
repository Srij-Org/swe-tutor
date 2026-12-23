// Study something specific: find topics or tracks and pick them, see the path the session would
// take (prerequisites checked first), choose the minutes and question style, and start it; a recent
// pick starts again in one click.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomPick, CustomPreview, GraphData } from '../api'
import { duration } from '../customSession'
import { StudyPage } from './Study'
import { expectAccessible } from '../test/axe'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const topic = (id: string, name: string, track_id: string, edge = 0) =>
  ({ id, name, track_id, edge, target: 3, state: 'ready' as const, order: 0, added_on: null, added_from: null })
const GRAPH: GraphData = {
  tracks: [
    { id: 'databases', name: 'Databases and data modelling', description: '', weight: 1, order: 7 },
    { id: 'interviewing', name: 'Interview technique', description: '', weight: 1, order: 18 },
  ],
  topics: [
    topic('db-sql-basics', 'SQL basics', 'databases'),
    topic('db-sql-joins', 'SQL joins', 'databases'),
    topic('iv-design-requirements', 'Design requirements', 'interviewing'),
  ],
  edges: [],
}
const PREVIEW: CustomPreview = {
  title: 'SQL basics',
  picks: [{ id: 'db-sql-basics', name: 'SQL basics', edge: 0, target: 3 }],
  path: [
    { topic_id: 'py-values-types', name: 'Values and types', track: 'Python', level: 1, check: true, prereq: true, in_session: true },
    { topic_id: 'db-sql-basics', name: 'SQL basics', track: 'Databases', level: 1, check: false, prereq: false, in_session: false },
  ],
  session_minutes: 28,
  total_minutes: 46,
}
const RECENT: CustomPick = {
  name: null, topics: [], tracks: ['databases'], minutes: 45, style: 'quick', title: 'Databases and data modelling',
  levels_left: 60, minutes_left: 1100,
}

let posts: { url: string; body: Record<string, unknown> }[]
let forgot: string[]
let picks: { recent: CustomPick[]; saved: CustomPick[] }

beforeEach(() => {
  posts = []
  forgot = []
  picks = { recent: [], saved: [] }
  localStorage.clear()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        forgot.push(url)
        picks = { ...picks, saved: [] }
        return json({})
      }
      if (url.endsWith('/graph')) return json(GRAPH)
      if (url.endsWith('/sessions/custom/picks')) return json(picks)
      if (url.endsWith('/sessions/custom/preview')) return json(PREVIEW)
      if (init?.method === 'POST') {
        posts.push({ url, body: JSON.parse(String(init.body)) })
        return json({ session_id: 7, goal: 1 })
      }
      return json({})
    }),
  )
})

function show(at = '/study') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/study" element={<StudyPage />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const started = () => posts.filter((p) => p.url.endsWith('/sessions/custom'))

describe('Study something specific', () => {
  it('puts the results away when you click elsewhere, keeping what you typed', async () => {
    show()
    const search = await screen.findByRole('combobox', { name: 'Find a topic or track' })
    fireEvent.change(search, { target: { value: 'datab' } })
    await screen.findByRole('listbox', { name: 'Topics and tracks found' })
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect((search as HTMLInputElement).value).toBe('datab')
    fireEvent.change(search, { target: { value: 'databa' } })
    expect(await screen.findByRole('listbox')).toBeTruthy()
  })

  it('lists only what matches, tracks included', async () => {
    show()
    fireEvent.change(await screen.findByRole('combobox', { name: 'Find a topic or track' }), { target: { value: 'joins' } })
    const found = await screen.findByRole('listbox', { name: 'Topics and tracks found' })
    expect(within(found).getAllByRole('option').map((o) => o.firstElementChild?.textContent)).toEqual(['SQL joins'])
  })

  it('finds a track, shows the path and starts with the chosen minutes and style', async () => {
    show()
    const search = await screen.findByRole('combobox', { name: 'Find a topic or track' })
    fireEvent.change(search, { target: { value: 'datab' } })
    const found = await screen.findByRole('listbox', { name: 'Topics and tracks found' })
    expect(within(found).queryByText('Interview technique')).toBeNull() // taught in interview drills
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(within(screen.getByRole('list', { name: 'Picked' })).getByText('Databases and data modelling (track)')).toBeTruthy()

    expect(await screen.findByText('Values and types')).toBeTruthy()
    expect(screen.getByText('check first')).toBeTruthy()
    expect(screen.getByText(/2 levels in all, about 46 min\. 1 prerequisite checked first/)).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: '60 min' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Hands-on' }))
    fireEvent.click(screen.getByRole('checkbox', { name: /Also make these goals/ }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Save these picks as' }), { target: { value: 'DB' } })
    fireEvent.click(screen.getByRole('button', { name: /Start/ }))
    await screen.findByText('Session page')
    expect(started()[0].body).toEqual({
      topics: [], tracks: ['databases'], minutes: 60, style: 'hands_on', make_goals: true, save_as: 'DB',
    })
    expect(localStorage.getItem('tutor.customMinutes')).toBe('60')
  })

  it("arrives with a topic picked from its page and offers its whole track", async () => {
    show('/study?topic=db-sql-joins')
    expect(await screen.findByText('SQL joins')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /The whole Databases and data modelling track/ }))
    const chips = screen.getByRole('list', { name: 'Picked' })
    expect(within(chips).getByText('Databases and data modelling (track)')).toBeTruthy()
    expect(within(chips).queryByText('SQL joins')).toBeNull()
  })

  it('starts a recent pick again in one click', async () => {
    picks = { recent: [RECENT], saved: [] }
    show()
    expect(await screen.findByText('Continue: Databases and data modelling')).toBeTruthy()
    expect(screen.getByText(/60 levels to go · about 18 h 20 min/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start Databases and data modelling' }))
    await waitFor(() => expect(started()).toHaveLength(1))
    expect(started()[0].body).toEqual({ topics: [], tracks: ['databases'], minutes: 45, style: 'quick' })
  })

  it('forgets a saved plan on the second press, and not if you go on to something else', async () => {
    picks = { recent: [], saved: [{ ...RECENT, name: 'Exam' }] }
    show()
    const forget = await screen.findByRole('button', { name: 'Forget Exam' })
    fireEvent.click(forget)
    expect(screen.getByRole('button', { name: 'Forget for good?' })).toBe(forget)
    fireEvent.blur(forget)
    fireEvent.click(screen.getByRole('button', { name: 'Forget Exam' }))
    expect(forgot).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Forget for good?' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Forget/ })).toBeNull())
    expect(forgot).toEqual(['/api/sessions/custom/picks/Exam'])
  })

  it('continues the same picks for a different length, each row with its own', async () => {
    picks = { recent: [RECENT], saved: [{ ...RECENT, name: 'DB', minutes: 60 }] }
    show()
    const box = await screen.findByRole('spinbutton', { name: 'Minutes for Databases and data modelling' })
    expect((box as HTMLInputElement).value).toBe('45')
    fireEvent.change(box, { target: { value: '20' } })
    expect((screen.getByRole('spinbutton', { name: 'Minutes for DB' }) as HTMLInputElement).value).toBe('60')
    fireEvent.click(screen.getByRole('button', { name: 'Start Databases and data modelling' }))
    await waitFor(() => expect(started()).toHaveLength(1))
    expect(started()[0].body).toEqual({ topics: [], tracks: ['databases'], minutes: 20, style: 'quick' })
  })

  it('is accessible', async () => {
    picks = { recent: [RECENT], saved: [{ ...RECENT, name: 'DB' }] }
    show('/study?topic=db-sql-basics')
    await screen.findByText('Values and types')
    await expectAccessible(document.body)
  })
})

describe('duration', () => {
  it('says minutes in words', () => {
    expect(duration(25)).toBe('25 min')
    expect(duration(60)).toBe('1 h')
    expect(duration(119)).toBe('2 h')
    expect(duration(100)).toBe('1 h 40 min')
  })
})
