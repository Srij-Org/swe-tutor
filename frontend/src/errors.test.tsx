// Failures are never silent and never a blank window: an action that fails says so (as an island
// message, unless it draws the error beside its button), a page that throws shows the crash page,
// and what's said is a sentence, not a status line or JSON.
import { QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { lazy } from 'react'
import { createMemoryRouter, createRoutesFromElements, MemoryRouter, Outlet, Route, Routes } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError, errorText } from './api'
import { IslandHost } from './components/Island'
import { OnDemand } from './components/OnDemand'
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

  it('offers the way to the fix, without loading the app again, and to try again', async () => {
    const again = vi.fn()
    render(
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<ErrorBox error={new ApiError('No API key yet.', 400, 'no_api_key')} onRetry={again} />} />
          <Route path="/settings/claude" element={<p>Settings page</p>} />
        </Routes>
      </MemoryRouter>,
    )
    expect(screen.getByRole('alert').textContent).toContain('No API key yet.')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(again).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('link', { name: /Add your API key in Settings/ }))
    expect(screen.getByText('Settings page')).toBeTruthy()
  })

  it('offers the way to the budget when that is what stopped it', () => {
    render(<ErrorBox error={new ApiError('Monthly budget of $40 reached.', 402, 'budget')} />, { wrapper: MemoryRouter })
    expect(screen.getByRole('link', { name: 'Change your budget in Settings' }).getAttribute('href')).toBe('/settings/spending')
  })
})

describe('a part whose code loads when it’s needed', () => {
  it.each([
    'Failed to fetch dynamically imported module: http://127.0.0.1:8765/assets/CodeEditor-abc.js', // Chrome
    'error loading dynamically imported module: http://127.0.0.1:8765/assets/CodeEditor-abc.js', // Firefox
    'Importing a module script failed.', // Safari
    'Unable to preload CSS for /assets/CodeEditor-abc.css', // Vite
  ])('says only that it didn’t load, and the page round it stays: %s', async (message) => {
    vi.spyOn(console, 'error').mockImplementation(() => {}) // React logs what the part threw
    const Editor = lazy(() => Promise.reject(new TypeError(message)))
    render(
      <>
        <p>The question</p>
        <OnDemand waiting={<p>Loading the editor</p>}>
          <Editor />
        </OnDemand>
      </>,
    )
    expect(screen.getByText('Loading the editor')).toBeTruthy()
    expect((await screen.findByRole('alert')).textContent).toMatch(/This part didn't load.*updated/)
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
    expect(screen.getByText('The question')).toBeTruthy()
  })
})

describe('a page whose code can’t be had', () => {
  const reload = vi.fn()
  const goThere = async () => {
    const gone = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:8765/assets/MapPage-abc.js'))
    const router = createMemoryRouter(
      createRoutesFromElements(
        <Route errorElement={<CrashedPage reload={reload} />}>
          <Route path="/" element={<p>Today</p>} />
          <Route path="/map" lazy={gone} />
        </Route>,
      ),
    )
    render(<RouterProvider router={router} />)
    await act(() => router.navigate('/map'))
    expect(router.state.location.pathname).toBe('/map') // what a reload opens
  }
  beforeEach(() => {
    reload.mockClear()
    sessionStorage.clear()
  })

  it('comes with the new version, which loads by itself; but once, in case that isn’t what it needs', async () => {
    await goThere()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('heading')).toBeNull()
    cleanup()
    await goThere()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('heading', { name: "This page didn't load" })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('waits for your connection when that’s what has gone', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await goThere()
    expect(reload).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: "This page didn't load" })).toBeTruthy()
    expect(screen.getByText(/Check your connection/)).toBeTruthy()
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
