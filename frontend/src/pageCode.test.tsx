// Each page's code is a file of its own, fetched before you need it: these are the pages it's fetched for, and when.
import { act, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { createMemoryRouter, Navigate, type RouteObject } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchCode, fetchTheRest, openAt, page } from './pageCode'

let fetched: string[]
let arrive: Record<string, () => void>
let gone: string[]

/** A page whose code comes when `arrive` says, unless it's `gone`. */
const code = (name: string) =>
  page(() => {
    fetched.push(name)
    if (gone.includes(name)) return Promise.reject(new TypeError('Importing a module script failed.'))
    return new Promise<ReactElement>((r) => (arrive[name] = () => r(<h1>{name}</h1>)))
  })

const pages = (): RouteObject[] => [
  { path: '/session/:id', lazy: code('Session') },
  {
    children: [
      { path: '/', lazy: code('Today') },
      { path: '/topic/:id', lazy: code('Topic') },
      { path: '/plan', element: <Navigate to="/plan/rhythm" replace /> },
    ],
  },
]

beforeEach(() => {
  fetched = []
  arrive = {}
  gone = []
})

describe('the code of the page you point at', () => {
  it('is fetched, and no other page’s', () => {
    expect(fetchCode(pages(), '/topic/net-dns?from=map#notes')).toBeInstanceOf(Promise)
    expect(fetched).toEqual(['Topic'])
  })

  it('is nothing to wait for where there’s none', () => {
    expect(fetchCode(pages(), '/plan')).toBeUndefined()
    expect(fetchCode(pages(), '/nowhere')).toBeUndefined()
  })

  it('says nothing if it can’t be had: the page does, once you’re there', async () => {
    gone = ['Topic']
    await expect(fetchCode(pages(), '/topic/net-dns')).resolves.toBeUndefined()
  })
})

describe('the page the app opens at', () => {
  const opened = async (routes: RouteObject[]) => {
    const router = createMemoryRouter(routes, { initialEntries: ['/topic/net-dns'] })
    render(<RouterProvider router={router} />)
    return router
  }

  it('has its code before anything is drawn, so the logo gives way to the whole page', async () => {
    const routes = pages()
    const ready = openAt(routes, '/topic/net-dns')
    arrive.Topic()
    await ready
    await opened(routes)
    expect(screen.getByRole('heading', { name: 'Topic' })).toBeTruthy() // at once, not on a later draw
    expect(fetched).toEqual(['Topic'])
  })

  it('opens without it if it can’t be had, and tries again', async () => {
    const routes = pages()
    gone = ['Topic']
    await openAt(routes, '/topic/net-dns')
    gone = []
    await opened(routes)
    await act(async () => arrive.Topic())
    expect(await screen.findByRole('heading', { name: 'Topic' })).toBeTruthy()
  })
})

describe('the rest of the pages', () => {
  it('follow one after another, past any that can’t be had', async () => {
    gone = ['Today']
    const all = fetchTheRest(pages())
    expect(fetched).toEqual(['Session'])
    arrive.Session()
    await vi.waitFor(() => expect(fetched).toEqual(['Session', 'Today', 'Topic']))
    arrive.Topic()
    await all
  })
})
