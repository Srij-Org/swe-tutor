// The session on the phone: its ⋯ menu closes the ways a menu does.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { fakeServer } from '../test/fakeServer'
import { item, itemStep } from '../test/fixtures'
import { SessionPage } from './Session'

vi.mock('../mode', () => ({ CLOUD: true }))

async function menu() {
  fakeServer([[/\/current$/, () => itemStep(item('mcq'))]])
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/session/1']}>
        <Routes>
          <Route path="/session/:id" element={<SessionPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'More' }))
  expect(screen.getByText('End the session')).toBeTruthy()
}

describe("the phone's ⋯ menu", () => {
  it('closes on a tap anywhere else', async () => {
    await menu()
    fireEvent.pointerDown(screen.getByText('What happens?'))
    expect(screen.queryByText('End the session')).toBeNull()
  })

  it('closes on Esc, and gives the keyboard back to its button', async () => {
    await menu()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByText('End the session')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'More' }))
  })

  it('stays for a tap inside it, and its button closes it', async () => {
    await menu()
    const end = screen.getByText('End the session')
    fireEvent.pointerDown(end)
    fireEvent.click(end)
    expect(screen.getByText('Tap again to end')).toBeTruthy()
    const button = screen.getByRole('button', { name: 'More' })
    fireEvent.pointerDown(button)
    fireEvent.click(button)
    expect(screen.queryByText('Tap again to end')).toBeNull()
  })
})
