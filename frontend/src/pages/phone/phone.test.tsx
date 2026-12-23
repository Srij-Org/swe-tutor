// The phone's app (VITE_TUTOR_MODE=cloud): its tabs, signing in, its Today and its review
// session, which has no keyboard shortcuts, tutor or Mac-only controls.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PocketToday, Step, SubjectInfo } from '../../api'
import { PhoneLayout } from '../../components/phone/PhoneLayout'
import { currentSubject, SUBJECT_HEADER, setCurrentSubject } from '../../subjectStore'
import { expectAccessible } from '../../test/axe'
import { item, itemStep, result } from '../../test/fixtures'
import { SessionPage } from '../Session'
import { StatsPage } from '../Stats'
import { LoginPage } from './Login'
import { MorePage } from './More'
import { OnYourMacPage } from './OnYourMac'
import { PocketTodayPage } from './PocketToday'
import { TopicsPage } from './Topics'

vi.mock('../../mode', () => ({ CLOUD: true }))

type Handler = (url: string, init?: RequestInit) => unknown
let routes: [RegExp, Handler][]
let calls: { url: string; init?: RequestInit }[]

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  routes = []
  calls = []
  localStorage.clear()
  setCurrentSubject(null)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    const hit = routes.find(([re]) => re.test(url))
    if (!hit) return json({})
    const out = await hit[1](url, init)
    return out instanceof Response ? out : json(out)
  }))
})

function TopicStub() {
  const navigate = useNavigate()
  return <button onClick={() => navigate(-1)}>Back</button>
}

