// The Welcome page, for someone setting up for the first time: paste the API key (no hidden file to
// edit), choose what to learn, say who you are, choose where to start, then Start learning, which
// stays off until Claude is connected. Each subject is its own space: a later one, opened for the
// first time, has a short welcome of its own.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SubjectKeeper } from '../subject'
import { currentSubject, setCurrentSubject } from '../subjectStore'
import { expectAccessible } from '../test/axe'
import { WelcomePage } from './Welcome'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let hasKey: boolean
let posts: { url: string; body: unknown }[]
let puts: { url: string; body: unknown }[]
let active: string[]
let welcomed: string[]
let settingsFail: boolean
let kept: Record<string, unknown>
let subjectSaves: Promise<void> // held to see what the page shows meanwhile

const subject = (id: string, name: string, starts: { id: string; name: string; opens_after?: string[] }[]) => ({
  id, name, description: `All about ${name.toLowerCase()}.`, style: 'theory', builtin: true, active: active.includes(id),
  topics: 40, due: 0, accent: id === 'swe' ? 'orange' : 'violet', onboarded: welcomed.includes(id),
  features: id === 'swe' ? ['projects'] : [], starts: starts.map((t) => ({ ...t, description: '' })),
})

beforeEach(() => {
  hasKey = false
  posts = []
  puts = []
  active = []
  welcomed = []
  settingsFail = false
  kept = { learner_profile: '', strong_tracks: [], weekly_target_minutes: 420 }
  subjectSaves = Promise.resolve()
  setCurrentSubject(null)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        puts.push({ url, body })
        const id = url.split('/').pop()!
        if (url.endsWith('/settings')) {
          if (settingsFail) return json({ detail: 'The database is busy.' }, 500)
          kept = { ...kept, ...body.settings }
          return json({ settings: kept })
        }
        if (url.includes('/subjects/')) {
          await subjectSaves
          active = body.active ? [...active, id] : active.filter((a) => a !== id)
        }
        return json({})
      }
      if (url.endsWith('/subjects'))
        return json({
          subjects: [
            subject('swe', 'Software engineering', [{ id: 'maths', name: 'Maths for ML' }, { id: 'python', name: 'Python' }]),
            subject('psychology', 'Psychology', [{ id: 'psy-methods', name: 'Research methods', opens_after: [] }, { id: 'psy-social', name: 'Social psychology', opens_after: ['Psychology as a science'] }]),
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
      if (url.endsWith('/settings')) return json({ settings: kept, models_available: [], defaults: {} })
      if (url.endsWith('/graph')) return json({ tracks: [{ id: 'python', name: 'Python' }], topics: [], edges: [] })
      return json({})
    }),
  )
})

function show() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SubjectKeeper />
        <WelcomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Choose a subject on the page. */
async function choose(name: string) {
  const card = (await screen.findByText(name)).closest('button')!
  await waitFor(() => expect(card.disabled).toBe(false))
  fireEvent.click(card)
  await waitFor(() => expect(screen.getByText(name).closest('button')!.getAttribute('aria-pressed')).toBe('true'))
}

