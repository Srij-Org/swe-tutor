// Interview prep's pages: the list (import, new application, CV, exclusions) and an application
// (its profile, focus topics, missing skills, archive).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApplicationDetail, InterviewsList, LadderSummary, OwnList } from '../api'
import { publishScene } from '../brain/stage'
import type { BrainScene } from '../brain/scene'
import { ApplicationPage } from './Application'
import { InterviewsPage } from './Interviews'
import { expectAccessible } from '../test/axe'
import { fakeJobs } from '../test/fakeJobs'

let calls: { url: string; method: string; body?: Record<string, unknown> }[]
let list: InterviewsList
let app: ApplicationDetail
let ladder: LadderSummary
let own: OwnList
let ownFails: boolean
let jobs: ReturnType<typeof fakeJobs>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  calls = []
  localStorage.clear()
  own = { application_id: null, questions: [], pending: [], open_session_id: null, due: 0 }
  ownFails = false
  jobs = fakeJobs()
  const rungs = (names: string[]) => names.map((name, i) => ({ rung: i + 1, name }))
  ladder = {
    design: { rung: 1, name: 'One section at a time', good: 0, poor: 0, up_after: 2, down_after: 2, marks: [0.9],
      rungs: rungs(['One section at a time', 'A few sections together', 'Whole question, with a checklist', 'Whole question, timed, no help']),
      sections: ['Requirements', 'Estimates', 'API and data model', 'High-level design', 'Deep dive']
        .map((name, i) => ({ name, score: i === 0 ? 0.9 : null, good: i === 0 })) },
    coding: { rung: 2, name: 'Easy problems, guided', good: 1, poor: 0, up_after: 2, down_after: 2, marks: [0.85],
      rungs: rungs(['Plan only, no code', 'Easy problems, guided', 'Medium problems in full', 'Interview difficulty, timed, no help']) },
    taught: [],
  }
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
    const job = jobs.reply(url)
    if (job) return job
    calls.push({ url, method, body })
    if (/\/interviews$/.test(url) && method === 'GET') return json(list)
    if (/\/interviews$/.test(url) && method === 'POST') return json({ ...list.applications[0], id: 7, company: body.company })
    if (/\/interviews\/ladder$/.test(url)) return json({ ladder })
    if (/\/interviews\/ladder\/coding$/.test(url)) {
      ladder = { ...ladder, coding: { ...ladder.coding, rung: body.rung, name: ladder.coding.rungs[body.rung - 1].name, good: 0 } }
      return json({ ladder })
    }
    if (/\/interviews\/import$/.test(url))
      return json({ created: ['acme'], updated: [], unchanged: [], conflicts: [], questions_added: 4,
        errors: ['acme.yaml: questions[x]: failed the code checks'], warnings: [], folder: '/data/interviews' })
    if (/\/interviews\/cv$/.test(url)) return json(method === 'PUT' ? { text: body.text, updated_at: 'now' } : { text: '', updated_at: null })
    if (/\/interviews\/exclusions$/.test(url)) return json({ exclusions: body.exclusions })
    if (/\/graph$/.test(url)) return json({ tracks: [], edges: [], topics: [{ id: 'py-regex', name: 'Regular expressions' }] })
    if (/\/interviews\/own\/split$/.test(url))
      return json({ questions: [{ original: 'Design Twitter', round: 'design', context: '' }, { original: 'What is a mutex?', round: 'knowledge', context: 'Asked at a fintech' }] })
    if (/\/interviews\/own$/.test(url) && method === 'POST') {
      own = { ...own, application_id: 9, pending: body.questions.map((q: Record<string, string>, i: number) => ({ ...q, id: `p${i}`, status: body.mode === 'now' ? 'writing' : 'saved', error: '', added: '2026-11-13' })) }
      return json(own)
    }
    if (/\/interviews\/own$/.test(url)) return ownFails ? json({ detail: 'Internal Server Error' }, 500) : json(own)
    if (/\/interviews\/own\/3\/full$/.test(url)) return json({ session_id: 77 })
    if (/\/interviews\/own\/pending\/p1\/retry$/.test(url)) {
      own = { ...own, pending: own.pending.map((p) => ({ ...p, status: 'writing', error: '' })) }
      return json(own)
    }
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
      return json(jobs.begin('interview_research', 1, { title: app.company }))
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
          <Route path="/interviews/practice" element={<InterviewsPage tab="practice" />} />
          <Route path="/interviews/cv" element={<InterviewsPage tab="cv" />} />
          <Route path="/interviews/:id" element={<ApplicationPage />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the Interviews page', () => {
  it('splits into Applications, Practice and CV and scope, each its own address, and passes axe', async () => {
    show('/interviews')
    await screen.findByText('Acme AI')
    const tabs = screen.getByRole('navigation', { name: 'Interviews' })
    expect(within(tabs).getAllByRole('link').map((a) => a.textContent)).toEqual(['Applications', 'Practice', 'CV and scope'])
    expect(within(tabs).getByRole('link', { name: 'Applications' }).getAttribute('aria-current')).toBe('page')
    // Each tab holds its own part, and only that.
    expect(screen.queryByRole('region', { name: 'Interview ladder' })).toBeNull()
    expect(screen.queryByLabelText('CV')).toBeNull()
    expect(screen.queryByLabelText('Company')).toBeNull() // Add application waits behind its button
    await expectAccessible()
    fireEvent.click(within(tabs).getByRole('link', { name: 'Practice' }))
    expect(await screen.findByRole('region', { name: 'Interview ladder' })).toBeTruthy()
    expect(await screen.findByRole('region', { name: 'My questions' })).toBeTruthy()
    expect(screen.queryByText('Acme AI', { selector: 'p' })).toBeNull()
    fireEvent.click(within(tabs).getByRole('link', { name: 'CV and scope' }))
    expect(await screen.findByLabelText('CV')).toBeTruthy()
    expect(screen.getByLabelText('New exclusion')).toBeTruthy()
    await expectAccessible()
  })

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

  it('adds an application from its dialog and opens it', async () => {
    show('/interviews')
    await screen.findByText('Acme AI')
    fireEvent.click(screen.getByRole('button', { name: 'Add application' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Add an application' }))
    fireEvent.change(dialog.getByLabelText('Company'), { target: { value: 'Gamma' } })
    fireEvent.change(dialog.getByLabelText('Role'), { target: { value: 'SWE' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Add application' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && /\/interviews$/.test(c.url))).toBe(true))
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ company: 'Gamma', role: 'SWE', job_description: '' })
  })

  it('keeps an application you left half typed, until you add or cancel it', async () => {
    const open = async () => {
      cleanup()
      show('/interviews')
      await screen.findByText('Acme AI')
      fireEvent.click(screen.getByRole('button', { name: 'Add application' }))
      return screen.getByLabelText('Job description') as HTMLTextAreaElement
    }
    fireEvent.change(await open(), { target: { value: 'Python, Postgres, queues.' } })
    fireEvent.keyDown(window, { key: 'Escape' }) // nothing to ask: it isn't thrown away
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((await open()).value).toBe('Python, Postgres, queues.')
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect((await open()).value).toBe('')
  })

  it('keeps changes to your CV until you save them', async () => {
    const box = async () => {
      cleanup()
      show('/interviews/cv')
      await waitFor(() => expect((screen.getByLabelText('CV') as HTMLTextAreaElement).disabled).toBe(false))
      return screen.getByLabelText('CV') as HTMLTextAreaElement
    }
    fireEvent.change(await box(), { target: { value: 'Built a notes API' } })
    expect((await box()).value).toBe('Built a notes API')
    expect(screen.getByText('Not saved yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save CV' }))
    await waitFor(() => expect(screen.queryByText('Not saved yet')).toBeNull())
    expect((await box()).value).toBe('') // what the server has (this one keeps nothing)
  })

  it("says when the CV couldn't be loaded, rather than offering an empty box that would save over it", async () => {
    const usual = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      /\/interviews\/cv$/.test(String(url)) && init?.method !== 'PUT' ? json({ detail: 'The database is busy.' }, 503) : usual(url, init),
    )
    show('/interviews/cv')
    expect(await screen.findByText('The database is busy.')).toBeTruthy()
    expect(screen.queryByLabelText('CV')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save CV' })).toBeNull()
  })

  it('saves the CV and edits the exclusion list', async () => {
    show('/interviews/cv')
    const save = await screen.findByRole('button', { name: 'Save CV' })
    await waitFor(() => expect((screen.getByLabelText('CV') as HTMLTextAreaElement).disabled).toBe(false)) // the saved CV is in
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

describe('what interviews leave out', () => {
  it('names the topics, and keeps two quick removals', async () => {
    list = { ...list, exclusions: [
      { label: 'Regex syntax', topic_ids: ['py-regex'], unless: '' },
      { label: 'CSS layout', topic_ids: [], unless: '' },
      { label: 'Bit tricks', topic_ids: [], unless: '' },
    ] }
    show('/interviews/cv')
    expect(await screen.findByText('Regular expressions')).toBeTruthy()
    expect(screen.queryByText('py-regex')).toBeNull()
    for (const label of ['Regex syntax', 'CSS layout']) {
      fireEvent.click(screen.getByRole('button', { name: `Remove ${label}` }))
      fireEvent.click(screen.getByRole('button', { name: `Click again to remove ${label}` }))
      await waitFor(() => expect(screen.queryByText(label)).toBeNull()) // gone at once
    }
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/interviews/exclusions')).map((c) => (c.body!.exclusions as { label: string }[]).map((e) => e.label))).toEqual([
      ['CSS layout', 'Bit tricks'],
      ['Bit tricks'],
    ]))
  })
})

describe('the interview ladder', () => {
  it('shows each ladder with what moves you on, and a rung chosen by hand', async () => {
    show('/interviews/practice')
    const card = within(await screen.findByRole('region', { name: 'Interview ladder' }))
    expect(card.getByText('One section at a time')).toBeTruthy()
    expect(card.getByLabelText('done').closest('li')!.textContent).toBe('Requirements')
    expect(card.getAllByLabelText('to do')).toHaveLength(4)
    expect(card.getByText('1 more good result in a row to move up; 2 poor in a row moves you back.')).toBeTruthy()
    fireEvent.click(card.getAllByText('Choose a rung')[1])
    fireEvent.click(card.getByRole('button', { name: '4. Interview difficulty, timed, no help' }))
    await waitFor(() => expect(card.getByText('The top rung: whole questions, timed, as in the interview.')).toBeTruthy())
    expect(calls.find((c) => c.method === 'PUT' && c.url.endsWith('/interviews/ladder/coding'))!.body).toEqual({ rung: 4 })
  })
})

describe('my questions', () => {
  it('pastes questions, checks the split, and saves them for Claude Code', async () => {
    show('/interviews/practice')
    const section = within(await screen.findByRole('region', { name: 'My questions' }))
    fireEvent.click(section.getByRole('button', { name: /Add questions/ }))
    const dialog = within(screen.getByRole('dialog', { name: 'Add your questions' }))
    fireEvent.change(dialog.getByLabelText('Your questions'), { target: { value: '1. Design Twitter\n2. What is a mutex?' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Next: check the list' }))
    expect(((await dialog.findByLabelText('Question 1')) as HTMLTextAreaElement).value).toBe('Design Twitter')
    expect((dialog.getByLabelText('Note for question 2') as HTMLInputElement).value).toBe('Asked at a fintech')
    // Fix the split: the second line is a coding question after all, with its own wording.
    fireEvent.change(dialog.getByLabelText('Round for question 2'), { target: { value: 'coding' } })
    fireEvent.change(dialog.getByLabelText('Question 2'), { target: { value: 'Implement a mutex with a spin lock' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save for Claude Code' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/interviews/own'))!.body).toEqual({
      mode: 'file',
      questions: [
        { original: 'Design Twitter', round: 'design', context: '' },
        { original: 'Implement a mutex with a spin lock', round: 'coding', context: 'Asked at a fintech' },
      ],
    })
    expect(section.getAllByText('Waiting for Claude Code')).toHaveLength(2)
  })

  it('joins a line onto the question above, and keeps what you typed if the dialog closes', async () => {
    show('/interviews/practice')
    const section = within(await screen.findByRole('region', { name: 'My questions' }))
    fireEvent.click(section.getByRole('button', { name: /Add questions/ }))
    let dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText('Your questions'), { target: { value: 'two lines' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Next: check the list' }))
    fireEvent.click(await dialog.findByRole('button', { name: /Join with above/ }))
    expect((dialog.getByLabelText('Question 1') as HTMLTextAreaElement).value).toBe('Design Twitter\nWhat is a mutex?')
    expect(dialog.queryByLabelText('Question 2')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }))
    fireEvent.click(section.getByRole('button', { name: /Add questions/ }))
    dialog = within(screen.getByRole('dialog'))
    expect((dialog.getByLabelText('Question 1') as HTMLTextAreaElement).value).toBe('Design Twitter\nWhat is a mutex?')
  })

  it('keeps what you fixed in the list when you look back at the paste, unless you change the paste', async () => {
    show('/interviews/practice')
    const section = within(await screen.findByRole('region', { name: 'My questions' }))
    fireEvent.click(section.getByRole('button', { name: /Add questions/ }))
    const dialog = within(screen.getByRole('dialog'))
    const splits = () => calls.filter((c) => c.url.endsWith('/interviews/own/split')).map((c) => c.body)
    fireEvent.change(dialog.getByLabelText('Your questions'), { target: { value: 'two lines' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Next: check the list' }))
    fireEvent.change(await dialog.findByLabelText('Question 2'), { target: { value: 'What is a spin lock?' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Back to the paste' }))
    expect((dialog.getByLabelText('Your questions') as HTMLTextAreaElement).value).toBe('two lines')
    fireEvent.click(dialog.getByRole('button', { name: 'Next: check the list' }))
    expect(((await dialog.findByLabelText('Question 2')) as HTMLTextAreaElement).value).toBe('What is a spin lock?')
    expect(splits()).toEqual([{ text: 'two lines' }])

    fireEvent.click(dialog.getByRole('button', { name: 'Back to the paste' }))
    fireEvent.change(dialog.getByLabelText('Your questions'), { target: { value: 'two other lines' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Next: check the list' }))
    expect(((await dialog.findByLabelText('Question 2')) as HTMLTextAreaElement).value).toBe('What is a mutex?')
    expect(splits()).toEqual([{ text: 'two lines' }, { text: 'two other lines' }])
  })

  it("says they didn't load rather than leaving them out, and asks again", async () => {
    ownFails = true
    show('/interviews/practice')
    const section = within(await screen.findByRole('region', { name: 'My questions' }))
    expect(section.getByRole('alert')).toBeTruthy()
    ownFails = false
    fireEvent.click(section.getByRole('button', { name: 'Try again' }))
    expect(await section.findByRole('button', { name: /Add questions/ })).toBeTruthy()
  })

  it('lists ready questions, retries one that needs attention, and does one in full', async () => {
    own = {
      application_id: 9, open_session_id: null, due: 1,
      questions: [{ item_id: 3, round: 'design', kind: 'short', prompt: 'Design a URL shortener: requirements', original: 'design a url shortner', context: 'Bitly onsite', sections: 5, answered: 2, last_score: 0.6, prepared_by: 'the app' }],
      pending: [{ id: 'p1', original: 'Tell me about a conflict', round: 'knowledge', context: '', status: 'failed', error: 'That reads as a behavioural question.', added: '2026-11-13' }],
    }
    show('/interviews/practice')
    const section = within(await screen.findByRole('region', { name: 'My questions' }))
    expect(section.getByText('design a url shortner')).toBeTruthy()
    expect(section.getByText('In 5 sections')).toBeTruthy()
    expect(section.getByText(/Answered 2 times · last 60% · Bitly onsite/)).toBeTruthy()
    expect(section.getByText('1 question ready · 1 re-solve due')).toBeTruthy()
    expect(section.getByText('That reads as a behavioural question.')).toBeTruthy()
    fireEvent.click(section.getByRole('button', { name: /Retry/ }))
    await waitFor(() => expect(section.getByText('Preparing')).toBeTruthy())
    fireEvent.click(section.getByRole('button', { name: /Do it in full now/ }))
    expect(await screen.findByText('Session page')).toBeTruthy()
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

  it('dismisses a missing skill on the second press: nothing brings it back', async () => {
    show('/interviews/1')
    const dismiss = await screen.findByRole('button', { name: 'Dismiss Structured outputs' })
    fireEvent.click(dismiss)
    fireEvent.keyDown(window, { key: 'Escape' }) // no: let it be
    expect(await screen.findByRole('button', { name: 'Dismiss Structured outputs' })).toBe(dismiss)
    fireEvent.click(dismiss)
    expect(calls.some((c) => c.url.endsWith('/proposals'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss for good?' }))
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/proposals'))?.body).toEqual({ dismiss: ['ai-structured-outputs'] }))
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

  it('draws code in a question as code, each question still one shortened line', async () => {
    app = { ...app, reviewed: true,
      history: [{ ...app.history[0], prompt: '### Locks\n\nWhat does `with lock:` guard here?\n\n```python\nwith lock:\n    total += 1\n```' }],
      due: [{ ...app.due[0], prompt: 'Why does `dict.get` never raise?' }] }
    show('/interviews/1')
    await screen.findByText('Your drills')
    const lines = ['dict.get', 'with lock:'].map((code) => screen.getByText(code, { selector: 'code' }).closest('.truncate')!)
    expect(lines.map((l) => l.textContent)).toEqual(['Why does dict.get never raise?', 'Locks What does with lock: guard here?'])
    expect(lines.flatMap((l) => [...l.querySelectorAll('h1, h2, h3, pre, ul, ol')])).toEqual([]) // nothing that starts a line of its own
  })

  it("counts one answer as one, and gives a round you haven't drilled no score", async () => {
    const round = { drilled: null, stage: 1, topics: 1 }
    app = { ...app, reviewed: true, readiness: { coding: { ...round, score: 0.2, drilled: 0.4, depth: 0, answers: 1 }, design: { ...round, score: null, depth: 1, answers: 0 } } }
    show('/interviews/1')
    expect(await screen.findByText(/^1 recent answer ·/)).toBeTruthy()
    expect(screen.getByText(/^Not drilled yet ·/).closest('li')!.textContent).toMatch(/^System design–/)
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

  it('keeps a debrief you left half written, until you save or cancel it', async () => {
    show('/interviews/1')
    fireEvent.click(await screen.findByRole('button', { name: 'Add a debrief' }))
    fireEvent.change(screen.getByLabelText('Held on'), { target: { value: '2026-11-04' } })
    fireEvent.change(screen.getByLabelText('Question 1 you were asked'), { target: { value: 'Design an LRU cache' } })
    cleanup()
    show('/interviews/1')
    const asked = (await screen.findByLabelText('Question 1 you were asked')) as HTMLInputElement // open, as you left it
    expect([asked.value, (screen.getByLabelText('Held on') as HTMLInputElement).value]).toEqual(['Design an LRU cache', '2026-11-04'])
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add a debrief' }))
    expect((screen.getByLabelText('Question 1 you were asked') as HTMLInputElement).value).toBe('')
    fireEvent.change(screen.getByLabelText('Question 1 you were asked'), { target: { value: 'Merge intervals' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save debrief' }))
    expect(await screen.findByText(/Merge intervals/)).toBeTruthy()
    cleanup()
    show('/interviews/1')
    expect(await screen.findByRole('button', { name: 'Add a debrief' })).toBeTruthy()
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
    expect(await screen.findByText(/^Searching for how they interview now/)).toBeTruthy()
    cleanup() // you needn't wait for it
    app = { ...app, source: 'researched', researched_at: '2026-11-05', profile: { ...app.profile, summary: 'Researched summary' } }
    jobs.end('interview_research', { result: { warnings: ["'Invented one': its source wasn't among the search results"] } })
    show('/interviews/1')
    expect(await screen.findByText(/Invented one/)).toBeTruthy()
    expect((screen.getByLabelText('Summary') as HTMLTextAreaElement).value).toBe('Researched summary')
    expect(screen.getByRole('button', { name: 'Research again' })).toBeTruthy() // asks twice again
  })
})
