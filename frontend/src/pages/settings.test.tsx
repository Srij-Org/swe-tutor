// Settings: how the app runs, a section at a time beside a menu of them, each with its own address. What needs you is
// marked in the menu, each thing you change saves itself (settings.test.tsx), and Quit takes two presses. (What you're
// learning toward: plan.test.)
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router'
import { SETTINGS_SECTIONS } from '../components/nav'
import { setCurrentSubject } from '../subjectStore'
import { expectAccessible } from '../test/axe'
import { SettingsPage } from './Settings'

let puts: Record<string, unknown>[]
let posts: string[]
let asked: string[]

const SETTINGS = {
  models: { grade: 'claude-sonnet-5-5', lesson: 'claude-opus-5-5' }, monthly_budget_usd: 20, subject_budget_usd: null as number | null,
  server_side_fallbacks: true, claude_backend: 'api', subscription_fallback: true, vault_git_autocommit: false, auto_find_resources: true,
  generation_concurrency: 3, overnight_batches: true, onboarded: true, accent: null,
}
let kept: typeof SETTINGS

function show(section = 'claude') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/settings/${section}`]}>
        <Routes>
          <Route path="/settings/:section" element={<SettingsPage />} />
          <Route path="*" element={<p>elsewhere</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const menu = () => within(screen.getByRole('navigation', { name: 'Settings sections' }))

let status: Record<string, unknown>
let claudeCode: Record<string, unknown>

beforeEach(() => {
  setCurrentSubject('psychology')
  status = {
    api_key: true, claude_ready: true, vault_dir: '/notes', vault_name: 'notes', vault_exists: true, vault_error: null, onboarded: true,
    budget: { spent: 3, budget: 20, warn: false, exceeded: false, subject: { id: 'psychology', spent: 1.25, budget: null, warn: false, exceeded: false } },
  }
  claudeCode = { installed: true, signed_in: false, method: null, limited_minutes: 0 }
  puts = []
  posts = []
  asked = []
  kept = SETTINGS
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const { settings } = JSON.parse(String(init.body))
      puts.push(settings)
      kept = { ...kept, ...settings }
      return json({ settings: kept })
    }
    if (init?.method === 'POST') posts.push(url)
    else asked.push(url)
    if (url.endsWith('/settings/claude-code')) return json(claudeCode)
    if (url.endsWith('/settings')) return json({ settings: kept, models_available: ['claude-sonnet-5-5', 'claude-opus-5-5'] })
    if (url.endsWith('/status')) return json(status)
    if (url.endsWith('/stats')) return json({ spend: { by_day: [{ day: '2026-11-20', usd: 0.42 }], by_purpose: { grade: 0.3 }, month_total: 0.42 } })
    if (url.endsWith('/subjects'))
      return json({
        subjects: [{ id: 'psychology', name: 'Psychology', description: '', style: 'theory', builtin: true, active: true, topics: 73, due: 0, accent: 'violet', onboarded: true, features: [], starts: [] }],
        drafts: [],
      })
    return json({})
  }))
})

describe('the sections', () => {
  it('opens the one in the address, and the menu goes to another without leaving the page', async () => {
    show('spending')
    const title = screen.getByRole('heading', { name: 'Settings', level: 1 })
    expect(await screen.findByLabelText('Monthly budget (USD)')).toBeTruthy()
    expect(menu().getAllByRole('link').map((l) => l.textContent)).toEqual(SETTINGS_SECTIONS.map((s) => s.label))
    expect(menu().getByRole('link', { current: 'page' }).textContent).toBe('Spending')
    fireEvent.click(menu().getByRole('link', { name: 'Appearance' }))
    expect(await screen.findByRole('heading', { name: 'Appearance' })).toBeTruthy()
    expect(screen.queryByLabelText('Monthly budget (USD)')).toBeNull()
    expect(menu().getByRole('link', { current: 'page' }).textContent).toBe('Appearance')
    expect(screen.getByRole('heading', { name: 'Settings', level: 1 })).toBe(title) // the same page
  })

  it("opens the first for an address that isn't one of them", async () => {
    show('notifications')
    expect(await screen.findByRole('heading', { name: 'Claude API' })).toBeTruthy()
    expect(menu().getByRole('link', { current: 'page' }).textContent).toBe('Claude')
  })

  it('marks the ones that need you', async () => {
    status = { ...status, claude_ready: false, api_key: false, budget: { spent: 21, budget: 20, warn: true, exceeded: true } }
    show('about')
    expect((await menu().findByRole('link', { name: /^Claude\W+needs you$/ })).querySelector('.bg-warn')).toBeTruthy()
    expect(menu().getByRole('link', { name: /^Spending\W+needs you$/ }).querySelector('.bg-bad')).toBeTruthy() // the worst
    expect(menu().getByRole('link', { name: 'Obsidian' })).toBeTruthy()
  })

  it.each(SETTINGS_SECTIONS.map((s) => s.label))('%s passes axe', async (label) => {
    show(SETTINGS_SECTIONS.find((s) => s.label === label)!.to.split('/').at(-1))
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(0))
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
    await expectAccessible()
  })

  it("only asks for what it cost where it's shown", async () => {
    show('tutor')
    await screen.findByText('Refusal fallbacks')
    expect(asked.some((u) => u.endsWith('/stats'))).toBe(false)
  })
})

describe('Obsidian', () => {
  it("says when Obsidian hasn't opened the vault, and Open in Obsidian shows why beside the button", async () => {
    const why = "Obsidian hasn't opened this folder as a vault yet. Choose Open folder as vault."
    status = { ...status, vault_obsidian: why }
    const real = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith('/vault/open') ? json({ detail: why, code: 'bad_request' }, 400) : real(url, init)))
    show('obsidian')
    expect(await screen.findByText(why)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open in Obsidian' }))
    await waitFor(() => expect(screen.getAllByText(why)).toHaveLength(2))
  })
})

describe('Spending', () => {
  const type = (el: HTMLElement, value: string) => {
    fireEvent.change(el, { target: { value } })
    fireEvent.blur(el)
  }

  it('keeps the budget, and what it went on, together', async () => {
    show('spending')
    expect(await screen.findByRole('img', { name: /API spend per day over the last 30 days: \$0\.42 in all/ })).toBeTruthy()
    expect(await screen.findByText('Spent $3.00 this month.')).toBeTruthy()
    type(screen.getByLabelText('Monthly budget (USD)'), '35.5')
    await waitFor(() => expect(puts).toEqual([{ monthly_budget_usd: 35.5 }]))
    expect(await screen.findByText('Saved')).toBeTruthy()
    type(screen.getByLabelText('Monthly budget (USD)'), '0')
    expect(screen.getByText(/At \$0 the budget is already reached/)).toBeTruthy()
  })

  it("holds this subject's own limit beside it: none until you set one, and none again once you clear it", async () => {
    show('spending')
    const own = (await screen.findByLabelText("Psychology's own limit (USD)")) as HTMLInputElement
    expect(await screen.findByText('Spent $1.25 on Psychology this month.')).toBeTruthy()
    expect([own.value, own.placeholder]).toEqual(['', 'No limit'])
    type(own, '5')
    await waitFor(() => expect(puts).toEqual([{ subject_budget_usd: 5 }]))
    type(own, '')
    await waitFor(() => expect(puts[1]).toEqual({ subject_budget_usd: null }))
    expect(own.value).toBe('')
  })
})

describe('How the tutor works', () => {
  it("names each task's model menu, and saves the one you pick", async () => {
    show('tutor')
    ;(await screen.findByText(/Model per task/)).closest('details')!.open = true
    const lessons = screen.getByRole('combobox', { name: 'Lessons' }) as HTMLSelectElement
    expect(lessons.options).toHaveLength(2)
    fireEvent.change(lessons, { target: { value: 'claude-sonnet-5-5' } })
    await waitFor(() => expect(puts).toEqual([{ models: { grade: 'claude-sonnet-5-5', lesson: 'claude-sonnet-5-5' } }]))
    expect(within(lessons.parentElement!).getByRole('status').textContent).toBe('Saved') // on its own line
    expect(screen.getAllByText('Saved')).toHaveLength(1)
  })

  it('says why shell questions are off when there is no bash', async () => {
    status = { ...status, shell: false, features: ['labs'] }
    show('tutor')
    expect(await screen.findByText(/Shell questions are off/)).toBeTruthy()
    expect(screen.getByText(/Git for Windows/)).toBeTruthy()
  })

  it('says nothing about the shell when it works', async () => {
    status = { ...status, shell: true }
    show('tutor')
    await screen.findByText('Refusal fallbacks')
    await act(async () => {})
    expect(screen.queryByText(/Shell questions are off/)).toBeNull()
  })
})

describe('Your Claude subscription', () => {
  it('says how to sign in, and switches answers to the subscription', async () => {
    show()
    expect(await screen.findByText(/claude auth login/)).toBeTruthy()
    expect(screen.getByText('signed out')).toBeTruthy()
    fireEvent.click(screen.getByText('Use my Claude subscription'))
    await waitFor(() => expect(puts).toEqual([{ claude_backend: 'subscription' }]))
    fireEvent.click(screen.getByText("Use API credits when it can't answer"))
    await waitFor(() => expect(puts[1]).toEqual({ subscription_fallback: false }))
  })

  it('shows when it is signed in', async () => {
    claudeCode = { installed: true, signed_in: true, method: null, limited_minutes: 0 }
    show()
    expect(await screen.findByText('signed in')).toBeTruthy()
    expect(screen.queryByText(/claude auth login/)).toBeNull()
  })
})

describe('About', () => {
  const onPlatform = (platform: string) => vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform)

  it('quits on the second press', async () => {
    show('about')
    fireEvent.click(await screen.findByRole('button', { name: /Quit the tutor/ }))
    expect(posts.some((u) => u.endsWith('/shutdown'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /Click again to quit/ }))
    await waitFor(() => expect(posts.some((u) => u.endsWith('/shutdown'))).toBe(true))
  })

  it('tells a Windows user to start it again from the Start menu', async () => {
    onPlatform('Win32')
    show('about')
    expect(await screen.findByText(/Stops the tutor running on this computer/)).toBeTruthy()
    expect(screen.getByText(/Start menu/)).toBeTruthy()
    expect(screen.queryByText(/Dock/)).toBeNull()
  })

  it('tells a Mac user to start it again from the Dock', async () => {
    onPlatform('MacIntel')
    show('about')
    expect(await screen.findByText(/Dock or Applications/)).toBeTruthy()
  })
})
