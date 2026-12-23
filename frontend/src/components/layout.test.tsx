// The shell: the rail as the one list of pages (the number keys jump to them), pages that ask only for
// what they show, old addresses that still work, warnings raised once as island messages, and the
// brain moving only where it carries information.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Job, StatusData } from '../api'
import { liveHere } from '../brain/BrainStage'
import { PracticePage } from '../pages/Practice'
import { Moved } from './Moved'
import { ProgressHub } from '../pages/Progress'
import { IslandHost } from './Island'
import { Layout } from './Layout'
import { warnings } from './warnings'
import { expectAccessible } from '../test/axe'
import { fakeJobs } from '../test/fakeJobs'

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const STATUS: StatusData = {
  api_key: true,
  vault_dir: '',
  vault_name: '',
  vault_exists: true,
  vault_error: null,
  onboarded: true,
  budget: { spent: 0, budget: 20, warn: false, exceeded: false },
  features: ['interviews', 'codebases', 'projects', 'leetcode', 'labs'],
}
let status: StatusData
let urls: string[]
let subjects: { id: string; active: boolean }[] | null
let jobs: Job[]

beforeEach(() => {
  urls = []
  subjects = null
  jobs = []
  status = STATUS
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url)
    if (url.endsWith('/status')) return json(status)
    if (url.endsWith('/pulse')) return json({ streak: 1, minutes_today: 0, minutes_this_week: 0, weekly_target_minutes: 840, onboarded: true, open_session: null, frontier: [], ready: 0 })
    if (url.endsWith('/graph')) return json({ tracks: [], topics: [], edges: [] })
    if (url.endsWith('/subjects') && subjects) return json({ subjects, drafts: [] })
    if (url.endsWith('/jobs')) return json(jobs)
    return json({})
  }))
})

function Where() {
  const { pathname, search } = useLocation()
  return <p data-testid="where">{pathname + search}</p>
}

function show(at: string, Shell = Layout, Host = IslandHost) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<p>Today page</p>} />
            <Route path="/map" element={<Where />} />
            <Route path="/practice/:tab" element={<Where />} />
            <Route path="/progress/:tab" element={<Where />} />
            <Route path="/plan/:section" element={<Where />} />
            <Route path="/settings/:section" element={<Where />} />
            <Route path="/welcome" element={<Where />} />
            <Route path="/library" element={<Moved to="/practice/library" />} />
            <Route path="/stats" element={<Moved to="/progress/memory" />} />
          </Route>
        </Routes>
      </MemoryRouter>
      <Host />
    </QueryClientProvider>,
  )
}

describe('a new install, with no subject chosen', () => {
  it('sends every subject page to the Welcome page, and leaves Settings open', async () => {
    subjects = [{ id: 'swe', active: false }]
    show('/map')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/welcome'))
    cleanup()
    show('/settings/claude')
    await waitFor(() => expect(urls.filter((u) => u.endsWith('/subjects')).length).toBeGreaterThan(1))
    expect(screen.getByTestId('where').textContent).toBe('/settings/claude')
  })
})

