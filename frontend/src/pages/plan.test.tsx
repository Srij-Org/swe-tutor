// Plan: what you're learning toward, a section at a time. When you study (a weekly target, a reminder), About you (your
// background in your own words, which waits for Save, and the tracks you know well), your goals, the depth plan and open
// topics, what's shelved, and what research adds. All but the writing saves itself (settings.test.tsx).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PLAN_SECTIONS } from '../components/nav'
import { inSubject, readDraft } from '../drafts'
import { setCurrentSubject } from '../subjectStore'
import { expectAccessible } from '../test/axe'
import { fakeJobs, lookAgain } from '../test/fakeJobs'
import { PlanPage } from './Plan'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let kept: Record<string, unknown>
let puts: unknown[]
let posts: { url: string; body: unknown }[]
let answer: Promise<void> // to a change, held back
let broken: boolean
let jobs: ReturnType<typeof fakeJobs>

const OPEN = {
  open: [{ topic_id: 'tool-shell', name: 'The shell', track: 'Tooling', edge: 2, target: 3 }],
  parked: [{ topic_id: 'net-dns', name: 'DNS', track: 'Networking', edge: 1, target: 3 }],
  counted: 1,
  limit: 12,
}
const TOPIC = { track_id: 'python', summary: 'Changes to a schema.', prereq_ids: [], required_by: [], key_terms: [], levels: [], target_level: 3, core_concepts: [], rationale: 'Often needed.' }
const FOUND = { summary: 'Two gaps.', new_topics: [{ ...TOPIC, id: 'db-migrations', name: 'Migrations' }, { ...TOPIC, id: 'db-backups', name: 'Backups' }] }

beforeEach(() => {
  setCurrentSubject('swe')
  kept = { learner_profile: 'Some Python, new to systems.', strong_tracks: [], weekly_target_minutes: 300, reminder_time: '19:00', depth_plan: null, shelved_tracks: [] }
  puts = []
  posts = []
  answer = Promise.resolve()
  broken = false
  jobs = fakeJobs()
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const job = jobs.reply(url)
    if (job) return job
    if (init?.method === 'PUT') {
      puts.push(body)
      await answer
      if (broken) return json({ detail: 'The disk is full.' }, 500)
      kept = { ...kept, ...body.settings }
      return json({ settings: kept })
    }
    if (init?.method === 'POST') {
      posts.push({ url, body })
      if (url.endsWith('/curriculum/research')) return json(jobs.begin('curriculum_research', 'swe', { title: body.focus, keep: true }))
      if (url.endsWith('/curriculum/approve')) jobs.forget('curriculum_research')
      return json({ topics: 1 })
    }
    if (init?.method === 'DELETE') {
      if (url.endsWith('/curriculum/research')) jobs.forget('curriculum_research')
      return json({})
    }
    if (url.endsWith('/graph')) return json({ tracks: [{ id: 'maths', name: 'Maths for ML' }, { id: 'python', name: 'Python' }], topics: [], edges: [] })
    if (url.endsWith('/settings')) return json({ settings: kept, models_available: [] })
    if (url.endsWith('/goals')) return json({ own: [], automatic: [] })
    if (url.endsWith('/curriculum/added')) return json([])
    if (url.endsWith('/lesson-suggestions')) return json([])
    if (url.endsWith('/open-topics')) return json(OPEN)
    return json({})
  }))
})

