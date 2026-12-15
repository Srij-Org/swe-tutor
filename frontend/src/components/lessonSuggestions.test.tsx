// Lessons worth building: a fresh review is read for them by itself, an older one when you ask, and
// each can be dismissed and brought back. Plan lists the open ones.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LessonSuggestion } from '../api'
import { expectAccessible } from '../test/axe'
import { LessonSuggestionsCard, ReviewLessons } from './LessonSuggestions'

const suggestion = (extra: Partial<LessonSuggestion> = {}): LessonSuggestion => ({
  id: 1, title: 'Structuring tests', covers: ['One behaviour per test'], level: 2, status: 'suggested', fit: 'learn',
  topic: { id: 'tool-test-design', name: 'Test design', edge: 1 }, new_topic: null, track: 'Tooling',
  sources: [{ kind: 'milestone', id: 7, title: 'Tests', why: 'Your tests each check several things.', points: [1] }], ...extra,
})

let list: LessonSuggestion[]
let posts: { url: string; body: unknown }[]
let fail: boolean

beforeEach(() => {
  list = [suggestion()]
  posts = []
  fail = false
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body))
      posts.push({ url, body })
      if (fail) return new Response(JSON.stringify({ detail: 'Claude is busy' }), { status: 503 })
      if (url.endsWith('/status')) list = list.map((s) => ({ ...s, status: body.status }))
    }
    return new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json' } })
  }))
})

function show(ui: React.ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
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

describe('on Plan', () => {
  it('lists the open ones with where they came from, and leaves when the last is dismissed', async () => {
    list = [suggestion({ fit: 'new', topic: null, new_topic: 'Naming tests well', sources: [...suggestion().sources,
      { kind: 'leetcode', id: 3, title: 'Two Sum', why: 'Seen again here.', points: [1] }] })]
    show(<LessonSuggestionsCard />)
    expect(await screen.findByText('Seen in 2 reviews')).toBeTruthy()
    expect(screen.getByText('Seen again here.')).toBeTruthy()
    expect(screen.getByText(/Naming tests well, a new topic in Tooling · from Tests, Two Sum/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Structuring tests' }))
    await waitFor(() => expect(screen.queryByText('Lessons worth building')).toBeNull())
  })
})
