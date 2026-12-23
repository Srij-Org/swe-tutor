// Codebases' pages: the list (import, how to add one) and a codebase (its breakdown, modes, concepts
// and topics, the code viewer).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodebaseDetail, CodebasesList, CodebaseSummary } from '../api'
import { CodebasePage } from './Codebase'
import { CodebasesPage } from './Codebases'
import { expectAccessible } from '../test/axe'

let calls: { url: string; method: string; body?: Record<string, unknown> }[]
let summary: CodebaseSummary
let detail: CodebaseDetail
let refuse: string
let saves: Promise<void> // held to see what the page shows meanwhile

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const MODES = [
  { id: 'breakdown', name: 'Breakdown', blurb: 'Read it.', target: null },
  { id: 'concepts', name: 'Concepts', blurb: 'Its ideas.', target: null },
  { id: 'mastery', name: 'Codebase mastery', blurb: 'The code.', target: 4 },
  { id: 'defend', name: 'Defend the design', blurb: 'Grilled.', target: 5 },
] as CodebasesList['modes']

beforeEach(() => {
  calls = []
  refuse = ''
  saves = Promise.resolve()
  summary = {
    id: 1, slug: 'tinyshop', name: 'Tinyshop', source: 'path', location: '/code/tinyshop', commit: 'abcdef1234567',
    scope: '', owner: 'me', private: false, status: 'active', modes: ['breakdown', 'concepts', 'mastery'], target: 4,
    headline: 'A small order API.', progress: { topics: { total: 2, done: 0 }, concepts: { total: 2, done: 1 } },
    imported_at: null, created_at: null,
  }
  detail = {
    ...summary,
    breakdown: {
      overview: { one_line: 'A small order API.', what_it_does: 'Takes orders over HTTP.', stack: [{ name: 'SQLite', why: 'One process.', evidence: [{ file: 'README.md', start: 5, end: 5 }] }], glossary: [] },
      architecture: { summary: 'Three layers.', diagram: '', reading_order: [{ module: 'api', why: 'Requests start here.' }],
        modules: [{ id: 'api', name: 'HTTP API', role: 'Parses requests.', paths: ['app/api.py'], depends_on: [], key_files: [], deep_dive: '', snippets: [] }] },
      flows: [{ id: 'place', name: 'Placing an order', trigger: 'POST /orders', diagram: '',
        steps: [{ file: 'app/api.py', symbol: 'handle_post_order', what: 'Check the body' }, { file: 'app/db.py', symbol: 'save', what: 'Insert the row' }] }],
      decisions: [
        { id: 'sqlite', title: 'SQLite for storage', decision: 'One connection.', why: 'One process serves everything.', provenance: 'documented', evidence: [{ file: 'README.md', start: 5, end: 5 }], alternatives: ['Postgres'], tradeoffs: [] },
        { id: 'dc', title: 'Orders are dataclasses', decision: 'A dataclass.', why: 'Probably simplicity.', provenance: 'inferred', evidence: [], alternatives: [], tradeoffs: [] },
      ],
      risks: [{ title: 'No table creation', severity: 'high', why: 'save fails.', what_to_check: 'Migrations.', where: [] }],
      review_checklist: ['Does a new endpoint validate its body?'],
      history: { summary: 'Built in two steps.', covered: 2, total: 3, eras: [{ id: 'start', name: 'Getting orders in', summary: 'The first version.', decisions: ['sqlite'],
        commits: [
          { sha: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2', date: '2026-01-02T10:00:00+00:00', subject: 'first', files: ['app/api.py', 'app/db.py'], what: 'The order API.', why: '', provenance: 'history' },
          { sha: 'b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3', date: '2026-01-05T10:00:00+00:00', subject: 'validate qty', files: ['app/orders.py'], what: 'Rejects a quantity below one.', why: 'Zero-item orders were being saved.', provenance: 'inferred', pr: 'https://github.com/acme/tinyshop/pull/7' },
        ] }] },
    },
    past_work: [{ id: 9, company: 'Tinyshop', role: 'Past experience: an order API' }],
    questions_by_mode: { mastery: 5, defend: 2 },
    proposals: [{ id: 'be-idem', name: 'Idempotent order creation', summary: 'Retries make one order.', status: 'proposed' }],
    topics: [{ id: 'rp-tinyshop-architecture', name: 'Tinyshop architecture', summary: '', edge: 0, target: 3, state: 'locked', kind: 'architecture',
      needs: [{ topic_id: 'be-api-design', name: 'API design', level: 1 }] }],
    concepts: [{ id: 'be-api-design', name: 'API design', summary: '', edge: 1, target: 3, state: 'learning', needs: [], why: 'A REST endpoint.', where: [] }],
    on_the_way: {
      towards: { id: 'rp-tinyshop-architecture', name: 'Tinyshop architecture' },
      steps: [{ id: 'net-http', name: 'HTTP', edge: 1, need: 2 }, { id: 'be-web-frameworks', name: 'Web frameworks', edge: 0, need: 2 }],
      levels_left: 3,
    },
    stock: [{ topic_id: 'rp-tinyshop-architecture', level: 2, questions: 0, unseen: 0, lesson: false, needs_topup: true }],
    modes_available: MODES,
    commands: { add: '/codebase-profile <path>', update: '/codebase-profile update tinyshop', top_up: '/codebase-profile top-up tinyshop' },
    studies_topics: true,
    tests: { configured: true, prepared: false, stale: false, command: 'uv run pytest -q', setup: 'uv sync', prepared_at: null },
    prep: {
      tasks: [], skeptical: true, set: false, lengths: [15, 30, 45], mock_lengths: [30, 45, 60],
      task_types: [
        { id: 'bugfix', name: 'Fix a bug', blurb: 'Find it, fix it.', mode: 'navigate', questions: 3, answered: 1, right: 1, score: 0.3 },
        { id: 'defend', name: 'Defend the design', blurb: 'Grilled.', mode: 'defend', questions: 2, answered: 0, right: 0, score: 0 },
        { id: 'history', name: 'Its history', blurb: 'Why each commit.', mode: 'history', questions: 0, answered: 0, right: 0, score: null },
      ],
      coverage: [
        { kind: 'module', id: 'api', name: 'HTTP API', topics: [{ id: 'rp-tinyshop-architecture', name: 'Tinyshop architecture' }], edge: 1, target: 3, questions: 4, answered: 4, right: 4, score: 0.9 },
        { kind: 'decision', id: 'sqlite', name: 'SQLite for storage', topics: [], edge: 0, target: 0, questions: 0, answered: 0, right: 0, score: null },
      ],
    },
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })
    if (/\/codebases$/.test(url)) return json({
      codebases: [summary], modes: MODES, folder: '/data/repos', commands: detail.commands,
      reading_path: {
        book: '500 Lines or Less', url: 'https://github.com/aosabook/500lines',
        chapters: [
          { id: 'web-server', title: 'A Simple Web Server', author: 'Greg Wilson', folder: 'web-server', weeks: 2,
            why: 'A small HTTP server.', topics: [{ id: 'net-http', name: 'HTTP' }],
            command: '/codebase-profile reading web-server', status: 'next', slug: null },
          { id: 'later', title: 'One real repository', author: '', folder: '', weeks: 0,
            why: 'Chosen when the chapters are underway.', topics: [], command: null, status: 'later', slug: null },
        ],
      },
    })
    if (/\/codebases\/import$/.test(url))
      return json({ folder: '/data/repos', reports: [{ slug: 'tinyshop', created: true, updated: false, unchanged: false, topics: 2,
        questions_added: 5, questions_retired: 0, stale: [], lessons_added: 1, errors: ["bank/q.yaml: questions[t9]: 'delete' isn't in 'app/db.py'"], warnings: [] }] })
    if (/\/codebases\/tinyshop$/.test(url) && method === 'GET') return json(detail)
    if (/\/codebases\/tinyshop$/.test(url) && method === 'PATCH') {
      await saves
      if (refuse) return json({ detail: refuse }, 422)
      detail = { ...detail, ...(body.modes ? { modes: body.modes } : {}), ...(body.private !== undefined ? { private: body.private } : {}),
        ...(body.prep_tasks ? { prep: { ...detail.prep, set: true, tasks: body.prep_tasks } } : {}),
        ...(body.skeptical !== undefined ? { prep: { ...detail.prep, set: true, skeptical: body.skeptical } } : {}) }
      return json(detail)
    }
    if (/\/codebases\/tinyshop\/file/.test(url))
      return json({ path: 'README.md', commit: 'abcdef1234567', lang: 'markdown', truncated: false,
        lines: ['# Tinyshop', '', 'An order API.', '', 'We use SQLite because one process serves everything.'] })
    if (/\/codebases\/tinyshop\/session$/.test(url)) return json({ session_id: 42, steps: 6 })
    if (/\/codebases\/tinyshop\/prep\/session$/.test(url)) return json({ session_id: 43, steps: 4 })
    if (/\/codebases\/tinyshop\/topup$/.test(url))
      return json({ ...detail, topup: { topic_id: 'rp-tinyshop-architecture', level: 2, task: body.task ?? null, added: 2, rejected: ["bank/app-topups.yaml: questions[app-1]: 'refund' isn't in 'app/orders.py'"] } })
    if (/\/codebases\/tinyshop\/mock$/.test(url)) return json({ session_id: 44, steps: 5, dropped: [] })
    if (/\/codebases\/tinyshop\/prepare$/.test(url))
      return json({ ok: true, output: '', tests: { ...detail.tests, prepared: true, prepared_at: '2026-11-19T10:00:00+00:00' } })
    if (/\/codebases\/tinyshop\/proposals$/.test(url)) return json({ ...detail, proposals: [], added: body.approve })
    return json({ detail: 'unexpected ' + url }, 404)
  }))
})

