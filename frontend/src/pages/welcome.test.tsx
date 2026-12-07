// The Welcome page, for someone setting up for the first time: paste the API key (no hidden file to
// edit), choose what to learn, say who you are, choose where to start, then Start learning, which
// stays off until Claude is connected.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { expectAccessible } from '../test/axe'
import { WelcomePage } from './Welcome'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let hasKey: boolean
let posts: { url: string; body: unknown }[]
let puts: { url: string; body: unknown }[]
let active: string[]

const subject = (id: string, name: string, starts: { id: string; name: string }[]) => ({
  id, name, description: `All about ${name.toLowerCase()}.`, style: 'theory', builtin: true, active: active.includes(id),
  topics: 40, weight: 1, features: id === 'swe' ? ['projects'] : [], starts: starts.map((t) => ({ ...t, description: '' })),
})

beforeEach(() => {
  hasKey = false
  posts = []
  puts = []
  active = ['swe']
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        puts.push({ url, body })
        const id = url.split('/').pop()!
        if (url.includes('/subjects/')) active = body.active ? [...active, id] : active.filter((a) => a !== id)
        return json({})
      }
      if (url.endsWith('/subjects'))
        return json({
          subjects: [
            subject('swe', 'Software engineering', [{ id: 'maths', name: 'Maths for ML' }, { id: 'python', name: 'Python' }]),
            subject('psychology', 'Psychology', [{ id: 'psy-methods', name: 'Research methods' }]),
          ],
          drafts: [],
        })
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        posts.push({ url, body })
        if (url.endsWith('/settings/api-key')) {
          if (body.key !== 'sk-ant-good') return json({ detail: "Anthropic didn't accept that key.", code: 'no_api_key' }, 400)
          hasKey = true
          return json({ api_key: true, checked: true })
        }
        return json({ session_id: 5, ended: false })
      }
      if (url.endsWith('/status')) return json({ api_key: hasKey, onboarded: false, budget: { spent: 0, budget: 100 } })
      if (url.endsWith('/settings')) return json({ settings: { learner_profile: '', strong_tracks: [], weekly_target_minutes: 420 }, models_available: [], defaults: {} })
      if (url.endsWith('/graph')) return json({ tracks: [{ id: 'python', name: 'Python' }], topics: [], edges: [] })
      return json({})
    }),
  )
})

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <WelcomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('Welcome', () => {
  it('connects Claude from a pasted key, then lets you begin', async () => {
    show()
    const begin = (await screen.findByText('Start learning')).closest('button')!
    expect(begin.disabled).toBe(true)
    expect(screen.getByText('Claude Console').getAttribute('href')).toBe('https://platform.claude.com/settings/keys')

    const field = screen.getByLabelText('Your API key')
    fireEvent.change(field, { target: { value: 'sk-ant-wrong' } })
    fireEvent.click(screen.getByText('Save key'))
    expect(await screen.findByText("Anthropic didn't accept that key.")).toBeTruthy()

    fireEvent.change(field, { target: { value: 'sk-ant-good' } })
    fireEvent.submit(field.closest('form')!)
    expect(await screen.findByText('API key found.')).toBeTruthy()
    expect(posts.filter((p) => p.url.endsWith('/settings/api-key')).map((p) => p.body)).toEqual([
      { key: 'sk-ant-wrong' },
      { key: 'sk-ant-good' },
    ])
    await waitFor(() => expect(begin.disabled).toBe(false))
  })

  it('lets you choose subjects, then offers where to start in each', async () => {
    show()
    const psych = (await screen.findByText('Psychology')).closest('button')!
    expect(psych.getAttribute('aria-pressed')).toBe('false')
    // Your only subject can't be switched off: there'd be nothing to learn.
    expect(screen.getByText('Software engineering').closest('button')!.disabled).toBe(true)
    expect(screen.getByText('Something else').closest('a')!.getAttribute('href')).toBe('/subjects/new?next=/welcome')
    expect(screen.queryByText('Research methods')).toBeNull()

    fireEvent.click(psych)
    expect(await screen.findByText('Research methods')).toBeTruthy()
    expect(puts).toEqual([{ url: '/api/subjects/psychology', body: { active: true } }])
    expect(screen.getByText('Maths for ML')).toBeTruthy()
    // Maths keeps its own advice; a new subject's start says the general thing.
    expect(screen.getByRole('radiogroup', { name: 'How to start Maths for ML' }).querySelector('[aria-checked="true"]')!.textContent).toBe('Take diagnostic')
    expect(screen.getByRole('radiogroup', { name: 'How to start Research methods' }).querySelector('[aria-checked="true"]')!.textContent).toBe('Start from scratch')

    fireEvent.click(screen.getByRole('radio', { name: '4h' }))
    await waitFor(() => expect(puts.at(-1)).toEqual({ url: '/api/settings', body: { settings: { weekly_target_minutes: 240 } } }))
    await expectAccessible()
  })

  it('asks about you before you start', async () => {
    show()
    expect(await screen.findByText('3. About you')).toBeTruthy()
    expect(screen.getByLabelText('About you')).toBeTruthy()
    expect(screen.queryByText(/Your strength/)).toBeNull() // no one learner's background in the page
  })
})
