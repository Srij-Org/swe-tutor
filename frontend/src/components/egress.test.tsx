// The shared database's free allowance: the Settings card, its notices, and pages asking less often
// in saver mode.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Egress, StatusData } from '../api'
import { expectAccessible } from '../test/axe'
import { day, gb, pollEvery } from './egress'
import { EgressCard } from './EgressCard'
import { warnings } from './warnings'

const EGRESS: Egress = {
  used_bytes: 420_000_000, quota_bytes: 5_000_000_000, share: 0.084, saver: false, urgent: false, exceeded: false,
  computer: 400_000_000, phone: 20_000_000, since: '2026-12-18T09:00:00+00:00', reading_bytes: 0, read_at: null,
  cycle_day: 2, resets_on: '2027-01-02',
}
const SAVER: Egress = { ...EGRESS, used_bytes: 4_100_000_000, share: 0.82, saver: true }
const STATUS: StatusData = {
  api_key: true, vault_dir: '', vault_name: '', vault_exists: true, vault_error: null, onboarded: true,
  budget: { spent: 0, budget: 20, warn: false, exceeded: false },
}

let posts: { url: string; body: unknown }[]
beforeEach(() => {
  posts = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    posts.push({ url, body: JSON.parse(String(init?.body)) })
    return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
  }))
})
const show = (egress: Egress) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EgressCard egress={egress} />
    </QueryClientProvider>,
  )

describe('the shared database card', () => {
  it('says how much is used and when it resets', async () => {
    const { container } = show(EGRESS)
    expect(screen.getByText(/About 0.42 GB of 5 GB used. Resets on 2 January/)).toBeTruthy()
    expect(screen.getByText(/What the app has read since 18 December/)).toBeTruthy()
    expect(screen.queryByText('saver mode')).toBeNull()
    await expectAccessible(container)
  })

  it('explains saver mode', () => {
    show(SAVER)
    expect(screen.getByText('saver mode')).toBeTruthy()
    expect(screen.getByText(/Studying works as usual/)).toBeTruthy()
  })

  it("takes Supabase's own figure", async () => {
    show(EGRESS)
    const update = screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement
    expect(update.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Egress used (GB)'), { target: { value: '13.28' } })
    fireEvent.click(update)
    await waitFor(() => expect(posts).toEqual([{ url: '/api/settings/egress', body: { used_gb: 13.28, cycle_day: 2 } }]))
  })
})

describe('saver mode', () => {
  it('asks less often, and only then', () => {
    expect([pollEvery('status', STATUS), pollEvery('phone-status', undefined), pollEvery('pulse', STATUS)]).toEqual([60_000, 120_000, 300_000])
    const saver = { ...STATUS, egress: SAVER }
    expect([pollEvery('status', saver), pollEvery('phone-status', saver), pollEvery('pulse', saver)]).toEqual([300_000, 300_000, 1_800_000])
  })

  it('is said once it starts, and more strongly near the limit', () => {
    expect(warnings({ ...STATUS, egress: EGRESS })).toEqual([])
    expect(warnings({ ...STATUS, egress: SAVER })).toEqual([{ text: 'Shared database saver mode: 4.1 GB of 5 GB used', tone: 'warn', to: '/settings/about' }])
    expect(warnings({ ...STATUS, egress: { ...SAVER, urgent: true } })[0].tone).toBe('bad')
    expect(warnings({ ...STATUS, egress: { ...SAVER, urgent: true, exceeded: true } })[0].text).toMatch(/used up.*Resets 2 January/)
  })

  it('writes amounts plainly', () => {
    expect([gb(450), gb(3_200_000), gb(13_280_000_000), gb(5_000_000_000)]).toEqual(['0 MB', '3.2 MB', '13.28 GB', '5 GB'])
    expect(day('2027-01-02')).toBe('2 January')
  })
})