function open(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/session/:id" element={<SessionPage />} />
          <Route element={<PhoneLayout />}>
            <Route index element={<PocketTodayPage />} />
            <Route path="/progress" element={<p>Progress page</p>} />
            <Route path="/topics" element={<TopicsPage />} />
            <Route path="/topic/:id" element={<TopicStub />} />
            <Route path="/stats" element={<StatsPage />} />
            <Route path="/more" element={<MorePage />} />
            <Route path="*" element={<OnYourMacPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const TODAY: PocketToday = {
  due: 4, due_on_mac: 2, early_available: 3, next_due_at: null, open_session: null, lengths: [5, 10, 15],
  streak: 6, minutes_today: 0, minutes_this_week: 90, weekly_target_minutes: 420,
}

describe('moving between pages', () => {
  const topic = (id: string, name: string, edge: number) => ({ id, name, track_id: 'databases', order: edge, state: edge ? 'learning' : 'locked', edge, target: 3 })

  it('opens each at its top, and Back finds the list as you left it', async () => {
    routes.push([/\/graph$/, () => ({ tracks: [{ id: 'databases', name: 'Databases', order: 1 }], topics: [topic('db-indexes', 'Indexes', 1), topic('db-replicas', 'Replication', 0)], edges: [] })])
    open('/topics')
    await screen.findByText('Indexes')
    fireEvent.click(screen.getByRole('button', { name: 'All' }))
    document.documentElement.scrollTop = 900
    fireEvent.scroll(document)
    fireEvent.click(screen.getByRole('link', { name: /Replication/ }))
    const back = await screen.findByRole('button', { name: 'Back' })
    expect(document.documentElement.scrollTop).toBe(0)
    fireEvent.click(back)
    expect(await screen.findByText('Replication')).toBeTruthy() // still listing them all
    expect(document.documentElement.scrollTop).toBe(900)
  })
})

describe('where you are on the phone', () => {
  const lit = () => within(screen.getByRole('navigation', { name: 'Sections' })).queryAllByRole('link', { current: 'page' }).map((a) => a.textContent)

  it.each([
    ['/topic/db-indexes', 'Topics – Personal Tutor', ['Topics']], // (its own name comes first, once it's loaded)
    ['/stats', 'Stats – More – Personal Tutor', ['More']],
    ['/settings', 'On your computer – Personal Tutor', []],
  ])('is said by the title and the tab at %s', async (path, title, tabs) => {
    open(path)
    await screen.findByRole('navigation', { name: 'Sections' })
    expect(document.title).toBe(title)
    expect(lit()).toEqual(tabs)
  })
})

describe('the phone app shell', () => {
  it('has four tabs and none of the Mac-only pages', async () => {
    routes.push([/\/pocket\/today$/, () => TODAY])
    open('/')
    const nav = await screen.findByRole('navigation', { name: 'Sections' })
    expect([...nav.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Today', 'Progress', 'Topics', 'More'])
    expect(screen.queryByText('Map')).toBeNull()
    expect(screen.queryByText('Library')).toBeNull()
  })

  it("keeps messages at the top, clear of the tabs: they rise from the bottom only under the Mac's frame", async () => {
    open('/progress')
    expect(await screen.findByRole('navigation', { name: 'Sections' })).toBeTruthy()
    expect(document.querySelector('.top-frame')).toBeNull() // (index.css .island-wrap)
  })
})

describe("the phone's Today", () => {
  it('shows a still sketch of the brain, with how much of it is lit', async () => {
    routes.push([/\/pocket\/today$/, () => TODAY])
    routes.push([/\/brain$/, () => ({
      tracks: [{ id: 'python', name: 'Python', order: 0, lit: 1, total: 2 }],
      topics: [
        { id: 'py-loops', name: 'Loops', track_id: 'python', edge: 2, target: 3, state: 'learning', heat: 0.6, recall: 0.9, cooling: false, added_on: null },
        { id: 'py-gen', name: 'Generators', track_id: 'python', edge: 0, target: 3, state: 'frontier', heat: 0, recall: 0, cooling: false, added_on: null },
      ],
      edges: [],
      summary: { lit: 1, total: 2, cooling: 0 },
    })])
    open('/')
    const sketch = await screen.findByRole('img', { name: 'Your brain: 1 of 2 topics lit' })
    expect(sketch.tagName.toLowerCase()).toBe('svg')
    expect(sketch.querySelector('canvas')).toBeNull()
    expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '1 of 2 topics lit')).toBeTruthy()
  })
})

describe('signing in', () => {
  it('is a form Keychain can fill, and says why it failed', async () => {
    routes.push([/\/login$/, () => json({ detail: 'no', code: 'auth' }, 401)])
    open('/login')
    const password = screen.getByLabelText('Password') as HTMLInputElement
    expect(password.autocomplete).toBe('current-password')
    expect((screen.getByLabelText('Username') as HTMLInputElement).autocomplete).toBe('username')
    fireEvent.change(password, { target: { value: 'wrong' } })
    fireEvent.click(screen.getByText('Sign in'))
    expect(await screen.findByText("That isn't the right password.")).toBeTruthy()
  })

  it('says to wait after too many tries', async () => {
    routes.push([/\/login$/, () => json({ detail: 'slow down' }, 429)])
    open('/login')
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'x' } })
    fireEvent.click(screen.getByText('Sign in'))
    expect(await screen.findByText(/Too many wrong passwords/)).toBeTruthy()
  })

  it('goes where you were going', async () => {
    routes.push([/\/login$/, () => ({ signed_in: true })])
    open('/login?next=%2Fprogress')
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'right' } })
    fireEvent.click(screen.getByText('Sign in'))
    expect(await screen.findByText('Progress page')).toBeTruthy()
  })
})

