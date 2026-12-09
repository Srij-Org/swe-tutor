// On the phone too: a misread review there can be erased (the route is in the phone's allowlist).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { item, itemStep, result } from '../../test/fixtures'
import type { TutorThread } from '../Tutor'
import { ItemStep } from './ItemStep'

vi.mock('../../mode', () => ({ CLOUD: true }))

const tutor = { thread: 'item:7', messages: [], busy: false, error: null, send: vi.fn(), open: true, setOpen: vi.fn() } as unknown as TutorThread

describe('silly mistake on the phone', () => {
  it('is offered on a missed review and moves on', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      urls.push(url)
      const body = url.endsWith('/answer') ? result(0) : url.endsWith('/slip') ? { slips: 1 } : []
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    const onSlipped = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ItemStep data={itemStep(item('mcq'), 'review')} sessionId={1} tutor={tutor} onAnswered={vi.fn()} onContinue={vi.fn()}
            onDraftChange={vi.fn()} onSlipped={onSlipped} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.keyDown(document.body, { key: 'b' })
    fireEvent.keyDown(document.body, { key: '3' })
    fireEvent.keyDown(document.body, { key: '3' })
    await waitFor(() => expect(urls.some((u) => u.endsWith('/answer'))).toBe(true))
    fireEvent.click(await screen.findByRole('button', { name: 'Silly mistake' }))
    await waitFor(() => expect(onSlipped).toHaveBeenCalled())
  })
})
