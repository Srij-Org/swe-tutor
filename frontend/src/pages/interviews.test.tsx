// Interview prep's pages: the list (import, new application, CV, exclusions) and an application
// (its profile, focus topics, missing skills, archive).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApplicationDetail, InterviewsList } from '../api'
import { publishScene } from '../brain/stage'
import type { BrainScene } from '../brain/scene'
import { ApplicationPage } from './Application'
import { InterviewsPage } from './Interviews'

let calls: { url: string; method: string; body?: Record<string, unknown> }[]
let list: InterviewsList
let app: ApplicationDetail

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  calls = []
  list = {
    applications: [
      { id: 1, slug: 'acme', company: 'Acme AI', role: 'Backend Engineer', status: 'active', source: 'imported', reviewed: true,
        experience: false, rounds: ['coding', 'design'], focus_count: 2, created_at: null, archived_at: null },
      { id: 2, slug: null, company: 'Beta', role: 'ML Engineer', status: 'archived', source: 'manual', reviewed: false,
        experience: false, rounds: [], focus_count: 0, created_at: null, archived_at: '2026-11-01' },
      { id: 3, slug: 'northwind', company: 'Northwind Robotics', role: 'Past experience: warehouse robots', status: 'active',
        source: 'imported', reviewed: true, experience: true, rounds: ['knowledge'], focus_count: 1, created_at: null,
        archived_at: null },
    ],
    has_cv: false,
    exclusions: [{ label: 'Shell and terminal commands', topic_ids: ['tool-shell'], unless: '' }],
  }
  app = {
    ...list.applications[0],
    reviewed: false,
    job_description: 'Python, Postgres, queues.',
    profile: {
      summary: 'Two coding rounds and a design round.',
      rounds: [{ type: 'coding', count: 2, minutes: 45, format: { can_run_code: true, ai_allowed: false, editor: 'CoderPad' }, ml: false, notes: '' }],
      bar: { coding: 'Optimal, tested aloud' },
      reported: [{ round: 'coding', title: 'Two Sum', leetcode_slug: 'two-sum', url: 'https://leetcode.com/problems/two-sum/',
        source_title: 'A write-up', source_url: 'https://x.test', reported_on: '2026-09', topic_ids: [] }],
      proposals: [{ id: 'ai-structured-outputs', name: 'Structured outputs', track_id: 'ai-eng', summary: 'JSON from models', status: 'proposed' }],
    },
    focus: [{ topic_id: 'dsa-arrays-hashing', round: 'coding', why: 'Hash maps everywhere', name: 'Arrays and hashing', track: 'DSA', edge: 1, target: 3 }],
    researched_at: null, reviewed_at: null, debriefs: [], edited_in_app: false,
    readiness: { coding: { score: 0.55, drilled: 0.7, depth: 0.4, answers: 3, stage: 1, topics: 1 } },
    history: [{ attempt_id: 1, item_id: 4, round: 'coding', prompt: 'Two sum, again', score: 0.9, at: '2026-11-04', provenance: 'reported' }],
    due: [{ item_id: 5, prompt: 'Group anagrams', due: '2026-11-04', last_score: 0.3 }],
    open_session_id: null,
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })
    if (/\/interviews$/.test(url) && method === 'GET') return json(list)
    if (/\/interviews$/.test(url) && method === 'POST') return json({ ...list.applications[0], id: 7, company: body.company })
    if (/\/interviews\/import$/.test(url))
      return json({ created: ['acme'], updated: [], unchanged: [], conflicts: [], questions_added: 4,
        errors: ['acme.yaml: questions[x]: failed the code checks'], warnings: [], folder: '/data/interviews' })
    if (/\/interviews\/cv$/.test(url)) return json(method === 'PUT' ? { text: body.text, updated_at: 'now' } : { text: '', updated_at: null })
    if (/\/interviews\/exclusions$/.test(url)) return json({ exclusions: body.exclusions })
    if (/\/interviews\/1$/.test(url) && method === 'GET') return json(app)
    if (/\/interviews\/1$/.test(url) && method === 'PATCH') {
      app = { ...app, ...(body.reviewed ? { reviewed: true } : {}), ...(body.status ? { status: body.status } : {}),
        ...(body.profile ? { profile: body.profile, edited_in_app: true } : {}) }
      return json(app)
    }
    if (/\/interviews\/1\/debriefs$/.test(url)) {
      app = { ...app, debriefs: [...app.debriefs, { held_on: body.held_on, questions: body.questions }] }
      return json(app)
    }
    if (/\/interviews\/1\/drill$/.test(url)) return json({ session_id: 42 })
    if (/\/interviews\/1\/research$/.test(url)) {
      app = { ...app, source: 'researched', researched_at: '2026-11-05', profile: { ...app.profile, summary: 'Researched summary' } }
      return json({ ...app, warnings: ["'Invented one': its source wasn't among the search results"] })
    }
    if (/\/interviews\/1\/proposals$/.test(url)) {
      app = { ...app, profile: { ...app.profile, proposals: [{ ...app.profile.proposals![0], status: 'added' }] } }
      return json({ ...app, added: ['ai-structured-outputs'] })
    }
    return json({}, 500)
  }))
})

