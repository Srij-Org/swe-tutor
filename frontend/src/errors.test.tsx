// Failures are never silent and never a blank window: an action that fails says so (as an island
// message, unless it draws the error beside its button), a page that throws shows the crash page,
// and what's said is a sentence, not a status line or JSON.
import { QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createMemoryRouter, createRoutesFromElements, Outlet, Route } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, errorText } from './api'
import { IslandHost } from './components/Island'
import { ErrorBox } from './components/ui'
import { CrashedPage } from './pages/Crashed'
import { queryClient } from './queryClient'
import { fakeServer, json } from './test/fakeServer'

afterEach(() => queryClient.clear())

function Action({ inline }: { inline?: boolean }) {
  const m = useMutation({ meta: { inline }, mutationFn: () => api.post('/topics/x/focus') })
  return (
    <button type="button" onClick={() => m.mutate()}>
      Focus
    </button>
  )
}

const page = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={queryClient}>
      {ui}
      <IslandHost />
    </QueryClientProvider>,
  )

describe('a failed action', () => {
  it('says so as an island message', async () => {
    fakeServer([[/\/topics\/x\/focus$/, () => json({ detail: 'That topic is locked.' }, 409)]])
    page(<Action />)
    fireEvent.click(screen.getByRole('button', { name: 'Focus' }))
    expect((await screen.findByRole('alert')).textContent).toContain('That topic is locked.')
  })

  it('stays quiet when the action draws its own error', async () => {
    fakeServer([[/\/topics\/x\/focus$/, () => json({ detail: 'That topic is locked.' }, 409)]])
    page(<Action inline />)
    fireEvent.click(screen.getByRole('button', { name: 'Focus' }))
    await waitFor(() => expect(queryClient.getMutationCache().getAll()[0]?.state.status).toBe('error'))
    expect(screen.queryByText('That topic is locked.')).toBeNull()
  })
})

describe('what an error says', () => {
  it('is the first problem of a validation list, not JSON', async () => {
    fakeServer([[/\/settings$/, () => json({ detail: [{ loc: ['body', 'monthly_budget'], msg: 'Input should be greater than 0' }] }, 422)]])
    const e = await api.put('/settings', {}).catch((x) => x)
    expect(errorText(e)).toBe('monthly_budget: Input should be greater than 0')
  })

  it('is plain words when the app can’t be reached', () => {
    expect(errorText(new TypeError('Failed to fetch'))).toMatch(/Can't reach Personal Tutor/)
  })

  it('offers the way to the fix, and to try again', async () => {
    const again = vi.fn()
    render(<ErrorBox error={new ApiError('No API key yet.', 400, 'no_api_key')} onRetry={again} />)
    expect(screen.getByRole('alert').textContent).toContain('No API key yet.')
    expect(screen.getByRole('link', { name: /Add your API key in Settings/ }).getAttribute('href')).toBe('/settings')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(again).toHaveBeenCalled()
  })
})

describe('a page that throws', () => {
  it('shows the crash page inside the layout, which stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}) // React logs the throw
    const Broken = () => {
      throw new Error('undefined is not a function')
    }
    const Shell = () => (
      <>
        <header>top frame</header>
        <Outlet />
      </>
    )
    const router = createMemoryRouter(
      createRoutesFromElements(
        <Route element={<Shell />}>
          <Route errorElement={<CrashedPage />}>
            <Route path="/" element={<Broken />} />
          </Route>
        </Route>,
      ),
    )
    await act(async () => {
      render(<RouterProvider router={router} />)
    })
    expect(screen.getByText('top frame')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'This page stopped working' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Back to Today' }).getAttribute('href')).toBe('/')
  })
})
