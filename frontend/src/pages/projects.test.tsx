// Writing while building a project: what to write and a template to copy, notes kept with the
// milestone, and the review's notes on the writing.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Milestone, Project } from '../api'
import { logEntry } from '../components/projects/WriteItDown'
import { ProjectsPage } from './Projects'

let calls: { url: string; method: string; body?: Record<string, unknown> }[]
let project: Project
const copied: string[] = []

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const milestone = (id: number, title: string, extra: Partial<Milestone> = {}): Milestone => ({
  id, title, description: '', acceptance: ['It works'], status: 'todo', review: {}, notes: '', topics: [], ...extra,
})

beforeEach(() => {
  calls = []
  copied.length = 0
  project = {
    id: 1, title: 'Notes in the terminal', pitch: 'A notes app.', status: 'active', est_hours: 8, stack: ['Python'],
    scale_challenges: [], repo_path: '~/code/notes', topics: [], obsidian_uri: 'obsidian://open',
    milestones: [
      milestone(1, 'Add and list', {
        status: 'done',
        notes: 'Plain text, one note per line.',
        review: {
          summary: 'Works.', passed: true, issues: [], acceptance_met: [true],
          design_questions: ['Why a text file rather than JSON?'],
          writing: ['"fix stuff" says nothing; say what changed and why.'],
        },
      }),
      milestone(2, 'Search and delete', { notes: 'Half done' }),
    ],
  }
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (/\/projects$/.test(url)) return json([project])
    if (/\/projects\/path$/.test(url)) return json([])
    if (/\/progression$/.test(url))
      return json({
        coding: { topics: 2, writable: 2, answers: 5, make_due: false, last_make: null },
        build: { gate: { id: 'py', name: 'Python basics', level: 2, have: 1 }, open: false, every: 4, since_last: 0, done: 0 },
        path: [],
      })
    if (/\/milestones\/\d+\/(status|review)$/.test(url)) return json({ ...project })
    return json({}, 500)
  }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ProjectsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('writing while building', () => {
  it('a log entry is dated and titled, with places for the plan, decisions and problems', () => {
    const entry = logEntry('Search and delete', '2026-10-28')
    expect(entry.startsWith('## 2026-10-28 · Search and delete')).toBe(true)
    expect(entry).toMatch(/Plan:[\s\S]*Decision:[\s\S]*Problem:[\s\S]*Learned:/)
  })

  it("dates an entry by the day it is where you are", () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-10T23:30:00Z') })
    expect(logEntry('Search and delete')).toMatch(/^## 2026-06-11 · /)
  })

  it('shows what to write, the last review\'s questions to answer, and copies a template', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: /Write it down/ }))
    expect(screen.getByText(/stuck for 10\+ minutes/)).toBeTruthy()
    expect(screen.getByText('Answer these in LOG.md (from the last review)')).toBeTruthy()
    expect(screen.getByText('Why a text file rather than JSON?')).toBeTruthy() // the done milestone is folded
    expect(screen.queryByText('Copy README outline')).toBeNull() // only on the first milestone
    fireEvent.click(screen.getByRole('button', { name: /Copy log entry/ }))
    await waitFor(() => expect(copied[0]).toMatch(/^## \d{4}-\d{2}-\d{2} · Search and delete/))
    expect(await screen.findByText('Copied')).toBeTruthy()
  })

  it('keeps your notes and sends them with Mark done, once you press it twice', async () => {
    show()
    const box = (await screen.findByPlaceholderText(/What did you build/)) as HTMLTextAreaElement
    expect(box.value).toBe('Half done')
    fireEvent.change(box, { target: { value: 'Search is case-insensitive; delete checks the number.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark done without review' }))
    expect(calls.some((c) => c.method === 'POST')).toBe(false) // one press can't close a milestone
    fireEvent.click(screen.getByRole('button', { name: 'Click again to mark it done' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
    const post = calls.find((c) => c.method === 'POST')!
    expect(post.url).toBe('/api/milestones/2/status')
    expect(post.body).toEqual({ status: 'done', notes: 'Search is case-insensitive; delete checks the number.' })
  })

  it('keeps notes and a folder you typed and left, until the review has them', async () => {
    show()
    const notes = async () => (await screen.findByPlaceholderText(/What did you build/)) as HTMLTextAreaElement
    const folder = () => screen.getByDisplayValue(/^~\/code/) as HTMLInputElement
    fireEvent.change(await notes(), { target: { value: 'Search ignores case.' } })
    fireEvent.change(folder(), { target: { value: '~/code/notes-2' } })
    cleanup()
    show()
    expect((await notes()).value).toBe('Search ignores case.')
    expect(folder().value).toBe('~/code/notes-2')
    fireEvent.click(screen.getByRole('button', { name: 'Review my code' }))
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ repo_path: '~/code/notes-2', notes: 'Search ignores case.' }))
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/projects')).length).toBeGreaterThan(2)) // it's in, and read again
    cleanup()
    show()
    expect([(await notes()).value, folder().value]).toEqual(['Half done', '~/code/notes']) // what the server has
  })

  it('a reviewed milestone shows your notes and the review\'s notes on your writing', async () => {
    show()
    fireEvent.click(await screen.findByText('Add and list'))
    expect(screen.getByText('Plain text, one note per line.')).toBeTruthy()
    expect(screen.getByText('"fix stuff" says nothing; say what changed and why.')).toBeTruthy()
  })
})

describe('the Projects page', () => {
  it('puts your project first, and folds how your code gets harder away below it', async () => {
    show()
    const yours = await screen.findByText('Notes in the terminal')
    const ladder = await screen.findByText('How your code gets harder')
    expect(yours.compareDocumentPosition(ladder) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(ladder.closest('details')!.open).toBe(false)
  })
})
