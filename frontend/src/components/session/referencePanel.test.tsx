// An open-book question: its reference card is shown beside (or, narrow, above) the answer, can be
// folded away on a narrow screen, and reading it is not a hint.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { ItemPayload } from '../../api'
import { fakeServer } from '../../test/fakeServer'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { ItemStep } from './ItemStep'

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: true, setOpen: vi.fn() } as unknown as TutorThread

const CARD = '`tar` flags: `-c` create, `-x` extract, `-z` gzip, `-f FILE` the archive.'

function show(it: ItemPayload) {
  const onAnswered = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ItemStep data={itemStep(it)} sessionId={1} tutor={tutor} onAnswered={onAnswered} onContinue={vi.fn()} onDraftChange={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onAnswered }
}

describe('an open-book question', () => {
  it('shows the chip and the card, open from the start', () => {
    fakeServer()
    show(item('short', { reference: CARD }))
    expect(screen.getByText('Open book')).toBeTruthy()
    const panel = screen.getByRole('region', { name: 'Reference' })
    expect(panel.textContent).toContain('extract')
  })

  it('folds away and back on a narrow screen', () => {
    fakeServer()
    show(item('short', { reference: CARD }))
    const toggle = screen.getByRole('button', { name: 'Hide' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(toggle)
    expect(screen.queryByText(/extract/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Show' }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText(/extract/)).toBeTruthy()
  })

  it('stays open beside the answer on a wide screen, with nothing to fold', () => {
    fakeServer()
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList,
    )
    show(item('short', { reference: CARD }))
    expect(screen.getByText(/extract/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Hide' })).toBeNull()
  })

  it('reading the card is not a hint: the answer goes with hints_used 0', async () => {
    const server = fakeServer([[/\/answer$/, () => result(1.0)]])
    const { onAnswered } = show(item('short', { reference: CARD }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tar -xzf backup.tar.gz' } })
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    fireEvent.click(screen.getByRole('button', { name: /Fairly sure/ }))
    await waitFor(() => expect(onAnswered).toHaveBeenCalled())
    expect(server.sent(/\/answer$/)[0]).toMatchObject({ hints_used: 0, confidence: 3 })
  })

  it('a question without a card has neither', () => {
    fakeServer()
    show(item('short'))
    expect(screen.queryByText('Open book')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Reference' })).toBeNull()
  })
})
