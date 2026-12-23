// Where you are, said the same way by the tab's title and the header's trail: the page's place in the app, then what it's
// about once that's known.
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { Trail } from './components/Trail'
import { useAddress, useTitle } from './title'

type About = { name?: string; within?: { to: string; label: string }; up?: string }
function Page({ name, ...where }: About) {
  useTitle(name, where)
  return null
}
function App({ about }: { about?: About }) {
  useAddress()
  return (
    <>
      <Trail />
      {about && <Page {...about} />}
    </>
  )
}
function open(at: string, about?: About) {
  const app = (now?: About) => <MemoryRouter initialEntries={[at]}><App about={now} /></MemoryRouter>
  const { rerender } = render(app(about))
  return (now?: About) => rerender(app(now))
}

const trail = () => within(screen.getByRole('navigation', { name: 'Where you are' }))
const steps = () => trail().getAllByRole('listitem').map((li) => li.textContent!.replace(/^\//, ''))

describe('where you are', () => {
  it("is the page and what it's under, each step but the last a way back up", () => {
    open('/practice/leetcode')
    expect(document.title).toBe('LeetCode – Practice – Personal Tutor')
    expect(steps()).toEqual(['Practice', 'LeetCode'])
    expect(trail().getByRole('link', { name: 'Practice' }).getAttribute('href')).toBe('/practice/library')
    expect(trail().queryByRole('link', { name: 'LeetCode' })).toBeNull()
    expect(trail().getByText('LeetCode').getAttribute('aria-current')).toBe('page')
  })

  it('ends in what the page is about, once that is known and while it is showing', () => {
    const databases = { to: '/map?track=databases', label: 'Databases' }
    const now = open('/topic/db-indexes', {})
    expect(document.title).toBe('Map – Personal Tutor')
    now({ name: 'Indexes', within: databases })
    expect(document.title).toBe('Indexes – Databases – Map – Personal Tutor')
    expect(steps()).toEqual(['Map', 'Databases', 'Indexes'])
    expect(trail().getByRole('link', { name: 'Databases' }).getAttribute('href')).toBe('/map?track=databases')
    now({ name: 'Joins', within: databases })
    expect(document.title).toBe('Joins – Databases – Map – Personal Tutor')
    now()
    expect(document.title).toBe('Map – Personal Tutor')
  })

  it('goes back up to the page as you had it, where it says how', () => {
    open('/map?view=graph&track=databases', { name: 'Databases', up: '/map?view=graph' })
    expect(steps()).toEqual(['Map', 'Databases'])
    expect(trail().getByRole('link', { name: 'Map' }).getAttribute('href')).toBe('/map?view=graph')
  })

  it("is what the page calls itself at an address the app doesn't have, and in a session, which has no trail", () => {
    open('/no-such-page', { name: 'Page not found' })
    expect(document.title).toBe('Page not found – Personal Tutor')
    expect(steps()).toEqual(['Page not found'])
    render(<Page name="Indexes: session" />)
    expect(document.title).toBe('Indexes: session – Personal Tutor')
  })
})
