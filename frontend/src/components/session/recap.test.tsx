// The end-of-session recap: what the time went on, when the next reviews fall due, and the vault
// line only when the vault wrote.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '../../api'
import { CompleteView, dueNextText } from './LessonStep'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
let today: Record<string, unknown>
let vaultError: string | null

beforeEach(() => {
  today = { streak: 0, due_reviews: 0, due_tomorrow: 3 }
  vaultError = null
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/graph')) return json({ tracks: [], topics: [{ id: 't1', name: 'Hashing' }], edges: [] })
    if (url.endsWith('/today')) return json(today)
    if (url.endsWith('/status')) return json({ vault_error: vaultError })
    return json({})
  }))
})

function Where() {
  return <output aria-label="address">{useLocation().pathname}</output>
}
const address = () => screen.getByLabelText('address').textContent

function wrap(summary: SessionSummary) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/session/1']}>
        <CompleteView summary={summary} />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
/** Presses a key wherever the keyboard is. */
const press = (key: string, extra: KeyboardEventInit = {}) => {
  const at = document.activeElement ?? document.body
  if (fireEvent.keyDown(at, { key, ...extra }) && key === 'Enter' && at.matches('button, a')) fireEvent.click(at)
}
const started = () => vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && /\/sessions\/|\/session$/.test(String(url))).map(([url]) => String(url).replace('/api', ''))

const base = { questions: 0, correct: 0, minutes: 12, topics: ['t1'] } as unknown as SessionSummary

