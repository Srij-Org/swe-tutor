// Each subject is its own space: every request says which one this device is in, the header's switcher
// moves you between them (with what waits in each), the app keeps you in one you study and wears its
// colour, and Settings has what's this subject's alone.
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type SubjectInfo } from './api'
import { SubjectsCard } from './components/SubjectsCard'
import { SubjectSwitcher } from './components/SubjectSwitcher'
import { ThisSubjectCard } from './components/ThisSubjectCard'
import { SubjectKeeper } from './subject'
import { currentSubject, SUBJECT_HEADER, setCurrentSubject } from './subjectStore'
import { expectAccessible } from './test/axe'
import { fakeServer, json } from './test/fakeServer'

const subject = (id: string, name: string, extra: Partial<SubjectInfo> = {}): SubjectInfo => ({
  id, name, description: '', style: id === 'swe' ? 'hands-on' : 'theory', builtin: true, active: true, topics: 40,
  due: 0, accent: id === 'swe' ? 'orange' : 'violet', onboarded: true, features: [], starts: [], ...extra,
})

let subjects: SubjectInfo[]
let headers: (Record<string, string> | undefined)[]

beforeEach(() => {
  localStorage.clear()
  setCurrentSubject(null)
  subjects = [subject('swe', 'Software engineering', { due: 3 }), subject('psychology', 'Psychology', { due: 12 })]
  headers = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    headers.push(init?.headers as Record<string, string> | undefined)
    if (url.endsWith('/subjects')) return json({ subjects, drafts: [] })
    return json({})
  }))
})

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.accent
})

function Where() {
  return <p data-testid="at">{useLocation().pathname}</p>
}

function show(ui: React.ReactNode, at = '/map') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="*" element={<>{ui}<Where /></>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return qc
}

describe('the subject a request is in', () => {
  it('goes with every request once there is one, and not before', async () => {
    await api.get('/today')
    expect(headers.at(-1)).toBeUndefined()
    setCurrentSubject('psychology')
    await api.put('/settings', { settings: {} })
    expect(headers.at(-1)).toEqual({ [SUBJECT_HEADER]: 'psychology', 'Content-Type': 'application/json' })
    expect(localStorage.getItem('tutor.subject')).toBe('psychology')
  })
})

/** An answer that waits until the test sends it. */
function held(body: unknown) {
  let send!: () => void
  const answer = new Promise((resolve) => {
    send = () => resolve(body)
  })
  return { answer, send }
}

/** A page about a subject, which asks for its topics as any page does. `shown`: all it has said, in order. */
function Topics({ shown }: { shown: string[] }) {
  const { data } = useQuery({ queryKey: ['topics'], queryFn: () => api.get<{ total: number }>('/topics') })
  const text = data ? `${data.total} topics` : 'Loading'
  useEffect(() => {
    shown.push(text)
  }, [shown, text])
  return <p>{text}</p>
}

/** Answers with your subjects, and with the topics of the subject a request is in (undefined: every one's). */
function serve(list: () => unknown, topics: (subject: string | undefined) => unknown) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
    json(await (url.endsWith('/subjects') ? list() : topics((init?.headers as Record<string, string> | undefined)?.[SUBJECT_HEADER])))))
}

describe('the keeper', () => {
  it('puts a new device in your first subject, and the page in its colour', async () => {
    show(<SubjectKeeper />)
    await waitFor(() => expect(currentSubject()).toBe('swe'))
    await waitFor(() => expect(document.documentElement.dataset.accent).toBe('orange'))
  })

  it('moves you out of a subject you switched off', async () => {
    setCurrentSubject('psychology')
    subjects[1].active = false
    show(<SubjectKeeper />)
    await waitFor(() => expect(currentSubject()).toBe('swe'))
  })

  it("takes every subject's numbers off a new device's page as soon as it's in one", async () => {
    const list = held({ subjects, drafts: [] })
    const own = held({ total: 40 })
    serve(() => list.answer, (subject) => (subject === 'swe' ? own.answer : { total: 80 }))
    const shown: string[] = []
    show(<><SubjectKeeper /><Topics shown={shown} /></>)
    await screen.findByText('80 topics') // asked before the list of subjects came
    list.send()
    await screen.findByText('Loading')
    own.send()
    await screen.findByText('40 topics')
    expect(shown).toEqual(['Loading', '80 topics', 'Loading', '40 topics'])
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/subjects'))).toHaveLength(1)
  })

  it('leaves the page up when you choose your first subject on it', async () => {
    subjects = subjects.map((s) => ({ ...s, active: false }))
    const own = held({ total: 40 })
    serve(() => ({ subjects, drafts: [] }), (subject) => (subject === 'psychology' ? own.answer : { total: 0 }))
    const shown: string[] = []
    const qc = show(<><SubjectKeeper /><Topics shown={shown} /></>, '/welcome')
    await screen.findByText('0 topics')
    subjects[1].active = true
    void qc.invalidateQueries() // as the page does when you choose one
    await waitFor(() => expect(currentSubject()).toBe('psychology'))
    own.send()
    await screen.findByText('40 topics')
    expect(shown).toEqual(['Loading', '0 topics', '40 topics'])
  })
})

