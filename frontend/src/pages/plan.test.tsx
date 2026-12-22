// Plan: what you're learning toward, in one place. About you (your background in your own words and
// the tracks you know well, saved for every prompt the tutor sends), your goals, the depth plan, the
// weekly target and reminder (each saves on its own), and the curriculum.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { expectAccessible } from '../test/axe'
import { AboutYouCard, PlanPage } from './Plan'

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

const SETTINGS = {
  settings: { learner_profile: 'Some Python, new to systems.', strong_tracks: [], weekly_target_minutes: 300, reminder_time: '19:00', depth_plan: null },
  models_available: [],
}

let puts: unknown[]
let OPEN: unknown

beforeEach(() => {
  puts = []
  OPEN = {
    open: [{ topic_id: 'tool-shell', name: 'The shell', track: 'Tooling', edge: 2, target: 3 }],
    parked: [{ topic_id: 'net-dns', name: 'DNS', track: 'Networking', edge: 1, target: 3 }],
    counted: 1,
    limit: 12,
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') puts.push(JSON.parse(String(init.body)))
    if (url.endsWith('/graph')) return json({ tracks: [{ id: 'maths', name: 'Maths for ML' }, { id: 'python', name: 'Python' }], topics: [], edges: [] })
    if (url.endsWith('/settings')) return json(SETTINGS)
    if (url.endsWith('/goals')) return json({ own: [], automatic: [] })
    if (url.endsWith('/curriculum/added')) return json([])
    if (url.endsWith('/lesson-suggestions')) return json([])
    if (url.endsWith('/open-topics')) return json(OPEN)
    return json({})
  }))
})

function wrap(ui: React.ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('the Plan page', () => {
  it('holds what you are learning toward, and passes axe', async () => {
    wrap(<PlanPage />)
    expect(await screen.findByRole('heading', { name: 'Plan', level: 1 })).toBeTruthy()
    for (const name of ['About you', 'Your goals', 'Depth plan', 'Study rhythm', 'Curriculum research'])
      expect(await screen.findByRole('heading', { name })).toBeTruthy()
    expect((screen.getByLabelText('About you') as HTMLTextAreaElement).value).toBe('Some Python, new to systems.')
    await expectAccessible()
  })

  it('parks an open topic and picks a parked one up again', async () => {
    wrap(<PlanPage />)
    expect(await screen.findByRole('heading', { name: 'Open topics' })).toBeTruthy()
    expect(screen.getByText(/1 of at most 12 count toward the limit\..* parked for you, unless they lead to a goal\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Park' }))
    await waitFor(() => expect(puts).toEqual([{ on: true }]))
    fireEvent.click(screen.getByRole('button', { name: 'Pick up again' }))
    await waitFor(() => expect(puts).toEqual([{ on: true }, { on: false }]))
    await expectAccessible()
  })

  it('shelves a track and saves the shelf', async () => {
    wrap(<PlanPage />)
    const group = await screen.findByRole('group', { name: 'Shelved tracks' })
    const save = screen.getByRole('button', { name: 'Save shelf' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await waitFor(() => expect(group.textContent).toContain('Python'))
    fireEvent.click(within(group).getByText('Python'))
    fireEvent.click(save)
    await waitFor(() => expect(puts).toEqual([{ settings: { shelved_tracks: ['python'] } }]))
  })

  it('saves the weekly target on its own', async () => {
    wrap(<PlanPage />)
    const target = (await screen.findByLabelText(/Weekly study target/)) as HTMLInputElement
    const save = screen.getByRole('button', { name: 'Save target' }) as HTMLButtonElement
    expect(save.disabled).toBe(true) // nothing changed yet
    fireEvent.change(target, { target: { value: '420' } })
    fireEvent.click(save)
    await waitFor(() => expect(puts).toEqual([{ settings: { weekly_target_minutes: 420 } }]))
    expect(await screen.findByText('Saved')).toBeTruthy() // says so, until it changes again
    fireEvent.change(target, { target: { value: '450' } })
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('lets you clear the weekly target to type a new one', async () => {
    wrap(<PlanPage />)
    const target = (await screen.findByLabelText(/Weekly study target/)) as HTMLInputElement
    fireEvent.change(target, { target: { value: '' } })
    expect(target.value).toBe('') // not 0, which then reads 0450
    fireEvent.change(target, { target: { value: '450' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save target' }))
    await waitFor(() => expect(puts).toEqual([{ settings: { weekly_target_minutes: 450 } }]))
  })

  it('saves the reminder time and offers the calendar file', async () => {
    wrap(<PlanPage />)
    const calendar = await screen.findByRole('link', { name: 'Add to Calendar' })
    expect(calendar.getAttribute('href')).toBe('/api/reminder.ics')
    expect(calendar.getAttribute('download')).toBe('personal-tutor-reminder.ics')
    expect((screen.getByRole('button', { name: 'Save time' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Remind me at'), { target: { value: '07:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save time' }))
    await waitFor(() => expect(puts).toEqual([{ settings: { reminder_time: '07:30' } }]))
  })
})

describe('About you', () => {
  it('saves what you wrote and the tracks you know well', async () => {
    wrap(<AboutYouCard profile="" strong={[]} />)
    const save = screen.getByText('Save about you').closest('button')!
    expect(save.disabled).toBe(true) // nothing changed yet
    fireEvent.change(screen.getByLabelText('About you'), { target: { value: '  Strong maths, new to code.  ' } })
    fireEvent.click(await screen.findByText('Maths for ML'))
    fireEvent.click(save)
    await waitFor(() => expect(puts).toEqual([{ settings: { learner_profile: 'Strong maths, new to code.', strong_tracks: ['maths'] } }]))
  })

  it('counts a space at the end, or a track put back, as no change', async () => {
    wrap(<AboutYouCard profile="Some Python." strong={['maths', 'python']} />)
    const save = screen.getByText('Save about you').closest('button')!
    fireEvent.change(screen.getByLabelText('About you'), { target: { value: 'Some Python. ' } })
    for (let press = 0; press < 2; press++) fireEvent.click(await screen.findByText('Maths for ML'))
    expect(save.disabled).toBe(true) // so it can say Saved once it is
  })
})