describe('the end of a session', () => {
  it('with no questions, has no "right" percentage and says what was studied', async () => {
    wrap(base)
    expect(screen.getByRole('heading', { name: 'You studied 1 topic' })).toBeTruthy()
    expect(screen.queryByText(/sweet spot/)).toBeNull()
  })
  it('with questions and nothing learned, says how many were practised', () => {
    wrap({ ...base, questions: 7, correct: 5 })
    expect(screen.getByRole('heading', { name: 'You practised 7 questions' })).toBeTruthy()
    expect(screen.getByText(/sweet spot/)).toBeTruthy()
  })
  it('counts one of a thing as one', async () => {
    wrap({ ...base, questions: 1, correct: 1, minutes: 1 })
    expect(await screen.findByText('minute')).toBeTruthy()
    expect(screen.getByText('question')).toBeTruthy()
  })
  it('after a lesson you built, sends you back to the code that showed the gap', () => {
    const custom = {
      title: 'Test design', picks: { topics: ['t1'], tracks: [] }, minutes: 10, style: 'mixed' as const, goal_done: 0, goal_total: 0,
      dropped: [], path_left: 0, minutes_left: 0, next: null,
      built: { title: 'Structuring tests', studied: true, back_to: [{ kind: 'milestone' as const, title: 'API tests' }, { kind: 'leetcode' as const, title: 'Two Sum' }] },
    }
    wrap({ ...base, custom })
    expect(screen.getByText(/You've studied “Structuring tests”/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'API tests' }).getAttribute('href')).toBe('/practice/projects')
    expect(screen.getByRole('link', { name: 'Two Sum' }).getAttribute('href')).toBe('/practice/leetcode')
    expect(screen.queryByText(/0 of 0/)).toBeNull()
  })
  it('has what you would do next written while you read it', async () => {
    wrap(base)
    const asked = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/prepare')).map(([, init]) => init?.body)
    await waitFor(() => expect(asked()).toEqual(['{"session_id":null}']))
  })
  it('says when the next reviews fall due', async () => {
    wrap(base)
    expect(await screen.findByText('Due next: 3 reviews tomorrow.')).toBeTruthy()
  })
  it('says the vault was updated only when it is writing', async () => {
    wrap(base)
    expect(await screen.findByText(/vault has been updated/)).toBeTruthy()
  })
  it('says nothing of the vault when it is failing', async () => {
    vaultError = 'Folder missing'
    wrap(base)
    await screen.findByText(/Due next/)
    expect(screen.queryByText(/vault has been updated/)).toBeNull()
  })
  it('carries on with a custom session for any length', async () => {
    const picks = { topics: ['t1'], tracks: [] }
    wrap({
      ...base,
      custom: { title: 'Hashing', picks, minutes: 45, style: 'quick', goal_done: 1, goal_total: 2, dropped: [], path_left: 3, minutes_left: 60, next: null },
    })
    const box = screen.getByRole('spinbutton', { name: 'Minutes for Hashing' })
    expect((box as HTMLInputElement).value).toBe('45')
    fireEvent.change(box, { target: { value: '70' } })
    fireEvent.click(screen.getByRole('button', { name: 'Start Hashing' }))
    const sent = () => vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/sessions/custom'))
    await waitFor(() => expect(sent()).toBeTruthy())
    expect(JSON.parse(String(sent()![1]!.body))).toEqual({ ...picks, minutes: 70, style: 'quick' })
  })
})

describe('what next, at the end of a session', () => {
  let ready: Promise<void>
  beforeEach(() => {
    ready = Promise.resolve()
    const answer = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (init?.method !== 'POST' || !/session/.test(String(url))) return answer(url, init)
      await ready
      return json({ session_id: 8 })
    })
  })
  const repo = { slug: 'tinyshop', name: 'tinyshop' } as SessionSummary['repo']

  /** Enter, once the page takes it. */
  const enter = (to = '/') => waitFor(() => (press('Enter'), expect(address()).toBe(to)))

  it('Enter goes back to Today, and starts nothing', async () => {
    wrap(base)
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 })) // read out, and where Tab starts
    press('Enter') // a second press of the one that ended the last question: how it went stays up
    expect(address()).toBe('/session/1')
    await enter()
    expect(started()).toEqual([])
  })

  it('K keeps going, once however long it is held', async () => {
    let start = () => {}
    ready = new Promise((resolve) => (start = resolve))
    wrap(base)
    expect(screen.getByRole('button', { name: /Keep going · 15 min/ }).textContent).toContain('K')
    press('k', { repeat: true }) // still down from something before
    expect(started()).toEqual([])
    press('k')
    press('k', { repeat: true })
    await waitFor(() => expect((screen.getByRole('button', { name: /Keep going/ }) as HTMLButtonElement).disabled).toBe(true))
    press('k') // pressed again while the next one is on its way
    start()
    await waitFor(() => expect(address()).toBe('/session/8'))
    expect(started()).toEqual(['/sessions/daily'])
  })

  it('K carries on with the codebase, or the custom session, that it was', async () => {
    wrap({ ...base, repo })
    press('k')
    await waitFor(() => expect(started()).toEqual(['/codebases/tinyshop/session']))
    cleanup()
    vi.mocked(fetch).mockClear()
    wrap({ ...base, custom: { title: 'Hashing', picks: { topics: ['t1'], tracks: [] }, minutes: 45, style: 'quick', goal_done: 1, goal_total: 2, dropped: [], path_left: 3, minutes_left: 60, next: null } })
    fireEvent.keyDown(screen.getByRole('spinbutton'), { key: 'k' }) // typing in the length: not a key of the page
    expect(started()).toEqual([])
    press('k')
    await waitFor(() => expect(started()).toEqual(['/sessions/custom']))
    const [, init] = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/sessions/custom'))!
    expect(JSON.parse(String(init!.body))).toMatchObject({ minutes: 15 })
  })

  it('a link you are on keeps its own Enter, and ⌘K is still the palette', () => {
    wrap(base)
    screen.getByRole('link', { name: 'See your map' }).focus()
    press('Enter')
    expect(address()).toBe('/map')
    press('k', { metaKey: true })
    expect(started()).toEqual([])
  })

  it('a mock or a diagnostic offers Today too, with nothing to keep going', async () => {
    wrap({ ...base, known: ['t1'], unknown: [], uncertain: [] } as unknown as SessionSummary)
    press('k')
    expect(started()).toEqual([])
    await enter()
  })
})

describe('due next', () => {
  it('counts reviews waiting now first, then tomorrow', () => {
    expect(dueNextText({ due_reviews: 1, due_tomorrow: 4 })).toBe('Due next: 1 review waiting now.')
    expect(dueNextText({ due_reviews: 0, due_tomorrow: 0 })).toMatch(/nothing tomorrow/)
    expect(dueNextText(undefined)).toBeNull()
  })
})
