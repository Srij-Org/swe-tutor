// Every navigation runs as a View Transition where the browser has them and motion is on.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cancelOnInteraction, morphEveryNavigation } from './transitions'

type Router = Parameters<typeof morphEveryNavigation>[0]

function fakeRouter() {
  const navigate = vi.fn(async () => {})
  return { router: morphEveryNavigation({ navigate } as unknown as Router), navigate }
}

afterEach(() => {
  delete (document as unknown as { startViewTransition?: unknown }).startViewTransition
  document.documentElement.removeAttribute('data-calm')
  document.body.innerHTML = ''
})

describe('page morphs', () => {
  it('just navigates where the browser has no View Transitions', async () => {
    const { router, navigate } = fakeRouter()
    await router.navigate('/map')
    expect(navigate).toHaveBeenCalledWith('/map', undefined)
  })

  it('asks for a transition where the browser has them', async () => {
    ;(document as unknown as { startViewTransition: unknown }).startViewTransition = () => {}
    const { router, navigate } = fakeRouter()
    await router.navigate('/topic/net-dns')
    expect(navigate).toHaveBeenCalledWith('/topic/net-dns', { viewTransition: true })
  })

  it("doesn't morph with Fewer animations on", async () => {
    ;(document as unknown as { startViewTransition: unknown }).startViewTransition = () => {}
    document.documentElement.setAttribute('data-calm', '')
    const { router, navigate } = fakeRouter()
    await router.navigate('/progress', { replace: true })
    expect(navigate).toHaveBeenCalledWith('/progress', { replace: true })
  })

  it("doesn't animate a navigation you started from the keyboard", async () => {
    ;(document as unknown as { startViewTransition: unknown }).startViewTransition = () => {}
    const { router, navigate } = fakeRouter()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    await router.navigate('/stats')
    expect(navigate).toHaveBeenCalledWith('/stats', undefined)
    window.dispatchEvent(new MouseEvent('pointerdown'))
    await router.navigate('/stats')
    expect(navigate).toHaveBeenLastCalledWith('/stats', { viewTransition: true })
  })

  it('finishes a transition at once when you click or press a key during it', async () => {
    const skipTransition = vi.fn()
    ;(document as unknown as { startViewTransition: unknown }).startViewTransition = () => ({
      skipTransition,
      finished: new Promise(() => {}),
    })
    cancelOnInteraction()
    document.startViewTransition(() => {})
    expect(skipTransition).not.toHaveBeenCalled()
    document.dispatchEvent(new MouseEvent('pointerdown'))
    expect(skipTransition).toHaveBeenCalledTimes(1)
  })
})
