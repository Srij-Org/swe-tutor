// Add a subject: say what you want to learn, wait while Claude drafts it, trim the draft, add it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubjectDraft } from '../api'
import { expectAccessible } from '../test/axe'
import { fakeJobs, lookAgain } from '../test/fakeJobs'
import { SubjectWizardPage } from './SubjectWizard'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const REQUEST = { what: 'Astronomy', why: 'Stargazing', known: '', depth: 'light' as const }

function ready(): SubjectDraft {
  return {
    slug: 'astronomy',
    state: 'ready',
    error: '',
    problems: [],
    request: REQUEST,
    subject: { name: 'Astronomy', description: 'The sky and what is in it.', style: 'theory', goal: 'I want to understand the sky.' },
    tracks: [
      {
        id: 'ast-sky',
        name: 'The night sky',
        description: 'What you see.',
        topics: [
          { id: 'ast-stars', name: 'Stars', summary: 'Balls of gas.', target_level: 3 },
          { id: 'ast-moon', name: 'Phases of the Moon', summary: 'Why it changes.', target_level: 2 },
        ],
      },
    ],
    counts: { topics: 2, misconceptions: 1, contrasts: 1 },
  }
}

let draft: SubjectDraft
let calls: { method: string; url: string; body: unknown }[]
let jobs: ReturnType<typeof fakeJobs>

beforeEach(() => {
  draft = ready()
  calls = []
  jobs = fakeJobs()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      const job = jobs.reply(url)
      if (job) return job
      calls.push({ method, url, body })
      if (url.includes('/subjects/estimate')) return json({ usd: 0.4, high: 0.8, subscription: false })
      if (method === 'POST' && url.endsWith('/subjects/drafts')) {
        jobs.begin('subject_draft', 'astronomy', { title: body.what, subject: null })
        draft = { ...draft, state: 'writing', subject: null, tracks: [] }
        return json(draft)
      }
      if (method === 'PATCH' && body.name) {
        draft = { ...draft, subject: { ...draft.subject!, name: body.name } }
        return json(draft)
      }
      if (method === 'PATCH') {
        draft = { ...draft, tracks: draft.tracks.map((t) => ({ ...t, topics: t.topics.filter((x) => x.id !== body.remove_topic) })), counts: { topics: 1, misconceptions: 1, contrasts: 0 } } as SubjectDraft
        return json(draft)
      }
      if (method === 'POST' && url.endsWith('/add')) return json({ id: 'astronomy' })
      if (url.endsWith('/subjects/drafts/astronomy')) return json(draft)
      return json({})
    }),
  )
})

function Where() {
  const { pathname, search } = useLocation()
  return <p data-testid="where">{pathname + search}</p>
}

function show(at: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/subjects/new" element={<SubjectWizardPage />} />
          <Route path="/subjects/drafts/:slug" element={<SubjectWizardPage />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Add a subject', () => {
  it('asks what to learn, says what it costs, then starts the draft', async () => {
    show('/subjects/new?next=/welcome')
    expect(await screen.findByText(/Costs about \$0\.40/)).toBeTruthy()
    const draftIt = screen.getByText('Draft my subject').closest('button')!
    expect(draftIt.disabled).toBe(true) // nothing to draft yet
    fireEvent.change(screen.getByLabelText('What do you want to learn?'), { target: { value: 'Astronomy' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    fireEvent.click(draftIt)
    expect(await screen.findByText(/Claude is drafting your map of Astronomy/)).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ what: 'Astronomy', why: '', known: '', depth: 'light' })
    await expectAccessible()
  })

  it("says how long it's taking, and opens on the draft when it's ready", async () => {
    show('/subjects/new')
    fireEvent.change(await screen.findByLabelText('What do you want to learn?'), { target: { value: 'Astronomy' } })
    fireEvent.click(screen.getByText('Draft my subject'))
    expect((await screen.findByText(/usually about 2 minutes/)).closest('p')!.textContent).toMatch(/0:0\d so far/)
    draft = ready()
    jobs.end('subject_draft', { result: null })
    await lookAgain()
    expect(await screen.findByText('Phases of the Moon')).toBeTruthy()
    await waitFor(() => expect(jobs.all[0].seen).toBe(true)) // you're looking at it: nothing to announce
  })

  it('keeps what you typed until you draft it', async () => {
    show('/subjects/new')
    fireEvent.change(await screen.findByLabelText('What do you want to learn?'), { target: { value: 'Astronomy' } })
    fireEvent.change(screen.getByLabelText(/^Why\?/), { target: { value: 'Stargazing' } })
    cleanup()
    show('/subjects/new')
    expect((await screen.findByLabelText('What do you want to learn?') as HTMLInputElement).value).toBe('Astronomy')
    fireEvent.click(screen.getByText('Draft my subject'))
    expect(await screen.findByText(/Claude is drafting your map/)).toBeTruthy()
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ what: 'Astronomy', why: 'Stargazing' })
    cleanup()
    show('/subjects/new')
    expect((await screen.findByLabelText('What do you want to learn?') as HTMLInputElement).value).toBe('')
  })

  it('shows the draft to trim, then adds it and goes back where you came from', async () => {
    show('/subjects/drafts/astronomy?next=/welcome')
    expect(await screen.findByText('Phases of the Moon')).toBeTruthy()
    expect(screen.getByText(/2 topics in 1 track/)).toBeTruthy()
    await expectAccessible()

    fireEvent.click(screen.getByRole('button', { name: 'Remove Stars' }))
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false) // nothing writes it again
    fireEvent.click(screen.getByRole('button', { name: 'Remove for good?' }))
    await waitFor(() => expect(screen.queryByText('Stars')).toBeNull())
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ remove_topic: 'ast-stars' })
    // The last topic can't be removed: a subject needs one.
    expect((screen.getByRole('button', { name: 'Remove Phases of the Moon' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByText('Add Astronomy to my subjects'))
    expect((await screen.findByTestId('where')).textContent).toBe('/welcome')
  })

  it("keeps a name you've typed as you trim, and adds the subject with it", async () => {
    show('/subjects/drafts/astronomy?next=/welcome')
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'The night sky' } })
    fireEvent.click(screen.getByRole('button', { name: 'Remove Stars' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove for good?' }))
    await waitFor(() => expect(screen.queryByText('Stars')).toBeNull())
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('The night sky')
    fireEvent.click(screen.getByRole('button', { name: 'Add The night sky to my subjects' }))
    expect((await screen.findByTestId('where')).textContent).toBe('/welcome')
    const wrote = calls.filter((c) => c.method !== 'GET').map((c) => (c.method === 'PATCH' ? c.body : c.url))
    expect(wrote).toEqual([{ remove_topic: 'ast-stars' }, { name: 'The night sky' }, '/api/subjects/drafts/astronomy/add'])
  })

  it("won't add a draft with problems, and says what they are", async () => {
    draft = { ...ready(), problems: ['ast-moon: unknown prerequisite ast-sun'] }
    show('/subjects/drafts/astronomy')
    expect(await screen.findByText('ast-moon: unknown prerequisite ast-sun')).toBeTruthy()
    expect((screen.getByText('Add Astronomy to my subjects').closest('button') as HTMLButtonElement).disabled).toBe(true)
  })

  it('offers to try again when the draft failed', async () => {
    draft = { ...ready(), state: 'failed', error: 'Claude is busy. Try again.', subject: null, tracks: [] }
    show('/subjects/drafts/astronomy')
    expect(await screen.findByText('Claude is busy. Try again.')).toBeTruthy()
    expect(screen.getByText('Try again')).toBeTruthy()
  })
})
