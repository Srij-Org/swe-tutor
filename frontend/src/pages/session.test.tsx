// The session page: header, ending a session and its recap, and a session that doesn't exist.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Step } from '../api'
import { item, itemStep, result } from '../test/fixtures'
import { NotFoundPage } from './NotFound'
import { SessionPage } from './Session'

type Handler = (url: string, init?: RequestInit) => unknown
let routes: [RegExp, Handler][]

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  routes = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const hit = routes.find(([re]) => re.test(url))
    if (!hit) return json({})
    const out = await hit[1](url, init)
    return out instanceof Response ? out : json(out)
  }))
})

function open(path = '/session/1') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/session/:id" element={<SessionPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const step: Step = itemStep(item('mcq'))

describe('the session header', () => {
  it('counts the step you are on, as Today does', async () => {
    routes.push([/\/current$/, () => step])
    open()
    expect(await screen.findByText(/Step 4 of ~10/)).toBeTruthy() // 3 done: this is the 4th
    expect(screen.getByText(/about 20 min left/)).toBeTruthy()
  })

  it('offers Skip only until you answer', async () => {
    routes.push([/\/current$/, () => step], [/\/answer$/, () => result(1)])
    open()
    await screen.findByText('Skip')
    fireEvent.keyDown(document.body, { key: 'a' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await screen.findByText('Correct')
    expect(screen.queryByText('Skip')).toBeNull()
  })
})

describe('ending a session', () => {
  it('takes two clicks, says it is ending, and recaps what was learned', async () => {
    let finish!: (r: Response) => void
    routes.push([/\/current$/, () => step], [/\/end$/, () => new Promise<Response>((r) => (finish = r))])
    routes.push([/\/graph$/, () => ({ tracks: [], edges: [], topics: [{ id: 'tool-shell', name: 'Terminal and shell basics' }] })])
    open()
    const end = await screen.findByText('End session')
    fireEvent.click(end)
    expect(screen.getByText('Click again to end')).toBeTruthy()
    fireEvent.click(screen.getByText('Click again to end'))
    expect(await screen.findByText(/Ending the session/)).toBeTruthy()
    expect(screen.queryByText(/Writing your next question/)).toBeNull()
    finish(json({ summary: { questions: 4, correct: 3, topics: ['tool-shell'], minutes: 12,
      learned: [{ topic_id: 'tool-shell', level: 2 }], confirmed: [] } }))
    expect(await screen.findByText('1 level learned')).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/Terminal and shell basics · L2/)).toBeTruthy())
  })
})

describe("a session that doesn't exist", () => {
  it('says so and offers the way back, not a retry that can never work', async () => {
    routes.push([/\/current$/, () => json({ detail: 'Session not found' }, 404)])
    open('/session/999')
    expect(await screen.findByText('Session not found')).toBeTruthy()
    expect(screen.getByText('Back to Today')).toBeTruthy()
    expect(screen.queryByText('Try again')).toBeNull()
  })
})

describe('an address the app does not have', () => {
  it('shows a page saying so instead of nothing', () => {
    open('/nowhere/at/all')
    expect(screen.getByText("There's no page here")).toBeTruthy()
  })
})
