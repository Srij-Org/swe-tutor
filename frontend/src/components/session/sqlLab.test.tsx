// The SQL lab: an SQL question shows its tables, runs your query without submitting, and once marked
// shows your result beside the expected one; Practice -> Labs starts a lab session.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ItemPayload } from '../../api'
import { kindLabel } from '../../labels'
import { LabsPage } from '../../pages/Labs'
import { expectedSql, hasAnswer, ItemInput, SqlTable, toResponse, type Draft } from './ItemInputs'

const SETUP = "CREATE TABLE customers (id INTEGER, name TEXT);\nINSERT INTO customers VALUES (1, 'Ada'), (2, NULL);"
const item = { id: 9, kind: 'sql', prompt: 'Every customer name.', level: 2, difficulty: 2, starter_code: SETUP } as unknown as ItemPayload
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
let calls: { url: string; body: Record<string, unknown> }[]

beforeEach(() => {
  calls = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} })
    if (url.endsWith('/sql/run')) return json({ columns: ['name'], rows: [['Ada'], [null]], error: '', truncated: false })
    if (url.endsWith('/labs')) {
      return json({ labs: [{ id: 'sql', name: 'SQL', questions: 4, ready: true, topics: [
        { id: 'db-sql-basics', name: 'Relational model and SQL basics', edge: 2, target: 3 },
        { id: 'db-sql-joins', name: 'Joins, aggregation and subqueries', edge: 0, target: 3 },
      ] }] })
    }
    if (url.endsWith('/sessions/lab')) return json({ session_id: 42, steps: 3 })
    return json({})
  }))
})

function Harness() {
  const [draft, setDraft] = useState<Draft>({})
  return (
    <>
      <ItemInput item={item} draft={draft} setDraft={setDraft} disabled={false} />
      <p data-testid="ready">{String(hasAnswer(item, draft))}</p>
      <p data-testid="response">{JSON.stringify(toResponse(item, draft))}</p>
    </>
  )
}

describe('an SQL question', () => {
  it('shows its tables, and runs your query without submitting', async () => {
    render(<Harness />)
    expect(kindLabel('sql')).toBe('SQL query')
    expect(screen.getByText(/CREATE TABLE customers/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Your query/), { target: { value: 'SELECT name FROM customers' } })
    expect(screen.getByTestId('ready').textContent).toBe('true')
    expect(JSON.parse(screen.getByTestId('response').textContent!)).toEqual({ text: 'SELECT name FROM customers' })
    fireEvent.click(screen.getByRole('button', { name: /Run it/ }))
    const table = await screen.findByRole('table', { name: 'Your result' })
    expect(within(table).getAllByRole('row').map((r) => r.textContent)).toEqual(['name', 'Ada', 'NULL'])
    expect(calls.find((c) => c.url.endsWith('/sql/run'))!.body).toEqual({ item_id: 9, query: 'SELECT name FROM customers' })
  })

  it('shows the expected result, saying whether its order counts, and an error as an error', () => {
    const want = expectedSql(JSON.stringify({ columns: ['n'], rows: [[2], [1]], ordered: true }))
    expect(want.ordered).toBe(true)
    render(<SqlTable run={want.run} label="Expected, in this order" />)
    expect(screen.getByRole('table', { name: 'Expected, in this order' })).toBeTruthy()
    render(<SqlTable run={{ columns: [], rows: [], error: 'no such column: nme', truncated: false }} label="Your result" />)
    expect(screen.getByText('no such column: nme')).toBeTruthy()
  })
})

describe('Practice -> Labs', () => {
  it('lists the lab and its topics, and Start opens a lab session', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/practice/labs']}>
          <Routes>
            <Route path="/practice/labs" element={<LabsPage />} />
            <Route path="/session/:id" element={<p>Session page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'SQL lab' })).toBeTruthy()
    expect(screen.getByText('L2 of L3')).toBeTruthy()
    expect(screen.getByText(/4 questions written so far/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Start/ }))
    await waitFor(() => expect(screen.getByText('Session page')).toBeTruthy())
    expect(calls.find((c) => c.url.endsWith('/sessions/lab'))!.body).toEqual({ lab: 'sql' })
  })
})
