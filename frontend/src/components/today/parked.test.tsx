// Topics a session parked for you, on Today: says how many and why, and each can be picked up again.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { expectAccessible } from '../../test/axe'
import { ParkedLine } from './ParkedLine'

let puts: { url: string; body: unknown }[]
let fails: boolean

beforeEach(() => {
  puts = []
  fails = false
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') puts.push({ url, body: JSON.parse(String(init.body)) })
    return new Response(JSON.stringify(fails ? { detail: 'Topic not found' } : {}), { status: fails ? 404 : 200, headers: { 'Content-Type': 'application/json' } })
  }))
})

const show = (parked: { topic_id: string; name: string }[]) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><ParkedLine parked={parked} /></MemoryRouter>
    </QueryClientProvider>,
  )

describe('topics parked for you', () => {
  it('says how many and why, and picks one up again', async () => {
    show([{ topic_id: 'net-tcp-udp', name: 'TCP and UDP' }, { topic_id: 'tool-editor', name: 'Your editor' }])
    expect(screen.getByText(/2 topics parked for you/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'TCP and UDP', hidden: true }).getAttribute('href')).toBe('/topic/net-tcp-udp')
    fireEvent.click(screen.getByRole('button', { name: 'Pick up again: Your editor', hidden: true }))
    await waitFor(() => expect(puts).toEqual([{ url: '/api/topics/tool-editor/park', body: { on: false } }]))
    await expectAccessible()
  })

  it('says why when picking one up fails, and nothing at all with none parked', async () => {
    fails = true
    show([{ topic_id: 'net-tcp-udp', name: 'TCP and UDP' }])
    expect(screen.getByText(/1 topic parked for you/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Pick up again: TCP and UDP', hidden: true }))
    expect(await screen.findByText(/Topic not found/)).toBeTruthy()
    cleanup()
    show([])
    expect(document.body.textContent).toBe('')
  })
})
