// Several subjects: the Map and Progress cut to one, and Settings → Your subjects switches them on and
// off and shares out your time.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphData, GraphTopic } from './api'
import { SubjectsCard } from './components/SubjectsCard'
import { filterGraph } from './subjectFilter'
import { expectAccessible } from './test/axe'

const topic = (id: string, track_id: string) => ({ id, name: id, track_id }) as GraphTopic

describe('filterGraph', () => {
  const g: GraphData = {
    tracks: [
      { id: 'python', name: 'Python', description: '', weight: 1, order: 0, subject_id: 'swe' },
      { id: 'psy-methods', name: 'Methods', description: '', weight: 1, order: 1, subject_id: 'psychology' },
    ],
    topics: [topic('py-a', 'python'), topic('py-b', 'python'), topic('psy-a', 'psy-methods')],
    edges: [
      { from: 'py-a', to: 'py-b', level: 1 },
      { from: 'py-a', to: 'psy-a', level: 1 },
    ],
  }

  it('keeps one subject: its tracks, topics and only the links inside it', () => {
    const swe = filterGraph(g, 'swe')
    expect(swe.tracks.map((t) => t.id)).toEqual(['python'])
    expect(swe.topics.map((t) => t.id)).toEqual(['py-a', 'py-b'])
    expect(swe.edges).toEqual([{ from: 'py-a', to: 'py-b', level: 1 }])
  })

  it('keeps everything for all', () => {
    expect(filterGraph(g, null)).toBe(g)
  })
})

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
let puts: { url: string; body: unknown }[]
let active: string[]

beforeEach(() => {
  puts = []
  active = ['swe', 'psychology']
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        puts.push({ url, body })
        if (url.includes('/subjects/')) active = body.active ? active : active.filter((a) => !url.endsWith(a))
        return json({})
      }
      const info = (id: string, name: string) => ({
        id, name, description: '', style: 'theory', builtin: true, active: active.includes(id), topics: 10, weight: 1, features: [], starts: [],
      })
      return json({ subjects: [info('swe', 'Software engineering'), info('psychology', 'Psychology')], drafts: [{ slug: 'astronomy', state: 'ready', what: 'Astronomy' }] })
    }),
  )
})

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SubjectsCard />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Your subjects', () => {
  it('shares out your time between subjects, and lists drafts waiting', async () => {
    show()
    const psych = await screen.findByRole('radiogroup', { name: 'How much time Psychology gets' })
    fireEvent.click(psych.querySelector('[role="radio"]:last-child')!) // Mostly
    await waitFor(() => expect(puts).toEqual([{ url: '/api/settings', body: { settings: { subject_weights: { swe: 1, psychology: 2 } } } }]))
    expect(screen.getByText('Astronomy').getAttribute('href')).toBe('/subjects/drafts/astronomy')
    expect(screen.getByText('Add a subject').closest('a')!.getAttribute('href')).toBe('/subjects/new')
    await expectAccessible()
  })

  it('switches a subject off, and with one left there is no time to share', async () => {
    show()
    fireEvent.click(await screen.findByRole('checkbox', { name: /^Psychology/ }))
    await waitFor(() => expect(puts).toEqual([{ url: '/api/subjects/psychology', body: { active: false } }]))
    await waitFor(() => expect(screen.queryByRole('radiogroup', { name: /How much time/ })).toBeNull())
  })
})
