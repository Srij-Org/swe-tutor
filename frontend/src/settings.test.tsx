// A setting saves itself (settings.ts): a switch at once, a number once you've stopped typing, leave the box or leave the
// page. What's sent is what you meant (never "45" on the way to "450"), in the subject you changed it in, and one that
// couldn't be saved says so, wherever you are by then.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IslandHost } from './components/Island'
import { SavedNote, SaveError, SettingNumber, SettingToggle, WithSettings } from './components/Setting'
import { SETTLE_MS, useSetting } from './settings'
import { setCurrentSubject } from './subjectStore'
import { json } from './test/fakeServer'

type Values = { weekly_target_minutes: number; auto_find_resources: boolean }
let kept: Record<string, Values> // each subject's, as the server has them
let puts: { subject: string | null; settings: Partial<Values>; keepalive?: boolean }[]
let answers: (() => void)[] | null // held back, to answer in the test's own time
let asked: Promise<void> // as those for the settings themselves are
let broken: boolean

beforeEach(() => {
  setCurrentSubject('swe')
  kept = { swe: { weekly_target_minutes: 300, auto_find_resources: true }, maths: { weekly_target_minutes: 120, auto_find_resources: true } }
  puts = []
  answers = null
  asked = Promise.resolve()
  broken = false
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit = {}) => {
    const subject = new Headers(init.headers).get('X-Tutor-Subject')!
    if (init.method !== 'PUT') {
      await asked
      return json({ settings: { ...kept[subject] }, models_available: [] })
    }
    const { settings } = JSON.parse(String(init.body))
    puts.push({ subject, settings, keepalive: init.keepalive })
    if (answers) await new Promise<void>((done) => answers!.push(done))
    if (broken) return json({ detail: 'The disk is full.' }, 500)
    Object.assign(kept[subject], settings)
    return json({ settings: { ...kept[subject] } })
  }))
})
afterEach(() => setCurrentSubject(null))

function Two() {
  const minutes = useSetting('weekly_target_minutes', { wait: SETTLE_MS })
  const find = useSetting('auto_find_resources')
  return (
    <>
      <SettingNumber of={minutes} label="Minutes" whole min={30} max={900} />
      <SavedNote of={minutes} />
      <SaveError of={minutes} />
      <SettingToggle of={find} label="Find resources" description="" />
    </>
  )
}

function show() {
  function Page() {
    const [on, setOn] = useState(true)
    return (
      <>
        {on && <WithSettings><Two /></WithSettings>}
        <button onClick={() => setOn(!on)}>{on ? 'Leave' : 'Come back'}</button>
      </>
    )
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><Page /></MemoryRouter>
      <IslandHost />
    </QueryClientProvider>,
  )
  return qc
}

const box = async () => (await screen.findByRole('spinbutton', { name: 'Minutes' })) as HTMLInputElement
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const into = (el: HTMLElement) => act(() => el.focus())
const out = (el: HTMLElement) => act(() => el.blur())
const found = () => screen.getByRole('checkbox', { name: /Find resources/ }) as HTMLInputElement
const flip = async () => {
  const was = found().checked
  fireEvent.click(found())
  await waitFor(() => expect(found().checked).toBe(!was))
}
const sent = () => puts.map((p) => p.settings)