function show(section = 'rhythm') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/plan/${section}`]}>
        <Routes><Route path="/plan/:section" element={<PlanPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const go = (section: string) => fireEvent.click(within(screen.getByRole('navigation', { name: 'Plan sections' })).getByRole('link', { name: section }))

describe('the Plan page', () => {
  it.each(PLAN_SECTIONS.map((s) => s.label))('%s passes axe', async (label) => {
    show(PLAN_SECTIONS.find((s) => s.label === label)!.to.split('/').at(-1))
    expect(screen.getByRole('heading', { name: 'Plan', level: 1 })).toBeTruthy()
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(0))
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
    await expectAccessible()
  })

  it('parks an open topic and picks a parked one up again', async () => {
    show('depth')
    expect(await screen.findByRole('heading', { name: 'Open topics' })).toBeTruthy()
    expect(screen.getByText(/1 of at most 12 count toward the limit\..* parked for you, unless they lead to a goal\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Park' }))
    await waitFor(() => expect(puts).toEqual([{ on: true }]))
    fireEvent.click(screen.getByRole('button', { name: 'Pick up again' }))
    await waitFor(() => expect(puts).toEqual([{ on: true }, { on: false }]))
  })

  it("saves the tracks you shelve once you've finished picking", async () => {
    show('shelved')
    const group = await screen.findByRole('group', { name: 'Shelved tracks' })
    for (const track of ['Python', 'Maths for ML']) fireEvent.click(await within(group).findByText(track))
    expect(puts).toEqual([])
    await waitFor(() => expect(puts).toEqual([{ settings: { shelved_tracks: ['python', 'maths'] } }]))
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('saves the weekly target, and says what it comes to a day', async () => {
    show()
    const target = (await screen.findByLabelText(/Weekly study target/)) as HTMLInputElement
    fireEvent.change(target, { target: { value: '' } })
    expect(target.value).toBe('') // not 0, which then reads 0420
    fireEvent.change(target, { target: { value: '420' } })
    expect(screen.getByText(/About 60 minutes a day/)).toBeTruthy()
    fireEvent.blur(target)
    await waitFor(() => expect(puts).toEqual([{ settings: { weekly_target_minutes: 420 } }]))
  })

  it('saves the reminder time, and gives your calendar the one in the box', async () => {
    show()
    const calendar = await screen.findByRole('link', { name: 'Add to Calendar' })
    expect(calendar.getAttribute('download')).toBe('personal-tutor-reminder.ics')
    const time = screen.getByLabelText('Remind me at') as HTMLInputElement
    fireEvent.change(time, { target: { value: '' } }) // half typed: a time box has nothing until it's whole
    fireEvent.blur(time)
    expect(time.value).toBe('19:00')
    fireEvent.change(time, { target: { value: '07:30' } })
    expect(calendar.getAttribute('href')).toBe('/api/reminder.ics?at=07:30') // saved yet or not
    fireEvent.blur(time)
    await waitFor(() => expect(puts).toEqual([{ settings: { reminder_time: '07:30' } }]))
  })
})

describe('About you', () => {
  const words = async () => (await screen.findByLabelText('About you')) as HTMLTextAreaElement
  const write = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
  const save = () => screen.getByRole('button', { name: 'Save about you' }) as HTMLButtonElement
  const draft = () => readDraft(inSubject('about-you'))

  it('waits for Save, and keeps what you wrote until then', async () => {
    show('about-you')
    write(await words(), 'Some Python, new to systems. ')
    expect(save().disabled).toBe(true) // a space at the end is no change
    write(await words(), '  Strong maths, new to code.  ')
    expect(screen.getByText('Not saved yet')).toBeTruthy()
    go('Goals')
    await screen.findByRole('heading', { name: 'Your goals' })
    go('About you')
    expect((await words()).value).toBe('  Strong maths, new to code.  ')
    expect(puts).toEqual([])
    fireEvent.click(save())
    await waitFor(() => expect(puts).toEqual([{ settings: { learner_profile: 'Strong maths, new to code.' } }]))
    expect(await screen.findByText('Saved')).toBeTruthy()
    expect(draft()).toBeUndefined()
  })

  it("keeps what you go on to write while it's being saved, and all of it if it can't be", async () => {
    let come = () => {}
    answer = new Promise((done) => (come = done))
    show('about-you')
    write(await words(), 'Strong maths.')
    fireEvent.click(save())
    write(await words(), 'Strong maths. New to code.')
    await act(async () => come())
    await waitFor(() => expect(save().disabled).toBe(false)) // there's more to save
    expect(draft()).toBe('Strong maths. New to code.')
    broken = true
    fireEvent.click(save())
    expect((await screen.findByRole('alert')).textContent).toBe('The disk is full.')
    expect(draft()).toBe('Strong maths. New to code.')
  })

  it('saves the tracks you know well by themselves', async () => {
    show('about-you')
    fireEvent.click(await screen.findByRole('button', { name: 'Maths for ML' }))
    await waitFor(() => expect(puts).toEqual([{ settings: { strong_tracks: ['maths'] } }]))
  })
})

describe('Curriculum research', () => {
  it("is still there if you leave while it runs, and adds only what's ticked", async () => {
    show('research')
    const focus = async () => (await screen.findByPlaceholderText(/Optional focus/)) as HTMLInputElement
    fireEvent.change(await focus(), { target: { value: 'databases' } })
    fireEvent.click(screen.getByRole('button', { name: 'Research' }))
    expect(await screen.findByText(/Searching the web for what your map is missing/)).toBeTruthy()
    go('Goals')
    await screen.findByRole('heading', { name: 'Your goals' })
    jobs.end('curriculum_research', { result: { focus: 'databases', ...FOUND } })
    await lookAgain()
    go('Research and lessons')
    expect(await screen.findByText('Two gaps.')).toBeTruthy()
    fireEvent.change(await focus(), { target: { value: 'networks' } }) // for the next one, maybe
    fireEvent.click(screen.getByRole('checkbox', { name: /Backups/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 topic' }))
    expect(await screen.findByText(/Added to your curriculum: they're marked New/)).toBeTruthy()
    expect(posts.map((p) => p.body)).toEqual([{ focus: 'databases' }, { focus: 'databases', topics: [FOUND.new_topics[0]] }])
    await waitFor(() => expect(screen.queryByText('Two gaps.')).toBeNull())
  })

  it('keeps what it found for another day, and while it looks again', async () => {
    jobs.begin('curriculum_research', 'swe', { keep: true })
    jobs.end('curriculum_research', { seen: true, result: { focus: '', ...FOUND } })
    show('research')
    fireEvent.click(await screen.findByRole('checkbox', { name: /Backups/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Research' }))
    await screen.findByText(/Searching the web/)
    expect((screen.getByRole('checkbox', { name: /Backups/ }) as HTMLInputElement).checked).toBe(false) // still as you'd left it
    jobs.end('curriculum_research', { state: 'failed', error: 'Monthly budget reached.', code: 'budget' })
    await lookAgain()
    expect(await screen.findByText('Monthly budget reached.')).toBeTruthy()
    expect(screen.getByText('Two gaps.')).toBeTruthy() // the last ones are still good
    await expectAccessible()
  })

  it('clears what it found once you say so twice', async () => {
    jobs.begin('curriculum_research', 'swe', { keep: true })
    jobs.end('curriculum_research', { seen: true, result: { focus: '', ...FOUND } })
    show('research')
    fireEvent.click(await screen.findByRole('button', { name: 'Clear these' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear them for good?' }))
    await waitFor(() => expect(screen.queryByText('Two gaps.')).toBeNull())
    expect(screen.queryByText(/Added to your curriculum/)).toBeNull()
  })

  it('says it found nothing once, as news', async () => {
    const nothing = { focus: '', summary: 'It covers what matters.', new_topics: [] }
    jobs.begin('curriculum_research', 'swe', { keep: true })
    jobs.end('curriculum_research', { result: nothing })
    show('research')
    expect(await screen.findByText('No gaps found.')).toBeTruthy()
    await waitFor(() => expect(jobs.all[0].seen).toBe(true))
    expect(screen.getByText('It covers what matters.')).toBeTruthy()
    cleanup()
    show('research')
    await screen.findByPlaceholderText(/Optional focus/)
    await lookAgain()
    expect(screen.queryByText('No gaps found.')).toBeNull()
  })

  it('finds what you ticked and typed when you come back, whichever way', async () => {
    jobs.begin('curriculum_research', 'swe', { keep: true })
    jobs.end('curriculum_research', { seen: true, result: { focus: '', ...FOUND } })
    show('research')
    fireEvent.click(await screen.findByRole('checkbox', { name: /Backups/ }))
    cleanup()
    show('research')
    expect(((await screen.findByRole('checkbox', { name: /Backups/ })) as HTMLInputElement).checked).toBe(false)
  })
})
