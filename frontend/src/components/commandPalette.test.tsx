// Cmd K as the keyboard and a screen reader meet it: one search box, its results read out as you move, and one
// session started however often you press Enter.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it } from 'vitest'
import { expectAccessible } from '../test/axe'
import { fakeServer, json } from '../test/fakeServer'
import { CommandPalette } from './CommandPalette'

const topic = (id: string, name: string) => ({ id, name, track_id: 'databases', state: 'frontier', edge: 0, target: 3, idle: false })
const graph = { tracks: [{ id: 'databases', name: 'Databases' }], topics: [topic('db-indexes', 'Indexes'), topic('db-joins', 'Joins')], edges: [] }
let server: ReturnType<typeof fakeServer>

beforeEach(() => {
  server = fakeServer([
    [/\/graph$/, () => graph],
    [/\/pulse$/, () => ({ due: 0, open_session: null })],
    [/\/subjects$/, () => ({ subjects: [], drafts: [] })],
    [/\/sessions\/daily$/, () => ({ session_id: 7 })],
  ])
})

function Page() {
  const [open, setOpen] = useState(true)
  return (
    <>
      {!open && <p>The page</p>}
      <CommandPalette open={open} setOpen={setOpen} />
    </>
  )
}

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<Page />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
          <Route path="/topic/:id" element={<p>Topic page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.getByRole('combobox', { name: 'Search pages and topics' })
}

/** The result a screen reader is told is marked. */
const marked = (search: HTMLElement) => document.getElementById(search.getAttribute('aria-activedescendant')!)!

describe('the results', () => {
  it('are read out as you move through them, and open with Enter', async () => {
    const search = show()
    await screen.findByRole('option', { name: /Indexes/ })
    expect(screen.getByRole('group', { name: 'Ready to learn now' })).toBeTruthy()
    fireEvent.change(search, { target: { value: 'databases' } })
    expect(marked(search).textContent).toContain('Indexes')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(marked(search).textContent).toContain('Joins')
    expect(marked(search).getAttribute('aria-selected')).toBe('true')
    await expectAccessible()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await screen.findByText('Topic page')).toBeTruthy()
  })

  it('say topics are still loading, or did not load, rather than that nothing matches', async () => {
    let load = (_: unknown) => {}
    server.routes.unshift([/\/graph$/, () => new Promise((resolve) => (load = resolve))])
    const search = show()
    fireEvent.change(search, { target: { value: 'zebra' } })
    expect(await screen.findByText('Loading topics…')).toBeTruthy()
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
    load(json({ detail: 'Down' }, 500))
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
    await waitFor(() => expect(server.sent(/\/graph$/)).toHaveLength(2))
    load(graph)
    expect(await screen.findByText('Nothing matches “zebra”.')).toBeTruthy()
  })

  it('close on Esc, wherever in it you clicked last', async () => {
    show()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(await screen.findByText('The page')).toBeTruthy()
  })
})

describe('your recent places', () => {
  const place = (at: string, name: string, under = '') => ({ at, name, under })
  const recent = async () => within(await screen.findByRole('group', { name: 'Recent' })).getAllByRole('option').map((o) => o.textContent)

  it('come first, the latest at the top, but for ones that are gone; typing searches everything instead', async () => {
    localStorage.setItem('tutor.recent:', JSON.stringify([
      place('/', 'Today'), // the page you're on
      place('/topic/db-joins', 'Joins', 'Map / Databases'),
      place('/topic/db-gone', 'A topic since removed', 'Map / Databases'),
      place('/codebases/tinyshop?tab=learn', 'Tinyshop', 'Practice / Codebases'),
    ]))
    const search = show()
    await screen.findByRole('option', { name: /Indexes/ })
    expect(await recent()).toEqual(['JoinsMap / Databases', 'TinyshopPractice / Codebases'])
    expect(marked(search).textContent).toContain('Joins')
    await expectAccessible()
    fireEvent.change(search, { target: { value: 'joi' } })
    expect(screen.queryByRole('group', { name: 'Recent' })).toBeNull()
    expect(marked(search).textContent).toContain('Joins')
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await screen.findByText('Topic page')).toBeTruthy()
  })

  it('leave room for what comes after them: a few, then your actions, the pages and topics ready to learn', async () => {
    localStorage.setItem('tutor.recent:', JSON.stringify(Array.from({ length: 12 }, (_, i) => place(`/interviews/${i}`, `Company ${i}`, 'Interviews'))))
    show()
    await screen.findByRole('group', { name: 'Ready to learn now' })
    expect(await recent()).toHaveLength(5)
    expect(screen.getAllByRole('group').map((g) => g.getAttribute('aria-label'))).toEqual(['Recent', 'Actions', 'Pages', 'Ready to learn now'])
  })
})

describe("starting today's session", () => {
  it('happens once, however often you press Enter', async () => {
    const search = show()
    await screen.findByRole('option', { name: /Start today's session/ })
    fireEvent.keyDown(search, { key: 'Enter' })
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(await screen.findByText('Session page')).toBeTruthy()
    expect(server.sent(/\/sessions\/daily$/)).toHaveLength(1)
  })

  it("isn't what a key still held down from opening it does", async () => {
    const search = show()
    await screen.findByRole('option', { name: /Start today's session/ })
    fireEvent.keyDown(search, { key: 'Enter', repeat: true })
    expect(server.sent(/\/sessions\/daily$/)).toHaveLength(0)
  })

  it("isn't offered before it's known whether one is open (starting one would end it)", async () => {
    let answer = (_: unknown) => {}
    server.routes.unshift([/\/pulse$/, () => new Promise((resolve) => (answer = resolve))])
    show()
    await screen.findByRole('option', { name: /Indexes/ })
    expect(screen.queryByRole('option', { name: /Start today's session/ })).toBeNull()
    answer({ due: 0, open_session: { id: 3, done: 2, total: 9, goal: null } })
    expect(await screen.findByRole('option', { name: /Resume your session/ })).toBeTruthy()
  })
})
