// Lessons worth building: a fresh review is read for them by itself, an older one when you ask, and
// each can be dismissed and brought back. Plan lists the open ones.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LessonSuggestion } from '../api'
import { expectAccessible } from '../test/axe'
import { setCurrentSubject } from '../subjectStore'
import { LessonSuggestionsCard, ReviewLessons } from './LessonSuggestions'

const suggestion = (extra: Partial<LessonSuggestion> = {}): LessonSuggestion => ({
  id: 1, title: 'Structuring tests', covers: ['One behaviour per test'], level: 2, status: 'suggested', fit: 'learn',
  topic: { id: 'tool-test-design', name: 'Test design', edge: 1 }, new_topic: null, track: 'Tooling', checks_first: 0, extended: false, best_after: [],
  sources: [{ kind: 'milestone', id: 7, title: 'Tests', why: 'Your tests each check several things.', points: [1] }], ...extra,
})

let list: LessonSuggestion[]
let posts: { url: string; body: unknown }[]
let fail: boolean
let writing: Promise<void> // a lesson, held back
let features: string[]
const asked: string[] = []

beforeEach(() => {
  features = ['projects']
  asked.length = 0
  list = [suggestion()]
  posts = []
  fail = false
  writing = Promise.resolve()
  setCurrentSubject('swe')
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    asked.push(url)
    if (url.endsWith('/status') && init?.method !== 'POST') return new Response(JSON.stringify({ features }), { headers: { 'Content-Type': 'application/json' } })
    if (init?.method === 'POST') {
      const body = init.body ? JSON.parse(String(init.body)) : undefined
      posts.push({ url, body })
      if (fail) return new Response(JSON.stringify({ detail: 'Claude is busy' }), { status: 503 })
      if (url.endsWith('/study')) return new Response(JSON.stringify({ session_id: 12 }), { headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/build')) await writing
      if (url.endsWith('/build')) list = list.map((s) => ({ ...s, title: body.title, status: 'built', checks_first: 2 }))
      if (url.endsWith('/extend')) list = [...list.map((s) => ({ ...s, extended: true })), suggestion({ id: 20, title: 'Mocking', best_after: ['Fixtures'], sources: [{ kind: 'follow_on', id: 1, title: 'Structuring tests', why: 'The next step.', points: [1] }] })]
      if (url.endsWith('/ask')) list = [...list, suggestion({ id: 9, title: 'Fixtures', sources: [{ kind: 'request', id: 5, title: body.text, why: 'You asked.', points: [1] }] })]
      if (url.endsWith('/status')) list = list.map((s) => ({ ...s, status: body.status }))
    }
    if (url.endsWith('/subjects')) return new Response(JSON.stringify({ subjects: [{ id: 'swe', active: true }, { id: 'psy', active: true }] }), { headers: { 'Content-Type': 'application/json' } })
    return new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } })
  }))
})

function show(ui: React.ReactNode, qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><Routes><Route path="/" element={ui} /><Route path="/session/:id" element={<p>The session</p>} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('under a review', () => {
  it('reads a review just back by itself, once, and shows why and what it covers', async () => {
    show(<ReviewLessons kind="milestone" id={7} fresh />)
    expect(await screen.findByText('Your tests each check several things.')).toBeTruthy()
    expect(screen.getByText('One behaviour per test')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Test design' }).getAttribute('href')).toBe('/topic/tool-test-design')
    expect(posts).toEqual([{ url: '/api/lesson-suggestions/check', body: { kind: 'milestone', id: 7 } }])
    await expectAccessible()
  })

  it('waits to be asked about an older review', async () => {
    show(<ReviewLessons kind="milestone" id={7} />)
    expect(posts).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Suggest lessons' }))
    expect(await screen.findByText('Structuring tests')).toBeTruthy()
  })

  it('shows what was found before without asking again, and only for this review', async () => {
    list = [suggestion(), suggestion({ id: 2, title: 'From an earlier review', sources: [{ ...suggestion().sources[0], old: true }] }),
      suggestion({ id: 3, title: 'From LeetCode', sources: [{ ...suggestion().sources[0], kind: 'leetcode' }] })]
    show(<ReviewLessons kind="milestone" id={7} checked />)
    expect(await screen.findByText('Structuring tests')).toBeTruthy()
    expect(screen.queryByText(/^From/)).toBeNull()
    expect(posts).toEqual([])
  })

  it('says when there is nothing to build', async () => {
    list = []
    show(<ReviewLessons kind="leetcode" id={3} fresh />)
    expect(await screen.findByText('Nothing in this review needs a lesson of its own.')).toBeTruthy()
  })

  it('a failure can be tried again', async () => {
    fail = true
    show(<ReviewLessons kind="milestone" id={7} fresh />)
    const again = await screen.findByRole('button', { name: /again|retry/i })
    fail = false
    fireEvent.click(again)
    expect(await screen.findByText('Structuring tests')).toBeTruthy()
  })

  it('dismisses a suggestion and brings it back', async () => {
    show(<ReviewLessons kind="milestone" id={7} checked />)
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss Structuring tests' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bring back Structuring tests' }))
    expect(await screen.findByRole('button', { name: 'Dismiss Structuring tests' })).toBeTruthy()
    expect(posts.map((p) => p.body)).toEqual([{ status: 'dismissed' }, { status: 'suggested' }])
  })
})