describe('the shell', () => {
  it('lists every page once, in the rail, the current one marked', async () => {
    show('/map')
    const rail = screen.getByRole('navigation', { name: 'Main' })
    // Interviews isn't shown until it's known the subject has it: another subject's page never flashes up.
    expect(within(rail).queryByRole('link', { name: 'Interviews' })).toBeNull()
    await within(rail).findByRole('link', { name: 'Interviews' })
    expect(within(rail).getAllByRole('link').map((a) => a.textContent)).toEqual(['Today', 'Map', 'Practice', 'Progress', 'Interviews', 'Plan', 'Settings'])
    expect(within(rail).getByRole('link', { name: 'Map' }).getAttribute('aria-current')).toBe('page')
    expect(within(rail).getByRole('link', { name: 'Today' }).getAttribute('aria-current')).toBeNull()
    // No second list of the same pages: the menu is gone.
    expect(screen.queryByRole('button', { name: /Menu/ })).toBeNull()
  })

  it("hides what none of your subjects have, and the number keys follow what's left", async () => {
    status = { ...STATUS, features: [] } // only subjects without interviews, projects and the rest
    show('/map')
    const rail = screen.getByRole('navigation', { name: 'Main' })
    await waitFor(() => expect(within(rail).queryByRole('link', { name: 'Interviews' })).toBeNull())
    expect(within(rail).getAllByRole('link').map((a) => a.textContent)).toEqual(['Today', 'Map', 'Practice', 'Progress', 'Plan', 'Settings'])
    fireEvent.keyDown(window, { key: '5' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/plan/rhythm'))
  })

  it('shows only the Practice tabs your subjects have', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => json(url.endsWith('/status') ? { ...STATUS, features: ['projects'] } : [])))
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/practice/library']}>
          <Routes>
            <Route path="/practice/:tab" element={<PracticePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const tabs = screen.getByRole('navigation', { name: 'Practice' })
    await within(tabs).findByText('Projects')
    expect(within(tabs).getAllByRole('link').map((a) => a.textContent)).toEqual(['Library', 'Projects'])
  })

  it('passes axe: the frame, the rail and the skip link', async () => {
    show('/map')
    await screen.findByTestId('where')
    await expectAccessible()
  })

  it('says what is going on in the background, only while something is', async () => {
    const list = fakeJobs()
    list.begin('project_ideas', 'swe')
    show('/map')
    await screen.findByTestId('where')
    expect(screen.queryByRole('button', { name: /^In the background/ })).toBeNull()
    cleanup()
    jobs = list.all
    show('/map')
    expect(await screen.findByRole('button', { name: 'In the background: 1 running' })).toBeTruthy()
    await expectAccessible()
  })

  it('has a way past the frame for the keyboard', () => {
    show('/map')
    expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe('#content')
    expect(screen.getByRole('main').id).toBe('content')
  })

  it('has a page rise in as it opens, and not again when Back only changes its query', async () => {
    const At = () => (
      <>
        <Where />
        <Link to="?track=databases">Databases</Link>
      </>
    )
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/map']}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/map" element={<At />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const page = (await screen.findByTestId('where')).closest('#content > *')!
    expect(page.className).not.toContain('animate-page-in') // opened with the app
    window.dispatchEvent(new MouseEvent('pointerdown'))
    window.dispatchEvent(new PopStateEvent('popstate')) // Back, from the mouse
    fireEvent.click(screen.getByRole('link', { name: 'Databases' }))
    expect(page.isConnected).toBe(true)
    expect(page.className).not.toContain('animate-page-in')
  })

  it('reads /pulse on every page and never /today, which works out far more', async () => {
    show('/map')
    await waitFor(() => expect(urls.some((u) => u.endsWith('/pulse'))).toBe(true))
    expect(urls.some((u) => u.endsWith('/today'))).toBe(false)
  })

  it('lets the brain move only where it carries information', () => {
    expect(['/', '/map', '/progress', '/progress/memory'].every(liveHere)).toBe(true)
    expect(['/settings/claude', '/plan/rhythm', '/practice/library', '/interviews', '/topic/x'].some(liveHere)).toBe(false)
  })
})