describe('a setting that saves itself', () => {
  it('sends a switch at once, and says Saved', async () => {
    show()
    await box()
    await flip()
    expect(await screen.findByText('Saved')).toBeTruthy()
    expect(sent()).toEqual([{ auto_find_resources: false }])
  })

  it("waits until you've stopped typing a number, and never sends one on its way", async () => {
    show()
    const minutes = await box()
    for (const value of ['4', '45', '450']) type(minutes, value)
    expect(puts).toEqual([])
    await waitFor(() => expect(sent()).toEqual([{ weekly_target_minutes: 450 }]))
    expect(await screen.findByText('Saved')).toBeTruthy()
    // "90" is a number it could take, but not once it's on its way to 9000, which it couldn't.
    for (const value of ['90', '900', '9000']) type(minutes, value)
    await act(() => new Promise((r) => setTimeout(r, SETTLE_MS + 200)))
    expect(puts).toHaveLength(1)
    fireEvent.blur(minutes)
    await waitFor(() => expect(sent()[1]).toEqual({ weekly_target_minutes: 900 })) // the most it can be
  })

  it('never shows the old one again on the way', async () => {
    show()
    const minutes = await box()
    const seen = new Set<string>()
    const watch = setInterval(() => seen.add(minutes.value))
    type(minutes, '450')
    fireEvent.blur(minutes)
    seen.add(minutes.value)
    expect(await screen.findByText('Saved')).toBeTruthy()
    clearInterval(watch)
    expect([...seen]).toEqual(['450'])
  })

  it('saves as you leave the box, or press Enter, and puts back one you cleared', async () => {
    show()
    const minutes = await box()
    into(minutes)
    type(minutes, '60.4')
    fireEvent.keyDown(minutes, { key: 'Enter' })
    await waitFor(() => expect(sent()).toEqual([{ weekly_target_minutes: 60 }]))
    out(minutes)
    into(minutes)
    for (const value of ['600', '60', '6', '']) type(minutes, value)
    out(minutes)
    expect(minutes.value).toBe('60')
    into(minutes)
    for (const value of ['61', '60']) type(minutes, value) // and back again: nothing to save
    out(minutes)
    await act(async () => {})
    expect(puts).toHaveLength(1)
  })

  it('saves one still waiting when you leave the page, or close or reload it', async () => {
    show()
    type(await box(), '450')
    fireEvent.click(screen.getByText('Leave'))
    await waitFor(() => expect(puts).toEqual([{ subject: 'swe', settings: { weekly_target_minutes: 450 }, keepalive: true }]))
    fireEvent.click(screen.getByText('Come back'))
    const minutes = await box()
    await waitFor(() => expect(minutes.value).toBe('450'))
    type(minutes, '500')
    fireEvent(window, new Event('pagehide'))
    expect(puts[1]).toEqual({ subject: 'swe', settings: { weekly_target_minutes: 500 }, keepalive: true }) // before it's gone
  })

  it("keeps two quick changes: another one's answer doesn't take back a number still waiting", async () => {
    show()
    const minutes = await box()
    answers = []
    await flip()
    type(minutes, '450')
    await waitFor(() => expect(answers).toHaveLength(1))
    await act(async () => answers!.pop()!()) // the switch is saved, and the answer has the old number
    expect(minutes.value).toBe('450')
    await flip() // back on, then off again, before the first is answered
    await flip()
    fireEvent.blur(minutes)
    for (let i = 0; i < 3; i++) {
      await waitFor(() => expect(answers).toHaveLength(1))
      await act(async () => answers!.pop()!())
    }
    expect(sent()).toEqual([{ auto_find_resources: false }, { auto_find_resources: true }, { auto_find_resources: false }, { weekly_target_minutes: 450 }])
    expect([found().checked, minutes.value]).toEqual([false, '450'])
  })

  it("says why one wasn't saved, and shows what the app still has", async () => {
    show()
    const minutes = await box()
    broken = true
    type(minutes, '450')
    fireEvent.blur(minutes)
    expect((await screen.findByRole('alert')).textContent).toBe('The disk is full.')
    await waitFor(() => expect(minutes.value).toBe('300'))
    expect(screen.queryByText('Saved')).toBeNull()
    broken = false
    type(minutes, '450')
    expect(screen.queryByRole('alert')).toBeNull() // that was about the last try
    fireEvent.blur(minutes)
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it("says so in a message if you've left by the time it fails", async () => {
    show()
    broken = true
    type(await box(), '450')
    fireEvent.click(screen.getByText('Leave'))
    expect(await screen.findByText('The disk is full.')).toBeTruthy()
  })

  it('saves a change in the subject it was made in, though you go to another at once', async () => {
    const qc = show()
    type(await box(), '450')
    let come = () => {}
    asked = new Promise((done) => (come = done))
    act(() => {
      setCurrentSubject('maths') // as useSwitchSubject does
      void qc.resetQueries()
    })
    await waitFor(() => expect(puts).toEqual([{ subject: 'swe', settings: { weekly_target_minutes: 450 }, keepalive: true }]))
    come() // this one's own settings, asked for before that was sent
    await waitFor(async () => expect((await box()).value).toBe('120'))
    expect(kept).toMatchObject({ swe: { weekly_target_minutes: 450 }, maths: { weekly_target_minutes: 120 } })
  })
})
