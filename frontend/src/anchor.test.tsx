// An address that ends in #something opens the page at that part of it: once, so Back finds your place.
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { expect, it, vi } from 'vitest'
import { useAnchor } from './anchor'

const arrived = vi.fn()

function Part({ id }: { id: string }) {
  useAnchor(id, { onArrive: () => arrived(id) })
  return <p id={id}>{id}</p>
}
/** What a page has above the part: it takes its room once it's loaded. */
let load: (text: string) => void
function Above() {
  const { data } = useQuery({ queryKey: ['above'], queryFn: () => new Promise<string>((done) => (load = done)) })
  return data ? <p>{data}</p> : null
}
function Slow() {
  return (
    <>
      <Above />
      <Part id="below" />
    </>
  )
}
function Back() {
  const navigate = useNavigate()
  return <button onClick={() => navigate(-1)}>Back</button>
}
function Page() {
  return (
    <>
      <Part id="one" />
      <Part id="two" />
      <Link to="#two">To two</Link>
      <Link to="#one">To one</Link>
      <Link to="/other">Away</Link>
      <Back />
    </>
  )
}

function show(at: string) {
  const went: string[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    went.push(this.id)
  })
  arrived.mockClear()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/" element={<Page />} />
          <Route path="/slow" element={<Slow />} />
          <Route path="/other" element={<Back />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return went
}
const aMoment = () => new Promise((done) => setTimeout(done, 100))

it('scrolls to the part it names, and tells it', async () => {
  const went = show('/#two')
  await aMoment()
  expect(new Set(went)).toEqual(new Set(['two']))
  expect(arrived.mock.calls).toEqual([['two']])
})

it('does so again when you ask again, and not when you come Back', async () => {
  const went = show('/')
  fireEvent.click(screen.getByText('To two'))
  await waitFor(() => expect(arrived.mock.calls).toEqual([['two']]))
  fireEvent.click(screen.getByText('To two')) // you'd scrolled away
  await waitFor(() => expect(arrived.mock.calls).toEqual([['two'], ['two']]))
  fireEvent.click(screen.getByText('To one'))
  await waitFor(() => expect(arrived.mock.calls).toEqual([['two'], ['two'], ['one']]))
  fireEvent.click(screen.getByText('Away'))
  await aMoment()
  const before = went.length
  fireEvent.click(screen.getByText('Back')) // you'd read on from there
  expect(screen.getByText('one')).toBeTruthy()
  fireEvent.click(screen.getByText('Back'))
  await aMoment()
  expect(arrived).toHaveBeenCalledTimes(3)
  expect(went).toHaveLength(before)
})

it('stays there while the rest of the page loads, which would push it down', async () => {
  const went = show('/slow#below')
  await aMoment()
  const before = went.length
  expect(before).toBeGreaterThan(0)
  load('A long list')
  await screen.findByText('A long list')
  await waitFor(() => expect(went.length).toBeGreaterThan(before))
  await aMoment()
  const after = went.length
  await aMoment()
  expect(went).toHaveLength(after) // and then it's yours
})

it("leaves the page alone once you've moved it yourself", async () => {
  const went = show('/slow#below')
  await aMoment()
  fireEvent.wheel(window)
  const before = went.length
  load('A long list')
  await screen.findByText('A long list')
  await aMoment()
  expect(went).toHaveLength(before)
})