describe('moving between pages', () => {
  it('jumps to a rail page by its number, names it in the tab, opens it at the top and gives it the keyboard', async () => {
    show('/')
    const page = screen.getByRole('main')
    await waitFor(() => expect(document.title).toBe('Today – Personal Tutor'))
    page.scrollTop = 300
    fireEvent.keyDown(window, { key: '2' })
    expect((await screen.findByTestId('where')).textContent).toBe('/map')
    expect(page.scrollTop).toBe(0)
    expect(document.title).toBe('Map – Personal Tutor')
    expect(document.activeElement).toBe(page)
    fireEvent.keyDown(window, { key: '6' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/plan/rhythm'))
  })

  it('starts ⌘K with the last places you were, so Enter goes back to the one before', async () => {
    show('/map?view=graph')
    fireEvent.keyDown(window, { key: '1' }) // Today is always a press away: never listed
    await screen.findByText('Today page')
    fireEvent.keyDown(window, { key: '6' })
    await screen.findByTestId('where')
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const recent = screen.getByRole('group', { name: 'Recent' })
    expect(within(recent).getAllByRole('option').map((o) => o.textContent)).toEqual(['Map']) // not Plan: you're on it
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/map?view=graph'))
  })

  it('returns to where you were on a page, even if you had only changed its tab since scrolling', () => {
    function Back() {
      const navigate = useNavigate()
      return <button onClick={() => navigate(-1)}>Back</button>
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/tabs']}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/tabs" element={<><Link to="?tab=b" replace>Tab b</Link><Link to="/away">Away</Link></>} />
              <Route path="/away" element={<Back />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const page = screen.getByRole('main')
    page.scrollTop = 300
    fireEvent.scroll(page)
    fireEvent.click(screen.getByRole('link', { name: 'Tab b' }))
    fireEvent.click(screen.getByRole('link', { name: 'Away' }))
    expect(page.scrollTop).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(page.scrollTop).toBe(300)
  })

  it('returns to where you were from a session, which has the window to itself, and when Back only changes the query', () => {
    const Go = ({ to, name }: { to: string | number; name: string }) => {
      const navigate = useNavigate()
      return <button onClick={() => navigate(to as string)}>{name}</button>
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/topic/a']}>
          <Routes>
            <Route path="/session/:id" element={<Go to={-1} name="Leave it" />} />
            <Route element={<Layout />}>
              <Route path="/topic/:id" element={<><Go to="/session/1" name="Study" /><Go to="?part=2" name="Part 2" /><Go to={-1} name="Back" /></>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const scrollTo = (top: number) => {
      screen.getByRole('main').scrollTop = top
      fireEvent.scroll(screen.getByRole('main'))
    }
    scrollTo(300)
    fireEvent.click(screen.getByRole('button', { name: 'Study' }))
    fireEvent.click(screen.getByRole('button', { name: 'Leave it' }))
    expect(screen.getByRole('main').scrollTop).toBe(300)
    fireEvent.click(screen.getByRole('button', { name: 'Part 2' }))
    expect(screen.getByRole('main').scrollTop).toBe(300) // the same page: you're where you were
    scrollTo(700)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('main').scrollTop).toBe(300)
  })

  it('gives the page the keys that scroll it when nothing has the keyboard yet', () => {
    show('/map')
    fireEvent.keyDown(document.body, { key: 'PageDown' })
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })

  it('leaves a digit typed into a field, or into ⌘K, as text', async () => {
    show('/map')
    const field = document.createElement('input')
    document.body.appendChild(field)
    fireEvent.keyDown(field, { key: '6' })
    expect(screen.getByTestId('where').textContent).toBe('/map')
    field.remove()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.keyDown(screen.getByLabelText('Search pages and topics'), { key: '6' })
    expect(screen.getByTestId('where').textContent).toBe('/map')
  })

  it('finds a tab inside a page from ⌘K by its name', async () => {
    show('/map')
    await screen.findByRole('link', { name: 'Interviews' }) // the subject's own pages are known
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const search = screen.getByLabelText('Search pages and topics')
    fireEvent.change(search, { target: { value: 'leetcode' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/practice/leetcode'))
  })

  it("finds a section of Settings or Plan from ⌘K, and lists them only once you've typed", async () => {
    show('/map')
    await screen.findByTestId('where')
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(screen.queryByRole('option', { name: /Shelved/ })).toBeNull()
    const search = screen.getByLabelText('Search pages and topics')
    fireEvent.change(search, { target: { value: 'shelved' } })
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/plan/shelved'))
  })

  it("keeps the page still when you only go to another of its sections, and says which you're in", async () => {
    const Sections = () => <><Link to="/settings/spending">Spending</Link><Link to="/map">Map page</Link></>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/settings/claude']}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/settings/:section" element={<Sections />} />
              <Route path="/map" element={<p>The map</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(document.title).toBe('Claude – Settings – Personal Tutor'))
    const link = screen.getByRole('link', { name: 'Map page' })
    const page = link.parentElement
    fireEvent.click(screen.getByRole('link', { name: 'Spending' }))
    await waitFor(() => expect(document.title).toBe('Spending – Settings – Personal Tutor'))
    expect(screen.getByRole('link', { name: 'Map page' }).parentElement).toBe(page) // not brought in again
    const trail = within(screen.getByRole('navigation', { name: 'Where you are' }))
    expect(trail.getAllByRole('listitem').map((step) => step.textContent!.replace(/^\W+/, ''))).toEqual(['Settings', 'Spending'])
  })
})

describe('old addresses', () => {
  it('sends them to the pages in their new homes, keeping the query', async () => {
    show('/stats')
    expect((await screen.findByTestId('where')).textContent).toBe('/progress/memory')
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Progress' }).getAttribute('aria-current')).toBe('page')
  })

  it("opens LeetCode's own tab from the Library's old LeetCode section", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/library?tab=leetcode']}>
          <Routes>
            <Route path="/library" element={<Moved to="/practice/library" />} />
            <Route path="/practice/leetcode" element={<Where />} />
            <Route path="/practice/:tab" element={<PracticePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect((await screen.findByTestId('where')).textContent).toBe('/practice/leetcode')
  })

  it('sends Progress → Spend to Settings → Spending, beside the budget', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/progress/spend']}>
          <Routes>
            <Route path="/progress/:tab" element={<ProgressHub />} />
            <Route path="/settings/:section" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect((await screen.findByTestId('where')).textContent).toBe('/settings/spending')
  })
})

describe('warnings', () => {
  it('go up as island messages once, when the app opens', async () => {
    vi.resetModules() // a fresh app: warnings go up once per open
    status = { ...STATUS, api_key: false }
    const fresh = await import('./Layout')
    const host = await import('./Island')
    show('/map', fresh.Layout, host.IslandHost)
    // Clicked, it opens the setting that puts it right.
    fireEvent.click(await screen.findByRole('button', { name: 'No API key. Add one in Settings.' }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/settings/claude'))
  })

  it('wait until the brain has finished starting up in front of the page', async () => {
    vi.resetModules()
    status = { ...STATUS, api_key: false }
    const fresh = await import('./Layout')
    const host = await import('./Island')
    const { publishBooting } = await import('../brain/stage')
    show('/map', fresh.Layout, host.IslandHost)
    act(() => publishBooting(true))
    await waitFor(() => expect(urls.some((u) => u.endsWith('/status'))).toBe(true))
    await act(async () => {}) // the status is in
    expect(screen.queryByText('No API key. Add one in Settings.')).toBeNull()
    act(() => publishBooting(false))
    expect(await screen.findByText('No API key. Add one in Settings.')).toBeTruthy()
  })

  it('list what needs attention, worst first only when it is worst', () => {
    expect(warnings(undefined)).toEqual([])
    expect(warnings(STATUS)).toEqual([])
    expect(warnings({ ...STATUS, budget: { spent: 21, budget: 20, warn: true, exceeded: true } })).toEqual([
      { text: 'Monthly budget reached: $21.00 of $20', tone: 'bad', to: '/settings/spending' },
    ])
  })
})
