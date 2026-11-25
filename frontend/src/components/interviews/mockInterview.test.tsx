// The Interviews page's timed mock: choose where the questions come from, the rounds and the length,
// then Start opens the mock's session.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApplicationSummary } from '../../api'
import { expectAccessible } from '../../test/axe'
import { MockInterview } from './MockInterview'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
let sent: Record<string, unknown> | undefined

beforeEach(() => {
  sent = undefined
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    sent = JSON.parse(String(init?.body))
    return json({ session_id: 31, steps: 4, dropped: [] })
  }))
})

const app = (id: number, company: string, extra: Partial<ApplicationSummary> = {}) =>
  ({ id, slug: company.toLowerCase(), company, role: 'Engineer', status: 'active', source: 'imported', reviewed: true,
     experience: false, rounds: [], focus_count: 0, created_at: null, archived_at: null, ...extra }) as ApplicationSummary

function show(applications: ApplicationSummary[]) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/interviews']}>
        <Routes>
          <Route path="/interviews" element={<MockInterview applications={applications} />} />
          <Route path="/session/:id" element={<p>Session page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('a timed mock interview', () => {
  it('starts with the questions, rounds and length you chose', async () => {
    show([app(1, 'Acme'), app(2, 'Unchecked', { reviewed: false }), app(3, 'Mine', { experience: true })])
    const from = screen.getByLabelText('Questions from') as HTMLSelectElement
    expect([...from.options].map((o) => o.textContent)).toEqual(['Acme, Engineer', 'The practice questions'])
    fireEvent.click(screen.getByRole('button', { name: 'System design' }))
    fireEvent.click(screen.getByRole('radio', { name: '90 min' }))
    await expectAccessible()
    fireEvent.click(screen.getByRole('button', { name: /Start mock/ }))
    await waitFor(() => expect(screen.getByText('Session page')).toBeTruthy())
    expect(sent).toEqual({ application_id: 1, minutes: 90, rounds: ['knowledge', 'coding', 'design'] })
  })

  it('can run on the practice questions alone, and needs a round', async () => {
    show([])
    fireEvent.click(screen.getByRole('button', { name: 'Role knowledge' }))
    fireEvent.click(screen.getByRole('button', { name: 'Coding' }))
    expect(screen.getByRole('button', { name: /Start mock/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Coding' }))
    fireEvent.click(screen.getByRole('button', { name: /Start mock/ }))
    await waitFor(() => expect(sent).toEqual({ application_id: null, minutes: 60, rounds: ['coding'] }))
  })
})