describe('the switcher', () => {
  it('is just the name with one subject', async () => {
    subjects = [subjects[0]]
    setCurrentSubject('swe')
    show(<SubjectSwitcher />)
    expect(await screen.findByText('Software engineering')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('lists your subjects with the reviews waiting in each, and takes you into one at Today', async () => {
    setCurrentSubject('swe')
    const qc = show(<SubjectSwitcher />)
    const reset = vi.spyOn(qc, 'resetQueries')
    const button = await screen.findByRole('button', { name: 'Subject: Software engineering. Switch subject' })
    fireEvent.click(button)
    const menu = screen.getByRole('menu', { name: 'Your subjects' })
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((i) => i.textContent)).toEqual(['Software engineering3 reviews due', 'Psychology12 reviews due'])
    expect(items[0].getAttribute('aria-checked')).toBe('true')
    await waitFor(() => expect(document.activeElement).toBe(items[0])) // the one you're in takes focus
    await expectAccessible()

    // The page's own scrolling column, part-way down the last subject's page.
    const content = document.createElement('main')
    content.id = 'content'
    content.scrollTo = vi.fn() as unknown as typeof content.scrollTo
    document.body.append(content)

    fireEvent.keyDown(menu, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.click(items[1])
    expect(content.scrollTo).toHaveBeenCalledWith(0, 0) // the new subject's Today starts at its top
    content.remove()
    expect(currentSubject()).toBe('psychology')
    expect(reset).toHaveBeenCalled() // what's cached was the last subject's
    expect(screen.getByTestId('at').textContent).toBe('/')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('leaves you where you are in it when the numbers beside your subjects change', async () => {
    setCurrentSubject('swe')
    const qc = show(<SubjectSwitcher />)
    fireEvent.click(await screen.findByRole('button', { name: /Switch subject/ }))
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'ArrowDown' })
    subjects = [subjects[0], { ...subjects[1], due: 13 }]
    void qc.invalidateQueries({ queryKey: ['subjects'] })
    await screen.findByText('13 reviews due')
    expect(document.activeElement?.textContent).toBe('Psychology13 reviews due')
  })

  it('closes with Escape, back on its button, and reaches Add and Manage', async () => {
    setCurrentSubject('swe')
    show(<SubjectSwitcher />)
    const button = await screen.findByRole('button', { name: /Switch subject/ })
    fireEvent.keyDown(button, { key: 'ArrowDown' })
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Manage subjects' }))
    expect(screen.getByTestId('at').textContent).toBe('/settings')
    expect(currentSubject()).toBe('swe')
  })
})

describe('Settings', () => {
  it('lists the subjects on your platform with no time shares, and drafts waiting', async () => {
    const server = fakeServer([
      [/\/subjects$/, () => ({ subjects, drafts: [{ slug: 'astronomy', state: 'ready', what: 'Astronomy' }] })],
    ])
    show(<SubjectsCard />, '/settings')
    expect(await screen.findByText('Astronomy')).toBeTruthy()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: /Psychology/ }))
    await waitFor(() => expect(server.sent(/\/subjects\/psychology$/)).toEqual([{ active: false }]))
    await expectAccessible()
  })

  it("keeps this subject's colour, its own limit and switching it off together", async () => {
    setCurrentSubject('psychology')
    const server = fakeServer([
      [/\/subjects$/, () => ({ subjects, drafts: [] })],
      [/\/settings$/, (body) => {
        subjects = [subjects[0], { ...subjects[1], ...(body?.settings as Partial<SubjectInfo>) }]
        return {}
      }],
    ])
    const budget = { spent: 4, budget: 100, warn: false, exceeded: false, subject: { id: 'psychology', spent: 1.25, budget: null, warn: false, exceeded: false } }
    show(<ThisSubjectCard status={{ budget } as never} limit={null} />, '/settings')
    expect(await screen.findByRole('heading', { name: 'This subject: Psychology' })).toBeTruthy()
    expect(screen.getByText('Spent $1.25 on Psychology this month.')).toBeTruthy()
    // The colours are one Tab stop, and the arrows move between them (violet is Psychology's).
    const violet = screen.getByRole('radio', { name: 'Violet' })
    expect(screen.getAllByRole('radio').filter((r) => r.tabIndex === 0)).toEqual([violet])
    violet.focus()
    fireEvent.keyDown(violet, { key: 'ArrowRight' })
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Blue' }).getAttribute('aria-checked')).toBe('true'))
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Blue' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Teal' }))
    await waitFor(() => expect(server.sent(/\/settings$/)).toEqual([{ settings: { accent: 'blue' } }, { settings: { accent: 'teal' } }]))
    fireEvent.change(screen.getByPlaceholderText('No limit'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save limit' }))
    await waitFor(() => expect(server.sent(/\/settings$/).at(-1)).toEqual({ settings: { subject_budget_usd: 5 } }))
    fireEvent.click(screen.getByRole('button', { name: 'Switch Psychology off' }))
    await waitFor(() => expect(server.sent(/\/subjects\/psychology$/)).toEqual([{ active: false }]))
    await act(async () => {})
    await expectAccessible()
  })
})
