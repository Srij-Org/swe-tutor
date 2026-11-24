// The pace forecast in words, and the daily calendar reminder in Settings.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { horizon } from './Progress'
import { ReminderCard } from './Settings'

describe('the forecast in words', () => {
  it('says weeks while it is near and months beyond that', () => {
    expect(horizon(null)).toBe('not yet known')
    expect(horizon(0)).toBe('reached')
    expect(horizon(0.4)).toBe('about 1 week')
    expect(horizon(6)).toBe('about 6 weeks')
    expect(horizon(52)).toBe('about 12 months')
  })
})

describe('the daily reminder', () => {
  let puts: unknown[]
  beforeEach(() => {
    puts = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') puts.push(JSON.parse(String(init.body)))
      return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
    }))
  })

  it('saves the time and offers the calendar file', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ReminderCard time="19:00" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByRole('link', { name: 'Add to Calendar' }).getAttribute('href')).toBe('/api/reminder.ics')
    expect((screen.getByRole('button', { name: 'Save time' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Remind me at'), { target: { value: '07:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save time' }))
    await waitFor(() => expect(puts).toEqual([{ settings: { reminder_time: '07:30' } }]))
  })
})
