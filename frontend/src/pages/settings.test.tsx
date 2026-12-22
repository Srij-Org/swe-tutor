// Settings: how the app runs. The bar that says what isn't saved yet, spending beside the budget,
// the Claude subscription, and Quit taking two presses. (About you and the rest of your plan: plan.test.)
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { IslandHost } from '../components/Island'
import { readDraft } from '../drafts'
import { expectAccessible } from '../test/axe'
import { SettingsPage } from './Settings'

let puts: unknown[]
let posts: string[]

const SETTINGS = {
  settings: {
    models: { grade: 'claude-sonnet-5-5' }, monthly_budget_usd: 20, weekly_target_minutes: 300, server_side_fallbacks: true,
    claude_backend: 'api', subscription_fallback: true,
    vault_git_autocommit: false, auto_find_resources: true, generation_concurrency: 3, overnight_batches: true, onboarded: true,
    learner_profile: '', strong_tracks: [],
  },
  models_available: ['claude-sonnet-5-5', 'claude-opus-5-5'],
}

let stored = SETTINGS

function showPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
      <IslandHost />
    </QueryClientProvider>,
  )
}
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

let statusExtra: Record<string, unknown> = {}
let claudeCode = { installed: true, signed_in: false, method: null, limited_minutes: 0 }

beforeEach(() => {
  statusExtra = {}
  claudeCode = { installed: true, signed_in: false, method: null, limited_minutes: 0 }
  vi.restoreAllMocks()
  puts = []
  posts = []
  stored = SETTINGS
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      puts.push(body)
      if (url.endsWith('/settings')) stored = { ...stored, settings: { ...stored.settings, ...body.settings } } // as the server keeps it
    }
    if (init?.method === 'POST') posts.push(url)
    if (url.endsWith('/graph')) return json({ tracks: [{ id: 'maths', name: 'Maths for ML' }, { id: 'python', name: 'Python' }], topics: [], edges: [] })
    if (url.endsWith('/settings/claude-code')) return json(claudeCode)
    if (url.endsWith('/settings')) return json(stored)
    if (url.endsWith('/status')) return json({ api_key: true, vault_dir: '', vault_name: '', vault_exists: true, vault_error: null, onboarded: true, budget: { spent: 3, budget: 20, warn: false, exceeded: false }, ...statusExtra })
    if (url.endsWith('/stats')) return json({ spend: { by_day: [{ day: '2026-11-20', usd: 0.42 }], by_purpose: { grade: 0.3 }, month_total: 0.42 } })
    return json({})
  }))
})

describe('unsaved settings', () => {
  it('shows a bar only once something differs, keeps the edit if you leave, and saves it', async () => {
    showPage()
    const budget = (await screen.findByLabelText(/Monthly budget/)) as HTMLInputElement
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
    fireEvent.change(budget, { target: { value: '35' } })
    const bar = screen.getByRole('region', { name: 'Unsaved changes' })
    expect(bar.textContent).toContain('1 setting')
    expect(readDraft('settings')).toEqual({ monthly_budget_usd: 35 }) // here if you come back later
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect((puts[0] as { settings: { monthly_budget_usd: number } }).settings.monthly_budget_usd).toBe(35)
    expect(await screen.findByText('Settings saved')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull())
    expect(readDraft('settings')).toBeUndefined()
  })

  it('Discard puts back what was saved', async () => {
    showPage()
    const budget = (await screen.findByLabelText(/Monthly budget/)) as HTMLInputElement
    fireEvent.change(budget, { target: { value: '35' } })
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(budget.value).toBe('20')
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
    expect(puts).toHaveLength(0)
  })
})

describe('Obsidian vault', () => {
  it("says when Obsidian hasn't opened the vault, and Open in Obsidian shows why beside the button", async () => {
    const why = "Obsidian hasn't opened this folder as a vault yet. Choose Open folder as vault."
    statusExtra = { vault_obsidian: why }
    const real = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith('/vault/open')
        ? new Response(JSON.stringify({ detail: why, code: 'bad_request' }), { status: 400, headers: { 'Content-Type': 'application/json' } })
        : real(url, init)))
    showPage()
    expect(await screen.findByText(why)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open in Obsidian' }))
    await waitFor(() => expect(screen.getAllByText(why)).toHaveLength(2))
  })
})