afterEach(() => vi.unstubAllGlobals())

function TopicPage() {
  const navigate = useNavigate()
  return <button onClick={() => navigate(-1)}>Back</button>
}

function show(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/codebases" element={<CodebasesPage />} />
          <Route path="/codebases/:slug" element={<CodebasePage />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
          <Route path="/topic/:id" element={<TopicPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the list', () => {
  it('shows each codebase and how to add one', async () => {
    show('/codebases')
    expect(await screen.findByText('Tinyshop')).toBeTruthy()
    expect(screen.getByText('A small order API.')).toBeTruthy()
    expect(screen.getByText('/codebase-profile <path>')).toBeTruthy()
  })
  it('shows the reading path, the next chapter and its command', async () => {
    show('/codebases')
    expect(await screen.findByRole('region', { name: 'Reading path' })).toBeTruthy()
    expect(screen.getByText('A Simple Web Server')).toBeTruthy()
    expect(screen.getByText('/codebase-profile reading web-server')).toBeTruthy()
    expect(screen.getByText('Next')).toBeTruthy()
    expect(screen.getByText('One real repository')).toBeTruthy()
    // The chapter you're on shows; the others fold away, each listed once.
    expect(screen.getByText('A Simple Web Server').closest('details')).toBeNull()
    expect(screen.getByText('One real repository').closest('details')).not.toBeNull()
    // Your codebases come before the path.
    const yours = screen.getByRole('region', { name: 'Your codebases' })
    expect(yours.compareDocumentPosition(screen.getByRole('region', { name: 'Reading path' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await expectAccessible()
  })
  it('imports, and says what failed', async () => {
    show('/codebases')
    fireEvent.click(await screen.findByRole('button', { name: /Import/ }))
    expect(await screen.findByText(/5 questions and 1 lessons added/)).toBeTruthy()
    expect(screen.getByText(/'delete' isn't in 'app\/db.py'/)).toBeTruthy()
  })
})

describe('a codebase', () => {
  it('reads its decisions with where each reason came from', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Decisions' }))
    expect(screen.getByText('SQLite for storage')).toBeTruthy()
    expect(screen.getByText('Documented')).toBeTruthy()
    expect(screen.getByText('Inferred')).toBeTruthy()
  })
  it('passes axe, its decisions and where each came from included', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Decisions' }))
    await expectAccessible()
  })

  it('reads its history era by era, each commit with what it did and why', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'History' }))
    expect(screen.getByText('Getting orders in')).toBeTruthy()
    expect(screen.getByText(/2 of 3 commits/)).toBeTruthy()
    expect(screen.getByText('Rejects a quantity below one.')).toBeTruthy()
    expect(screen.getByText('Zero-item orders were being saved.')).toBeTruthy()
    expect(screen.getByText('b2c3d4e')).toBeTruthy()
    expect(screen.getByText('SQLite for storage')).toBeTruthy() // the decision this era shaped
    expect(screen.getByText('Inferred')).toBeTruthy()
  })
  it('says when its profile has no history yet', async () => {
    detail = { ...detail, breakdown: { ...detail.breakdown, history: null } }
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'History' }))
    expect(screen.getByText(/No history in its profile/)).toBeTruthy()
  })
  it('opens a quoted file at its lines', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('button', { name: /README.md:5/ }))
    const dialog = await screen.findByRole('dialog')
    await waitFor(() => expect(within(dialog).getByText(/We use SQLite/)).toBeTruthy())
    expect(dialog.querySelector('[data-marked]')?.textContent).toContain('We use SQLite')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
  it('traces a flow step by step', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Flows' }))
    expect(screen.getByText('Placing an order')).toBeTruthy()
    expect(screen.getByRole('button', { name: /app\/db.py save/ })).toBeTruthy()
  })
  it('switches modes, each with how many questions it has', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    expect(screen.getByText('2 questions')).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Defend the design/))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && (c.body?.modes as string[])?.includes('defend'))).toBe(true))
  })
  it('keeps both of two quick changes, and puts back one the server refuses', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    const [concepts, defend] = [screen.getByLabelText(/^Concepts/), screen.getByLabelText(/Defend the design/)] as HTMLInputElement[]
    let save = () => {}
    saves = new Promise((resolve) => (save = resolve))
    fireEvent.click(concepts)
    await waitFor(() => expect(concepts.checked).toBe(false)) // off, before it's saved
    fireEvent.click(defend)
    await waitFor(() => expect(defend.checked).toBe(true))
    save()
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
      { modes: ['breakdown', 'mastery'] },
      { modes: ['breakdown', 'mastery', 'defend'] },
    ]))
    expect([concepts.checked, defend.checked]).toEqual([false, true])

    refuse = 'Its test env is being prepared: try again in a minute.'
    fireEvent.click(concepts)
    expect(await screen.findByText(refuse)).toBeTruthy()
    await waitFor(() => expect(concepts.checked).toBe(false))
  })
  it('links your own codebase to your past work', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    fireEvent.change(screen.getByLabelText('Your past work'), { target: { value: '9' } })
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.body?.application_id === 9)).toBe(true))
  })
  it('lists its concepts, its topics, what they need, and the top-up to ask for', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    expect(screen.getByText('A REST endpoint.')).toBeTruthy()
    expect(screen.getByText('Needs API design L1')).toBeTruthy()
    expect(screen.getByText('/codebase-profile top-up tinyshop')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/proposals') && (c.body?.approve as string[])[0] === 'be-idem')).toBe(true))
  })
  it('dismisses a missing concept on the second press: nothing brings it back', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Idempotent order creation' }))
    expect(calls.some((c) => c.url.endsWith('/proposals'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss for good?' }))
    await waitFor(() => expect(calls.find((c) => c.url.endsWith('/proposals'))?.body).toEqual({ dismiss: ['be-idem'] }))
  })
  it('is on the tab you left when you come back to it', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    fireEvent.click(screen.getByRole('link', { name: /^API design/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
    expect(screen.getByRole('radio', { name: 'Learn' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('A REST endpoint.')).toBeTruthy()
  })
  it('shows what Study teaches before its first topic opens, and how far each has to go', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    expect(screen.getByText(/Before Tinyshop architecture opens, Study teaches these first.*3 levels to go/)).toBeTruthy()
    const path = screen.getByRole('heading', { name: 'On the way' }).closest('.frame') as HTMLElement
    expect(within(path).getAllByRole('link').map((a) => a.textContent)).toEqual(['HTTP', 'Web frameworks'])
    expect(within(path).getByText('L1 of L2')).toBeTruthy()
  })
  it('prepares the test env its change tasks run', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    expect(screen.getByText('tests: uv run pytest -q')).toBeTruthy()
    expect(screen.getByText(/Not prepared yet/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Prepare test env' }))
    expect(await screen.findByText('Ready, prepared 2026-11-19.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Prepare again' })).toBeTruthy()
  })
  it('prepares you for an interview on it: task types, readiness, coverage, then a prep session', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Interview prep' }))
    expect(screen.getByText('30% · 1 of 3 right')).toBeTruthy() // unanswered questions count against you
    expect(screen.getByText('Weakest first: Defend the design.')).toBeTruthy()
    expect(screen.getByText('4 of 4 right')).toBeTruthy() // the HTTP API module, covered
    expect(screen.getByText(/1 part with no topic or question yet/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Fix a bug/))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && (c.body?.prep_tasks as string[])?.[0] === 'bugfix')).toBe(true))
    expect(await screen.findByText(/test env isn't prepared/)).toBeTruthy() // a change task picked
    fireEvent.click(screen.getByLabelText(/Its history/))
    expect(await screen.findByText(/No questions yet for: Its history/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText(/Skeptical interviewer/))
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.body?.skeptical === false)).toBe(true))
    fireEvent.change(screen.getByLabelText('Your past work'), { target: { value: '9' } })
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH' && c.body?.application_id === 9)).toBe(true))
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Length' })).getByRole('radio', { name: '45 min' }))
    fireEvent.click(screen.getByRole('button', { name: /Start prep/ }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.url.endsWith('/prep/session'))?.body).toEqual({ minutes: 45 })
  })
  it('writes more questions in the app for a topic level that ran out, saying what failed the checks', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Learn' }))
    fireEvent.click(screen.getByRole('button', { name: 'Write more for Tinyshop architecture L2' }))
    expect(await screen.findByText('2 questions added')).toBeTruthy()
    expect(screen.getByText('(1 left out)')).toBeTruthy()
    expect(calls.find((c) => c.url.endsWith('/topup'))?.body).toEqual({ topic_id: 'rp-tinyshop-architecture', level: 2 })
  })
  it('writes questions for a task type with none, but leaves change tasks to Claude Code', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Interview prep' }))
    expect(screen.queryByRole('button', { name: /Write more Fix a bug/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Write more Its history questions' }))
    await screen.findByText('2 questions added')
    expect(calls.find((c) => c.url.endsWith('/topup'))?.body).toEqual({ task: 'history' })
  })
  it('starts a timed mock with the tasks and length you choose', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('radio', { name: 'Interview prep' }))
    const group = screen.getByRole('group', { name: 'Mock tasks' })
    expect(within(group).queryByRole('button', { name: 'Its history' })).toBeNull() // no questions to ask
    fireEvent.click(within(group).getByRole('button', { name: 'Fix a bug' })) // off
    fireEvent.click(screen.getByRole('radio', { name: '60 min' }))
    fireEvent.click(screen.getByRole('button', { name: /Start mock/ }))
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(calls.find((c) => c.url.endsWith('/mock'))?.body).toEqual({ minutes: 60, tasks: ['defend'] })
  })
  it('starts a session on it', async () => {
    show('/codebases/tinyshop')
    fireEvent.click(await screen.findByRole('button', { name: /Study/ }))
    expect(await screen.findByText('Session page')).toBeTruthy()
  })
})
