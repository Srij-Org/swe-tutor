// The Welcome page, for someone setting up for the first time: paste the API key (no hidden file to
// edit), say who you are, then Start learning, which stays off until Claude is connected.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WelcomePage } from './Welcome'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let hasKey: boolean
let posts: { url: string; body: unknown }[]

beforeEach(() => {
  hasKey = false
  posts = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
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
      if (url.endsWith('/settings')) return json({ settings: { learner_profile: '', strong_tracks: [] }, models_available: [], defaults: {} })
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

  it('asks about you before you start', async () => {
    show()
    expect(await screen.findByText('2. About you')).toBeTruthy()
    expect(screen.getByLabelText('About you')).toBeTruthy()
    expect(screen.queryByText(/Your strength/)).toBeNull() // no one learner's background in the page
  })
})