describe('Welcome', () => {
  it('starts with nothing chosen, and asks nothing about a subject until one is', async () => {
    show()
    await screen.findByText('Psychology')
    const cards = [...screen.getByRole('group', { name: 'Subjects to learn' }).querySelectorAll('button')]
    expect(cards.map((c) => [c.querySelector('strong')!.textContent, c.getAttribute('aria-pressed')])).toEqual([
      ['Psychology', 'false'],
      ['Software engineering', 'false'],
    ])
    for (const gone of ['Start learning', 'Maths for ML', 'Python']) expect(screen.queryByText(gone)).toBeNull()
    expect(screen.queryByLabelText('About you')).toBeNull()
    expect(currentSubject()).toBeNull()
    await expectAccessible()
  })

  it('begins in the first subject you choose, not the first in the list, and lets you change your mind', async () => {
    show()
    await choose('Psychology')
    expect(await screen.findByText('Research methods')).toBeTruthy()
    await choose('Software engineering')
    expect(currentSubject()).toBe('psychology')
    expect(screen.queryByText('Maths for ML')).toBeNull()
    fireEvent.click(screen.getByText('Psychology').closest('button')!)
    await waitFor(() => expect(currentSubject()).toBe('swe'))
    expect(await screen.findByText('Maths for ML')).toBeTruthy()
  })

  it('connects Claude from a pasted key, then lets you begin', async () => {
    show()
    await choose('Software engineering')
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

  it('lets you choose subjects, then offers where to start in the one you begin with', async () => {
    show()
    await choose('Software engineering')
    const psych = screen.getByText('Psychology').closest('button')!
    expect(psych.getAttribute('aria-pressed')).toBe('false')
    expect(screen.getByText('Something else').closest('a')!.getAttribute('href')).toBe('/subjects/new?next=/welcome')
    expect(screen.queryByText('Research methods')).toBeNull()

    fireEvent.click(psych)
    await waitFor(() => expect(puts.at(-1)).toEqual({ url: '/api/subjects/psychology', body: { active: true } }))
    expect(await screen.findByText('4. Where to start in Software engineering')).toBeTruthy()
    // Psychology welcomes you itself, the first time you switch to it.
    expect(screen.queryByText('Research methods')).toBeNull()
    // Maths keeps its own advice.
    expect(screen.getByRole('radiogroup', { name: 'How to start Maths for ML' }).querySelector('[aria-checked="true"]')!.textContent).toBe('Take diagnostic')

    fireEvent.click(screen.getByRole('radio', { name: '4h' }))
    await waitFor(() => expect(puts.at(-1)).toEqual({ url: '/api/settings', body: { settings: { weekly_target_minutes: 240 } } }))
    await expectAccessible()
  })

  it('says what opens a starting track that is locked at first', async () => {
    show()
    await choose('Psychology')
    expect(await screen.findByText("Opens once you've learned Psychology as a science: sessions teach that first.")).toBeTruthy()
    expect(screen.getAllByText(/^Opens once/)).toHaveLength(1) // Research methods is open from the start
  })

  it('asks about you before you start', async () => {
    show()
    await choose('Software engineering')
    expect(await screen.findByText('3. About you')).toBeTruthy()
    expect(screen.getByLabelText('About you')).toBeTruthy()
    expect(screen.queryByText(/Your strength/)).toBeNull() // no one learner's background in the page
  })

  it('saves what you wrote about yourself when you start, before anything is written for you', async () => {
    hasKey = true
    show()
    await choose('Software engineering')
    fireEvent.change(await screen.findByLabelText('About you'), { target: { value: 'New to all of this.\n' } })
    settingsFail = true
    fireEvent.click(screen.getByText('Start learning'))
    expect(await screen.findByText('The database is busy.')).toBeTruthy()
    expect(posts).toEqual([]) // nothing started without it
    expect((screen.getByLabelText('About you') as HTMLTextAreaElement).value).toBe('New to all of this.\n')
    settingsFail = false
    fireEvent.click(screen.getByText('Start learning'))
    await waitFor(() => expect(posts.map((p) => p.body)).toContainEqual({ track_id: 'maths', from_scratch: false }))
    expect(puts.at(-1)).toEqual({ url: '/api/settings', body: { settings: { learner_profile: 'New to all of this.' } } })
  })

  it('saves a track you ticked just before you started', async () => {
    hasKey = true
    show()
    await choose('Software engineering')
    fireEvent.click(await screen.findByRole('button', { name: 'Python' }))
    fireEvent.click(screen.getByText('Start learning'))
    await waitFor(() => expect(kept.strong_tracks).toEqual(['python']))
    expect(posts.map((p) => p.body)).toContainEqual({ track_id: 'maths', from_scratch: false })
  })

  it('shows what you choose at once, while the server catches up', async () => {
    let done = () => {}
    subjectSaves = new Promise((resolve) => (done = resolve))
    show()
    const [psychology, swe] = [(await screen.findByText('Psychology')).closest('button')!, screen.getByText('Software engineering').closest('button')!]
    fireEvent.click(psychology)
    await waitFor(() => expect(psychology.getAttribute('aria-pressed')).toBe('true'))
    fireEvent.click(swe) // no waiting for the first
    await waitFor(() => expect(swe.getAttribute('aria-pressed')).toBe('true'))
    expect(puts.map((p) => p.url)).toEqual(['/api/subjects/psychology']) // one at a time: each builds on the last
    done()
    await waitFor(() => expect(active).toEqual(['psychology', 'swe']))
    expect(await screen.findByText('Research methods')).toBeTruthy()
    for (const card of [psychology, swe]) expect(card.getAttribute('aria-pressed')).toBe('true')
  })

  it('welcomes you to a later subject with only what is its own', async () => {
    hasKey = true
    active = ['swe', 'psychology']
    welcomed = ['swe']
    setCurrentSubject('psychology')
    show()
    expect(await screen.findByRole('heading', { name: 'Welcome to Psychology' })).toBeTruthy()
    expect(await screen.findByText('1. About you for Psychology')).toBeTruthy()
    expect(screen.queryByText(/Connect Claude/)).toBeNull()
    expect(screen.queryByText(/What do you want to learn/)).toBeNull()
    // A general note for a start with no advice of its own.
    expect(screen.getByRole('radiogroup', { name: 'How to start Research methods' }).querySelector('[aria-checked="true"]')!.textContent).toBe('Start from scratch')
    expect(screen.queryByText('Maths for ML')).toBeNull()
    fireEvent.click(screen.getByText('Start learning'))
    await waitFor(() => expect(posts.map((p) => p.body)).toEqual([
      { track_id: 'psy-methods', from_scratch: true }, { track_id: 'psy-social', from_scratch: true },
    ]))
    await expectAccessible()
  })
})
