// Changing page: the last thing you clicked is where you go, and the page you arrive at rises in with its
// content there, unless you went to it from the keyboard.
import { fireEvent, render, screen } from '@testing-library/react'
import { createBrowserRouter, Link, Outlet, RouterProvider, useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PageIn } from './components/ui'
import { openWhenReady, risesIn } from './transitions'

type Router = Parameters<typeof openWhenReady>[0]

function fakeRouter(prepare?: Parameters<typeof openWhenReady>[1]) {
  const navigate = vi.fn(async () => {})
  return { router: openWhenReady({ navigate } as unknown as Router, prepare), navigate }
}

/** Data that arrives when you say. */
function slowData() {
  let arrive = () => {}
  const data = new Promise<void>((r) => (arrive = r))
  return { data, arrive: () => arrive() }
}

beforeEach(() => window.history.replaceState(null, '', '/'))

describe('changing page', () => {
  it('has the page a link leads to rise in', async () => {
    const Shell = () => (
      <PageIn key={useLocation().pathname}>
        <Outlet />
      </PageIn>
    )
    const router = createBrowserRouter([
      { element: <Shell />, children: [{ path: '/plan', element: <h1>Plan</h1> }, { path: '*', element: <Link to="/plan">Go</Link> }] },
    ])
    render(<RouterProvider router={openWhenReady(router)} />)
    const link = await screen.findByRole('link', { name: 'Go' })
    expect(link.parentElement!.className).not.toContain('animate-page-in') // opened with the app
    fireEvent.pointerDown(link)
    fireEvent.click(link)
    expect((await screen.findByRole('heading', { name: 'Plan' })).parentElement!.className).toContain('animate-page-in')
  })

  it("doesn't animate a page you went to from the keyboard", async () => {
    const { router } = fakeRouter()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }))
    await router.navigate('/map')
    expect(risesIn()).toBe(false)
    window.dispatchEvent(new MouseEvent('pointerdown'))
    await router.navigate('/plan')
    expect(risesIn()).toBe(true)
  })

  it('goes where you clicked last, whichever page is ready first', async () => {
    const slow = slowData()
    const { router, navigate } = fakeRouter((path) => (path === '/slow' ? slow.data : undefined))
    const first = router.navigate('/slow')
    await router.navigate('/quick')
    slow.arrive()
    await first
    expect(navigate.mock.calls).toEqual([['/quick', undefined]])
  })

  it('drops a click still waiting for its page when you press Back', async () => {
    const slow = slowData()
    const { router, navigate } = fakeRouter(() => slow.data)
    const waiting = router.navigate('/slow')
    window.dispatchEvent(new PopStateEvent('popstate'))
    slow.arrive()
    await waiting
    expect(navigate).not.toHaveBeenCalled()
  })

  it("doesn't wait when only the page's own query changes (a tab, a region)", async () => {
    const prepare = vi.fn(() => new Promise<void>(() => {}))
    const { router, navigate } = fakeRouter(prepare)
    window.history.replaceState(null, '', '/codebases/tinyshop')
    await router.navigate('?tab=learn', { replace: true })
    await router.navigate({ pathname: '/codebases/tinyshop', search: '?tab=risks' })
    expect(navigate.mock.calls).toEqual([['?tab=learn', { replace: true }], [{ pathname: '/codebases/tinyshop', search: '?tab=risks' }, undefined]])
    expect(prepare).not.toHaveBeenCalled()
  })
})
