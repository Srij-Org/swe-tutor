// After a rebuild, a window that was open goes on until you next change page: then it's loaded from the server.
import { QueryClient } from '@tanstack/react-query'
import type { createBrowserRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { freshAfterUpdate, thisBuild } from './build'

type Router = ReturnType<typeof createBrowserRouter>
let qc: QueryClient
let navigate: Mock<() => Promise<void>>
let load: Mock<(to: string, replace: boolean) => void>

const serving = (build: string | null) => qc.setQueryData(['status'], { build })

beforeEach(() => {
  document.head.innerHTML = '<script type="module" src="/assets/index-a.js"></script><link rel="stylesheet" href="/assets/index-a.css"><link rel="icon" href="/favicon.svg">'
  window.history.replaceState(null, '', '/topic/x')
  qc = new QueryClient()
  navigate = vi.fn(async () => {})
  load = vi.fn()
})
afterEach(() => (document.head.innerHTML = ''))

const router = () => freshAfterUpdate({ navigate } as unknown as Router, qc, load, thisBuild())

describe('changing page', () => {
  it('is an ordinary one while this window is on the build being served, or it isn’t known', async () => {
    const r = router()
    await r.navigate('/plan')
    serving('/assets/index-a.js /assets/index-a.css')
    await r.navigate('/plan')
    serving(null)
    await r.navigate('/plan')
    expect(navigate).toHaveBeenCalledTimes(3)
    expect(load).not.toHaveBeenCalled()
  })

  it('loads the app again once another build is being served', async () => {
    const r = router()
    serving('/assets/index-b.js /assets/index-a.css')
    await r.navigate('/settings#subjects')
    await r.navigate({ pathname: '/map', search: '?track=maths' }, { replace: true })
    expect(load.mock.calls).toEqual([['/settings#subjects', false], ['/map?track=maths', true]])
    expect(navigate).not.toHaveBeenCalled()
  })

  it('waits for another moment on the same page, going back, and while something is being saved', async () => {
    const r = router()
    serving('/assets/index-b.js /assets/index-b.css')
    await r.navigate('?tab=learn')
    await r.navigate('/topic/x#notes')
    await r.navigate(-1)
    let saved = () => {}
    const saving = qc.getMutationCache().build(qc, { mutationFn: () => new Promise<void>((done) => (saved = done)) }).execute(undefined)
    await r.navigate('/plan')
    expect(navigate).toHaveBeenCalledTimes(4)
    expect(load).not.toHaveBeenCalled()
    saved()
    await saving
    await r.navigate('/plan')
    expect(load).toHaveBeenCalledOnce()
  })

  it('is always an ordinary one in development, where nothing is built', async () => {
    document.head.innerHTML = '<script type="module" src="/src/main.tsx"></script>'
    const r = router()
    serving('/assets/index-b.js')
    await r.navigate('/plan')
    expect(load).not.toHaveBeenCalled()
  })
})
