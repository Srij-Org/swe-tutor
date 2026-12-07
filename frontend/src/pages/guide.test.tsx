// The guide (/guide): every part says how and why, question steps link to parts that exist, and the
// page shows only what your subjects have. tests/test_guide.py checks the "Why?" links and docs/GUIDE.md.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { WhyLink, whyFor } from '../components/WhyLink'
import { GUIDE_SEEN_KEY, SECTION_IDS, SECTIONS } from '../guide/sections'
import { expectAccessible } from '../test/axe'
import { GuidePage } from './Guide'

describe('the guide content', () => {
  it('gives every part a title, how to use it and why it works, under its own id', () => {
    expect(SECTION_IDS.size).toBe(SECTIONS.length)
    for (const s of SECTIONS) {
      expect(s.id).toMatch(/^[a-z][a-z-]*$/)
      expect(s.how.length, s.id).toBeGreaterThan(40)
      expect(s.why.length, s.id).toBeGreaterThan(40)
    }
  })

  it('maps question steps to parts that exist', () => {
    const ids = [whyFor('contrast', 'practice'), whyFor('critique', 'practice'), ...['pretest', 'retest', 'retry', 'review', 'try_first'].map((c) => whyFor('mcq', c))]
    for (const id of ids) expect(SECTION_IDS.has(id!), id).toBe(true)
    expect(whyFor('mcq', 'diagnostic')).toBeUndefined()
  })
})

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
let features: string[]
let style: string

beforeEach(() => {
  localStorage.clear()
  features = []
  style = 'theory'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/status')) return json({ api_key: true, features })
      if (url.endsWith('/subjects')) return json({ subjects: [{ id: 'psychology', name: 'Psychology', style, active: true }], drafts: [] })
      return json({})
    }),
  )
})

function show(at = '/guide') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <GuidePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the guide page', () => {
  it('starts with the essentials, each why folded away', async () => {
    show()
    expect(await screen.findByRole('heading', { name: 'Say how sure you are' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Telling look-alikes apart' })).toBeNull() // not an essential
    const part = screen.getByRole('region', { name: 'Say how sure you are' })
    expect(part.querySelector('details')!.open).toBe(false)
    expect(localStorage.getItem(GUIDE_SEEN_KEY)).toBe('1') // the end of a session stops offering it
    await expectAccessible()
  })

  it('opens the part a "Why?" link points to, with its why unfolded', async () => {
    show('/guide#lookalikes')
    const part = await screen.findByRole('region', { name: 'Telling look-alikes apart' })
    expect(part.querySelector('details')!.open).toBe(true)
    expect(within(part).getByText(/Brunmair & Richter/)).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Every feature' }).getAttribute('aria-checked')).toBe('true')
  })

  it("shows only what your subjects have", async () => {
    show('/guide#evidence')
    expect(await screen.findByRole('heading', { name: 'How strong the evidence is' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Interview practice' })).toBeNull()) // no subject with interviews

    features = ['interviews']
    style = 'hands-on'
    cleanup()
    show('/guide#interviews')
    expect(await screen.findByRole('heading', { name: 'Interview practice' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'How strong the evidence is' })).toBeNull()) // no theory subject
  })
})

describe('Why? beside a feature', () => {
  it('links to its part of the guide in a new tab, so a session is not left', () => {
    render(<WhyLink id="confidence" />)
    const link = screen.getByRole('link', { name: /^Why\? Say how sure you are/ })
    expect(link.getAttribute('href')).toBe('/guide#confidence')
    expect(link.getAttribute('target')).toBe('_blank')
  })
})