function show(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/interviews" element={<InterviewsPage />} />
          <Route path="/interviews/:id" element={<ApplicationPage />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the Interviews page', () => {
  it('lists active applications, keeps archived ones folded, and imports profile files', async () => {
    show('/interviews')
    expect(await screen.findByText('Acme AI')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: 'Applications' })).getAllByText('Imported profile').length).toBeGreaterThan(0)
    expect(screen.getByText('Archived (1)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Import profiles/ }))
    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('1 new, 0 updated, 4 questions added')
    expect(within(status).getByText(/failed the code checks/)).toBeTruthy()
  })

  it('lists your past work apart from the applications', async () => {
    show('/interviews')
    const past = await screen.findByRole('region', { name: 'Your past work' })
    expect(within(past).getByText('Northwind Robotics')).toBeTruthy()
    expect(within(past).getByText('Your experience')).toBeTruthy()
    expect(within(past).queryByText('Acme AI')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Applications' })).getAllByText('Acme AI')).toHaveLength(1)
  })

  it('adds an application and opens it', async () => {
    show('/interviews')
    await screen.findByText('Acme AI')
    fireEvent.change(screen.getByLabelText('Company'), { target: { value: 'Gamma' } })
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'SWE' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add application' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && /\/interviews$/.test(c.url))).toBe(true))
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ company: 'Gamma', role: 'SWE', job_description: '' })
  })

  it('saves the CV and edits the exclusion list', async () => {
    show('/interviews')
    await screen.findByText('Acme AI')
    const save = await screen.findByRole('button', { name: 'Save CV' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('CV'), { target: { value: 'Built a notes API' } })
    fireEvent.click(save)
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/interviews/cv'))).toBe(true))

    fireEvent.change(screen.getByLabelText('New exclusion'), { target: { value: 'Regex syntax' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/interviews/exclusions'))).toBe(true))
    expect(calls.find((c) => c.url.endsWith('/interviews/exclusions'))!.body!.exclusions).toEqual([
      ...list.exclusions,
      { label: 'Regex syntax', topic_ids: [], unless: '' },
    ])
  })
})

describe('an application', () => {
  it('shows its profile, reported questions and focus, and is marked reviewed', async () => {
    show('/interviews/1')
    expect(await screen.findByText('Two Sum')).toBeTruthy()
    expect(screen.getByText('Arrays and hashing')).toBeTruthy()
    expect(screen.getByText(/A write-up/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Looks right/ }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.body?.reviewed === true)).toBe(true))
    await waitFor(() => expect(screen.queryByRole('button', { name: /Looks right/ })).toBeNull())
  })

  it('edits the profile: the format and the time budget', async () => {
    show('/interviews/1')
    await screen.findByText('Two Sum')
    fireEvent.click(screen.getByLabelText('AI assistant allowed'))
    fireEvent.change(screen.getByLabelText('Coding minutes'), { target: { value: '60' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.body?.profile)).toBe(true))
    const sent = calls.find((c) => c.method === 'PATCH' && c.body?.profile)!.body!.profile as ApplicationDetail['profile']
    expect(sent.rounds![0].format.ai_allowed).toBe(true)
    expect(sent.rounds![0].minutes).toBe(60)
    expect(await screen.findByText(/Edited here/)).toBeTruthy()
  })

  it('marks a profile as your own past work', async () => {
    show('/interviews/1')
    await screen.findByText('Two Sum')
    fireEvent.click(screen.getByLabelText(/my own past work/))
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.body?.profile)).toBe(true))
    const sent = calls.find((c) => c.method === 'PATCH' && c.body?.profile)!.body!.profile as ApplicationDetail['profile']
    expect(sent.experience).toBe(true)
  })

  it('adds a missing skill to the curriculum, and archives', async () => {
    show('/interviews/1')
    await screen.findByText('Structured outputs')
    fireEvent.click(screen.getByRole('button', { name: /Add topic/ }))
    await waitFor(() => expect(screen.queryByText('Structured outputs')).toBeNull())
    expect(calls.find((c) => c.url.endsWith('/proposals'))!.body).toEqual({ approve: ['ai-structured-outputs'] })
    fireEvent.click(screen.getByRole('button', { name: /Archive/ }))
    await waitFor(() => expect(calls.some((c) => c.body?.status === 'archived')).toBe(true))
    expect(await screen.findByRole('button', { name: /Make active/ })).toBeTruthy()
  })
})