describe('Spending', () => {
  it('shows what Claude cost beside the budget, and nothing about your plan', async () => {
    showPage()
    expect(await screen.findByRole('img', { name: /API spend per day over the last 30 days: \$0\.42 in all/ })).toBeTruthy()
    expect(screen.getByLabelText(/Monthly budget/)).toBeTruthy()
    expect(screen.queryByLabelText(/Weekly study target/)).toBeNull()
    expect(screen.queryByLabelText('About you')).toBeNull()
    expect(screen.getByRole('link', { name: 'Plan' }).getAttribute('href')).toBe('/plan')
  })
})

describe('How the tutor works', () => {
  it("names each task's model menu, and lets you clear a number to type a new one", async () => {
    showPage()
    ;(await screen.findByText(/Model per task/)).closest('details')!.open = true
    expect((screen.getByRole('combobox', { name: 'Lessons' }) as HTMLSelectElement).options).toHaveLength(2)
    const parallel = screen.getByRole('spinbutton', { name: 'Questions written in parallel' }) as HTMLInputElement
    fireEvent.change(parallel, { target: { value: '' } })
    expect(parallel.value).toBe('')
    fireEvent.change(parallel, { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect((puts[0] as typeof SETTINGS).settings.generation_concurrency).toBe(5)
    await expectAccessible()
  })
})

describe('Your Claude subscription', () => {
  it('says how to sign in, and Save switches answers to the subscription', async () => {
    showPage()
    expect(await screen.findByText(/claude auth login/)).toBeTruthy()
    expect(screen.getByText('signed out')).toBeTruthy()
    fireEvent.click(screen.getByText('Use my Claude subscription'))
    fireEvent.click(screen.getByText("Use API credits when it can't answer"))
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect(puts[0]).toMatchObject({ settings: { claude_backend: 'subscription', subscription_fallback: false } })
  })

  it('shows when it is signed in', async () => {
    claudeCode = { installed: true, signed_in: true, method: null, limited_minutes: 0 }
    showPage()
    expect(await screen.findByText('signed in')).toBeTruthy()
    expect(screen.queryByText(/claude auth login/)).toBeNull()
  })

  it('is not offered on the phone', async () => {
    statusExtra = { mode: 'cloud' }
    showPage()
    await screen.findByLabelText(/Monthly budget/)
    expect(screen.queryByText('Your Claude subscription')).toBeNull()
  })
})

describe('Quit', () => {
  it('takes two presses', async () => {
    showPage()
    fireEvent.click(await screen.findByRole('button', { name: /Quit the tutor/ }))
    expect(posts.some((u) => u.endsWith('/shutdown'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /Click again to quit/ }))
    await waitFor(() => expect(posts.some((u) => u.endsWith('/shutdown'))).toBe(true))
  })
})

describe('This computer', () => {
  const onPlatform = (platform: string) => vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)

  it('tells a Windows user to start it again from the Start menu', async () => {
    onPlatform('Win32')
    showPage()
    expect(await screen.findByText(/Stops the tutor running on this computer/)).toBeTruthy()
    expect(screen.getByText(/Start menu/)).toBeTruthy()
    expect(screen.queryByText(/Dock/)).toBeNull()
  })

  it('tells a Mac user to start it again from the Dock', async () => {
    onPlatform('MacIntel')
    showPage()
    expect(await screen.findByText(/Dock or Applications/)).toBeTruthy()
  })

  it('says why shell questions are off when there is no bash', async () => {
    statusExtra = { shell: false, features: ['labs'] }
    showPage()
    expect(await screen.findByText(/Shell questions are off/)).toBeTruthy()
    expect(screen.getByText(/Git for Windows/)).toBeTruthy()
  })

  it('says nothing about the shell when it works', async () => {
    statusExtra = { shell: true }
    showPage()
    await screen.findByText(/Stops the tutor running/)
    expect(screen.queryByText(/Shell questions are off/)).toBeNull()
  })
})