describe('building one', () => {
  it('lets you change the title and what it covers, then study it', async () => {
    show(<ReviewLessons kind="milestone" id={7} checked />)
    fireEvent.click(await screen.findByRole('button', { name: 'Build Structuring tests' }))
    expect(posts).toEqual([]) // nothing is written until you say so
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Structuring my tests' } })
    fireEvent.change(screen.getByLabelText('What it covers, one per line'), { target: { value: 'Arrange, act, assert\nFixtures' } })
    await expectAccessible()
    fireEvent.click(screen.getByRole('button', { name: 'Build this lesson' }))
    const study = await screen.findByRole('button', { name: 'Study Structuring my tests' })
    expect(posts).toEqual([{ url: '/api/lesson-suggestions/1/build',
      body: { title: 'Structuring my tests', covers: ['Arrange, act, assert', 'Fixtures'] } }])
    expect(screen.getByText(/quick check on 2 topics/)).toBeTruthy()
    fireEvent.click(study)
    expect(await screen.findByText('The session')).toBeTruthy()
  })

  it('keeps what you typed when the build fails', async () => {
    show(<ReviewLessons kind="milestone" id={7} checked />)
    fireEvent.click(await screen.findByRole('button', { name: 'Build Structuring tests' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Mine' } })
    fail = true
    fireEvent.click(screen.getByRole('button', { name: 'Build this lesson' }))
    expect(await screen.findByText(/Claude is busy/)).toBeTruthy()
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Mine')
  })

  it('is as you left it if you go and come back, being written or not', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }) // the app's: one for every page
    const again = () => {
      cleanup()
      show(<ReviewLessons kind="milestone" id={7} checked />, qc)
    }
    again()
    fireEvent.click(await screen.findByRole('button', { name: 'Build Structuring tests' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Mine' } })
    again()
    expect(((await screen.findByLabelText('Title')) as HTMLInputElement).value).toBe('Mine')
    let done = () => {}
    writing = new Promise((resolve) => (done = resolve))
    fireEvent.click(screen.getByRole('button', { name: 'Build this lesson' }))
    expect(await screen.findByText(/Writing your lesson/)).toBeTruthy()
    again()
    expect(await screen.findByText(/Writing your lesson/)).toBeTruthy()
    fireEvent.submit(screen.getByLabelText('Title').closest('form')!) // it isn't written, and paid for, twice
    done()
    expect(await screen.findByRole('button', { name: 'Study Mine' })).toBeTruthy()
    expect(screen.queryByLabelText('Title')).toBeNull()
    expect(posts.filter((p) => p.url.endsWith('/build'))).toHaveLength(1)
  })

  it('lets go of what you typed when you cancel', async () => {
    show(<ReviewLessons kind="milestone" id={7} checked />)
    fireEvent.click(await screen.findByRole('button', { name: 'Build Structuring tests' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Mine' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Build Structuring tests' }))
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Structuring tests')
  })
})

describe('on Plan', () => {
  it('lists the open ones with where they came from, and drops one you dismiss', async () => {
    list = [suggestion({ fit: 'new', topic: null, new_topic: 'Naming tests well', sources: [...suggestion().sources,
      { kind: 'leetcode', id: 3, title: 'Two Sum', why: 'Seen again here.', points: [1] }] })]
    show(<LessonSuggestionsCard />)
    expect(await screen.findByText('Seen 2 times')).toBeTruthy()
    expect(screen.getByText('Seen again here.')).toBeTruthy()
    expect(screen.getByText(/Naming tests well, a new topic in Tooling · from Tests, Two Sum/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Structuring tests' }))
    await waitFor(() => expect(screen.queryByText('Structuring tests')).toBeNull())
  })

  it('builds on a lesson you studied: what comes next joins the suggestions', async () => {
    list = [suggestion({ status: 'studied' })]
    show(<LessonSuggestionsCard />)
    expect(await screen.findByText('Studied (1)')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Build on Structuring tests', hidden: true }))
    expect(await screen.findByText('Mocking')).toBeTruthy()
    expect(screen.getByText(/from your lesson “Structuring tests”/)).toBeTruthy()
    expect(screen.getByText(/Best after: Fixtures/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Build Mocking' })).toBeTruthy() // yours to approve
    expect(posts.map((p) => p.url)).toEqual(['/api/lesson-suggestions/1/extend'])
    expect(screen.queryByRole('button', { name: 'Build on Structuring tests', hidden: true })).toBeNull()
  })

  it('takes a lesson you ask for in your own words, kept until you do', async () => {
    list = []
    show(<LessonSuggestionsCard />)
    fireEvent.change(await screen.findByLabelText('Something else you want a lesson on'), { target: { value: 'pytest fixtures' } })
    cleanup()
    show(<LessonSuggestionsCard />)
    await screen.findByDisplayValue('pytest fixtures')
    fireEvent.click(screen.getByRole('button', { name: 'Suggest a lesson' }))
    expect(await screen.findByText('Fixtures')).toBeTruthy()
    expect(screen.getByText(/from your request/)).toBeTruthy()
    expect(posts).toEqual([{ url: '/api/lesson-suggestions/ask', body: { text: 'pytest fixtures' } }])
    expect(screen.queryByDisplayValue('pytest fixtures')).toBeNull()
    await expectAccessible()
  })

  it("shows where there are projects, whichever subject that is, and asks for nothing elsewhere", async () => {
    setCurrentSubject('psy')
    show(<LessonSuggestionsCard />)
    expect(await screen.findByText('Lessons worth building')).toBeTruthy()
    cleanup()
    features = []
    asked.length = 0
    show(<LessonSuggestionsCard />)
    await waitFor(() => expect(asked).toContain('/api/status'))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByText('Lessons worth building')).toBeNull()
    expect(asked).not.toContain('/api/lesson-suggestions')
  })
})