describe('drilling for an application', () => {
  afterEach(() => publishScene(null))

  it('shows readiness, recent answers and re-solves due, and starts a drill once reviewed', async () => {
    app = { ...app, reviewed: true }
    show('/interviews/1')
    expect(await screen.findByText('How ready you are')).toBeTruthy()
    expect(screen.getByText('55%')).toBeTruthy()
    expect(screen.getByText(/3 recent answers · marking gentle · topics 40% of the depth asked/)).toBeTruthy()
    expect(screen.getByText('Two sum, again')).toBeTruthy()
    expect(screen.getByText('1 due to re-solve')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Start drill/ }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/interviews/1/drill'))).toBe(true)
  })

  it('resumes an open drill', async () => {
    app = { ...app, reviewed: true, open_session_id: 9 }
    show('/interviews/1')
    fireEvent.click(await screen.findByRole('button', { name: /Resume drill/ }))
    expect(await screen.findByText('Session page')).toBeTruthy()
  })

  it('logs a debrief of the real interview', async () => {
    show('/interviews/1')
    fireEvent.click(await screen.findByRole('button', { name: 'Add a debrief' }))
    fireEvent.change(screen.getByLabelText('Held on'), { target: { value: '2026-11-04' } })
    fireEvent.change(screen.getByLabelText('Question 1 you were asked'), { target: { value: 'Design an LRU cache' } })
    fireEvent.click(screen.getByRole('button', { name: /Another question/ }))
    fireEvent.change(screen.getByLabelText('Round of question 2'), { target: { value: 'coding' } })
    fireEvent.change(screen.getByLabelText('Question 2 you were asked'), { target: { value: 'Merge intervals' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save debrief' }))
    expect(await screen.findByText(/Design an LRU cache · Merge intervals/)).toBeTruthy()
    expect(calls.find((c) => c.url.endsWith('/debriefs'))!.body).toEqual({
      held_on: '2026-11-04',
      questions: [{ round: 'coding', text: 'Design an LRU cache' }, { round: 'coding', text: 'Merge intervals' }],
    })
  })

  it('lights its focus topics on the brain while open, and lets go when you leave', async () => {
    const focus = vi.fn()
    publishScene({ focus } as unknown as BrainScene)
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/interviews/1']}>
          <Routes>
            <Route path="/interviews/:id" element={<ApplicationPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('Two Sum')
    expect(focus).toHaveBeenCalledWith(new Set(['dsa-arrays-hashing']))
    unmount()
    expect(focus).toHaveBeenLastCalledWith(null)
  })
})

describe('researching in the app', () => {
  it('asks twice (it costs credits), then shows the new profile and what was left out', async () => {
    show('/interviews/1')
    fireEvent.click(await screen.findByRole('button', { name: 'Research' }))
    expect(calls.some((c) => c.url.endsWith('/research'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /Click again: replaces the profile/ }))
    expect(await screen.findByText(/Invented one/)).toBeTruthy()
    expect((screen.getByLabelText('Summary') as HTMLTextAreaElement).value).toBe('Researched summary')
  })
})
