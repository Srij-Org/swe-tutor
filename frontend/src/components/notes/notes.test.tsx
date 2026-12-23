// A note in your own words: one you're part way through is there when you come back, a failed save keeps what you typed,
// and its check says plainly whether it's coming, done, or never ran (and asks the server again only while it's coming).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LearnerNote } from '../../api'
import { expectAccessible } from '../../test/axe'
import { fakeServer, json } from '../../test/fakeServer'
import { NoteCard, NoteComposer } from './Notes'

const NOTE: LearnerNote = {
  id: 1, topic_id: 'tool-shell', level: 2, text: '`>` replaces the file', part: '', attempt_id: null, item_id: null, question: '',
  check: { ok: true, comment: '', checked_at: '2026-10-01T10:00:00Z' }, checking: false, archived: false,
  created_at: '2026-10-01T10:00:00Z', updated_at: '2026-10-01T10:00:00Z',
}
const unchecked = (extra: Partial<LearnerNote> = {}): LearnerNote => ({ ...NOTE, check: null, ...extra })

function show(note: LearnerNote) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NoteCard note={note} />
    </QueryClientProvider>,
  )
}
const box = () => screen.getByRole('textbox') as HTMLTextAreaElement

afterEach(() => vi.useRealTimers())

describe('editing a note', () => {
  it("keeps what you typed and says why when it can't be saved", async () => {
    let fails = true
    fakeServer([[/\/notes\/1$/, (body) => (fails ? json({ detail: 'The database is busy.' }, 500) : { ...NOTE, ...body })]])
    show(NOTE)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(box(), { target: { value: '`>` empties the file first' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('The database is busy.')).toBeTruthy()
    expect(box().value).toBe('`>` empties the file first')
    fails = false
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    expect(screen.queryByText('The database is busy.')).toBeNull()
  })

  it('starts from the saved note each time', () => {
    fakeServer()
    show(NOTE)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(box(), { target: { value: 'half a tho' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(box().value).toBe('`>` replaces the file')
  })

  it('keeps an edit you left half done, open as it was, until you save or cancel it', async () => {
    fakeServer([[/\/notes\/1$/, (body) => ({ ...NOTE, ...body })]])
    show(NOTE)
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(box(), { target: { value: 'half a tho' } })
    cleanup()
    show(NOTE)
    expect(box().value).toBe('half a tho')
    fireEvent.change(box(), { target: { value: 'half a thought' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    cleanup()
    show(NOTE)
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(box(), { target: { value: 'no, not that' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    cleanup()
    show(NOTE)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('says a note is archived, and puts it back', async () => {
    const server = fakeServer([[/\/notes\/1$/, (body) => ({ ...NOTE, ...body })]])
    show(NOTE)
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Put it back' }))
    expect(await screen.findByRole('button', { name: 'Archive' })).toBeTruthy()
    expect(server.sent(/\/notes\/1$/)).toEqual([{ archived: true }, { archived: false }])
  })
})

describe('writing a new note', () => {
  const compose = (part: string) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NoteComposer topic={{ id: 'tool-shell', track_id: 'tooling' }} level={2} part={part} title="Add a note" />
      </QueryClientProvider>,
    )

  it("keeps one you left half written, for the part it's about, until it's saved", async () => {
    const server = fakeServer([[/\/notes$/, (body) => ({ ...NOTE, ...body, id: 2 })]])
    compose('Redirects')
    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }))
    expect(document.activeElement).toBe(box())
    fireEvent.change(box(), { target: { value: '`>>` adds to the end' } })
    cleanup()
    compose('Pipes')
    expect(screen.queryByRole('textbox')).toBeNull() // another part's own
    cleanup()
    compose('Redirects')
    expect(box().value).toBe('`>>` adds to the end')
    expect(document.activeElement).not.toBe(box()) // you didn't ask for it just now
    fireEvent.click(screen.getByRole('button', { name: /Save/ }))
    await waitFor(() => expect(server.sent(/\/notes$/)).toMatchObject([{ text: '`>>` adds to the end', part: 'Redirects' }]))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    cleanup()
    compose('Redirects')
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

describe("a note's check", () => {
  it('asks again while the check is coming, and stops once it is in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let answer = unchecked({ checking: true })
    const server = fakeServer([[/\/notes\/1$/, () => answer]])
    show(answer)
    expect(screen.getByText('Checking…')).toBeTruthy()
    await vi.advanceTimersByTimeAsync(2100)
    answer = NOTE
    await vi.advanceTimersByTimeAsync(2100)
    expect(await screen.findByText('Accurate')).toBeTruthy()
    const asked = server.requests.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.requests).toHaveLength(asked)
  })

  it('never asks about a check that never ran: it says so, and checks when you say', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let out: () => unknown = () => json({ detail: 'Your Anthropic account is out of credits.', code: 'billing' }, 402)
    const server = fakeServer([[/\/notes\/1\/check$/, () => out()]])
    show(unchecked())
    expect(screen.getByText('Not checked yet')).toBeTruthy()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.requests).toHaveLength(0)
    await expectAccessible()
    fireEvent.click(screen.getByRole('button', { name: 'Check it' }))
    expect(await screen.findByText('Your Anthropic account is out of credits.')).toBeTruthy()
    out = () => NOTE
    fireEvent.click(screen.getByRole('button', { name: 'Check it' }))
    expect(await screen.findByText('Accurate')).toBeTruthy()
  })
})
