// "Your goals" in Settings: your goals with how far each is and a Remove button, the ones a
// codebase or interview adds, and a way in when there are none, against a faked server.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { Goals } from '../api'
import { expectAccessible } from '../test/axe'
import { fakeServer } from '../test/fakeServer'
import { GoalsCard } from './GoalsCard'

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <GoalsCard />
      </MemoryRouter>
    </QueryClientProvider>,
  )

const topic = (id: string, name: string, edge = 0, to_go = 0) => ({ id, name, track: 'Python', edge, target: 3, to_go })

describe('your goals in Settings', () => {
  it('lists yours with how far each is, and Remove stops working toward one', async () => {
    let goals: Goals = {
      own: [topic('py-functions', 'Functions', 0, 3), topic('py-loops', 'Loops', 3)],
      automatic: [{ kind: 'codebase', name: 'Tinyshop', link: '/codebases/tinyshop', topics: [topic('db-indexes', 'Indexes')] }],
    }
    const server = fakeServer([
      [/\/api\/goals$/, () => goals],
      [/\/topics\/py-functions\/goal/, () => ((goals = { ...goals, own: goals.own.slice(1) }), { goals: ['py-loops'] })],
    ])
    show()
    expect(await screen.findByText('Functions')).toBeTruthy()
    expect(screen.getByText('3 topics to go')).toBeTruthy()
    expect(screen.getByText('reached')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Tinyshop' }).getAttribute('href')).toBe('/codebases/tinyshop')
    expect(screen.getByRole('link', { name: 'Indexes' })).toBeTruthy()
    await expectAccessible()
    fireEvent.click(screen.getByRole('button', { name: 'Stop working toward Functions' }))
    await waitFor(() => expect(screen.queryByText('Functions')).toBeNull())
    expect(server.sent(/\/topics\/py-functions\/goal/)).toEqual([{ on: false }])
  })

  it('says how to add one when there are none', async () => {
    fakeServer([[/\/api\/goals$/, () => ({ own: [], automatic: [] })]])
    show()
    expect(await screen.findByText(/None yet/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Map' }).getAttribute('href')).toBe('/map')
  })
})