describe('More', () => {
  it('leads to Stats, which says what it is and leads back, also when it fails to load', async () => {
    routes.push([/\/settings$/, () => ({ settings: { weekly_target_minutes: 420 } })], [/\/stats$/, () => json({ detail: 'Something went wrong' }, 500)])
    open('/more')
    fireEvent.click(await screen.findByRole('link', { name: 'Stats' }))
    expect(await screen.findByText('Something went wrong')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Stats' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('main')).getByRole('link', { name: 'More' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'More' })).toBeTruthy()
  })

  it("says so when signing out doesn't work, and leaves you where you are", async () => {
    routes.push([/\/settings$/, () => ({ settings: { weekly_target_minutes: 420 } })], [/\/logout$/, () => json({ detail: "The database isn't answering" }, 503)])
    open('/more')
    fireEvent.click(await screen.findByRole('button', { name: /Sign out of this phone/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/The database isn't answering/)
    expect(screen.queryByLabelText('Password')).toBeNull()
  })
})

describe('the list of topics', () => {
  it('says whether it shows those you started or all of them', async () => {
    const t = (id: string, name: string, edge: number) => ({ id, name, track_id: 'python', edge, target: 3, order: 0, state: edge ? 'learning' : 'locked' })
    routes.push([/\/graph$/, () => ({ tracks: [{ id: 'python', name: 'Python', order: 0 }], topics: [t('py-loops', 'Loops', 1), t('py-gen', 'Generators', 0)], edges: [] })])
    open('/topics')
    expect(await screen.findByRole('button', { name: 'Started', pressed: true })).toBeTruthy()
    expect(screen.queryByText('Generators')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All', pressed: false }))
    expect(screen.getByRole('button', { name: 'All', pressed: true })).toBeTruthy()
    expect(screen.getByText('Generators')).toBeTruthy()
    await expectAccessible()
  })
})

describe("the phone's Today", () => {
  it('starts a review of the chosen length', async () => {
    routes.push([/\/pocket\/today$/, () => TODAY], [/\/sessions\/pocket$/, () => ({ session_id: 7 })],
      [/\/sessions\/7\/current$/, () => itemStep(item('mcq'), 'review')])
    open('/')
    expect(await screen.findByText('reviews due')).toBeTruthy()
    expect(screen.getByText(/2 more reviews are due on your computer/)).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: '15 min' }))
    fireEvent.click(screen.getByText('Start review'))
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/sessions/pocket'))).toBe(true))
    const start = calls.find((c) => c.url.endsWith('/sessions/pocket'))!
    expect(JSON.parse(String(start.init?.body))).toEqual({ minutes: 15 })
  })

  it('says when you are caught up', async () => {
    routes.push([/\/pocket\/today$/, () => ({ ...TODAY, due: 0, early_available: 0, due_on_mac: 0 })])
    open('/')
    expect(await screen.findByText('All caught up')).toBeTruthy()
    expect(screen.queryByText('Start review')).toBeNull()
  })

  it('offers early reviews when nothing is due', async () => {
    routes.push([/\/pocket\/today$/, () => ({ ...TODAY, due: 0 })])
    open('/')
    expect(await screen.findByText('to review early')).toBeTruthy()
  })
})

describe('subjects on the phone', () => {
  const subject = (id: string, name: string, due: number): SubjectInfo => ({
    id, name, description: '', style: 'theory', builtin: true, active: true, topics: 40, due,
    accent: id === 'swe' ? 'orange' : 'violet', onboarded: true, features: [], starts: [],
  })
  const SUBJECTS = [subject('swe', 'Software engineering', 0), subject('psychology', 'Psychology', 12)]

  it('has the switcher on every tab, with only your subjects (adding one is on the Mac)', async () => {
    routes.push([/\/subjects$/, () => ({ subjects: SUBJECTS, drafts: [] })], [/\/pocket\/today$/, () => TODAY])
    setCurrentSubject('swe')
    open('/progress')
    fireEvent.click(await screen.findByRole('button', { name: 'Subject: Software engineering. Switch subject' }))
    expect(screen.getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Software engineering', 'Psychology12 reviews due'])
    expect(screen.queryByRole('menuitem', { name: /Add a subject|Manage subjects/ })).toBeNull()
    fireEvent.click(screen.getAllByRole('menuitemradio')[1])
    expect(currentSubject()).toBe('psychology')
    expect(await screen.findByText('reviews due')).toBeTruthy() // back at Today, in Psychology
    await waitFor(() => expect(document.documentElement.dataset.accent).toBe('violet'))
    const asked = calls.filter((c) => c.url.endsWith('/pocket/today')).at(-1)!
    expect((asked.init?.headers as Record<string, string>)[SUBJECT_HEADER]).toBe('psychology')
  })

  it("counts only your first subject's topics on a new device, though it asked before it was in one", async () => {
    const brain = (total: number) => ({ tracks: [], topics: [], edges: [], summary: { lit: 12, total, cooling: 0 } })
    let sendEverySubjects!: () => void
    routes.push([/\/subjects$/, () => ({ subjects: SUBJECTS, drafts: [] })], [/\/pocket\/today$/, () => TODAY],
      [/\/brain$/, (_url, init) =>
        (init?.headers as Record<string, string> | undefined)?.[SUBJECT_HEADER] === 'swe'
          ? brain(40)
          : new Promise((resolve) => { sendEverySubjects = () => resolve(brain(80)) })])
    open('/')
    await waitFor(() => expect(currentSubject()).toBe('swe'))
    sendEverySubjects() // the slow answer to a request sent with no subject
    expect((await screen.findByText(/topics lit$/)).textContent).toBe('12 of 40 topics lit')
  })

  it("says where reviews wait in your other subjects, a tap from each", async () => {
    routes.push([/\/subjects$/, () => ({ subjects: SUBJECTS, drafts: [] })],
      [/\/pocket\/today$/, () => ({ ...TODAY, due: 0, early_available: 0, due_on_mac: 0 })])
    setCurrentSubject('swe')
    open('/')
    expect(await screen.findByText('All caught up')).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: 'Switch to Psychology: 12 reviews due' }))
    expect(currentSubject()).toBe('psychology')
    await expectAccessible()
  })
})

