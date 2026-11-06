// "About you" in Settings: your background in your own words, and the tracks you know well, saved
// for every prompt the tutor sends.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AboutYouCard } from './Settings'

let puts: unknown[]
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  puts = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') puts.push(JSON.parse(String(init.body)))
    if (url.endsWith('/graph')) return json({ tracks: [{ id: 'maths', name: 'Maths for ML' }, { id: 'python', name: 'Python' }], topics: [], edges: [] })
    return json({})
  }))
})

describe('About you', () => {
  it('saves what you wrote and the tracks you know well', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AboutYouCard profile="" strong={[]} />
      </QueryClientProvider>,
    )
    const save = screen.getByText('Save about you').closest('button')!
    expect(save.disabled).toBe(true) // nothing changed yet
    fireEvent.change(screen.getByLabelText('About you'), { target: { value: '  Strong maths, new to code.  ' } })
    fireEvent.click(await screen.findByText('Maths for ML'))
    fireEvent.click(save)
    await waitFor(() => expect(puts).toEqual([{ settings: { learner_profile: 'Strong maths, new to code.', strong_tracks: ['maths'] } }]))
  })
})