describe('a review on the phone', () => {
  const step: Step = itemStep(item('mcq'), 'review')

  it('has no tutor, hints, "new to me" or keyboard help, and asks for two taps', async () => {
    routes.push([/\/current$/, () => step], [/\/answer$/, () => result(1)])
    open('/session/1')
    await screen.findByText('Certain')
    for (const gone of ['Tutor', 'Hint', 'New to me', 'Lesson', 'My notes']) expect(screen.queryByText(gone)).toBeNull()
    expect(screen.queryByLabelText('Keyboard shortcuts')).toBeNull()
    expect(screen.getByText('Answer, then say how sure you are.')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('radio').find((b) => b.textContent?.includes(step.type === 'item' ? step.item.choices![0] : ''))!)
    expect(screen.getByText('How sure are you? Tap one, then tap it again.')).toBeTruthy()
    fireEvent.click(screen.getByText('Fairly sure'))
    expect(await screen.findByText(/tap again to confirm/)).toBeTruthy()
    fireEvent.click(screen.getByText('Fairly sure'))
    expect(await screen.findByText('Correct')).toBeTruthy()
    expect(screen.getByText('Continue')).toBeTruthy()
    expect(screen.queryByText('Some of this was new to me')).toBeNull()
  })

  it('says the answer is being marked, on the button that sent it', async () => {
    routes.push([/\/current$/, () => step], [/\/answer$/, () => new Promise(() => {})])
    open('/session/1')
    await screen.findByText('Certain')
    fireEvent.click(screen.getAllByRole('radio').find((b) => b.textContent?.includes(step.type === 'item' ? step.item.choices![0] : ''))!)
    fireEvent.click(screen.getByText('Fairly sure'))
    fireEvent.click(screen.getByText('Fairly sure'))
    expect(await screen.findByText('Marking your answer…')).toBeTruthy()
    expect((screen.getByText('Fairly sure').closest('button') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Fairly sure').closest('button')!.querySelector('.animate-spin')).toBeTruthy()
  })

  it('removes a bad question and ends from a menu, each with a second tap', async () => {
    routes.push([/\/current$/, () => step])
    open('/session/1')
    fireEvent.click(await screen.findByLabelText('More'))
    expect(screen.getByText('Not now (ask it another time)')).toBeTruthy()
    fireEvent.click(screen.getByText('Bad question (remove it)'))
    expect(screen.getByText('Tap again to remove it')).toBeTruthy()
    expect(screen.getByText(/^4 of 10/)).toBeTruthy()
  })
})
