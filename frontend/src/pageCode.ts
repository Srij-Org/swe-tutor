// Each page's code is a file of its own. It's fetched as you point at a link to the page or, failing that, as you go
// there, and the page you're on stays up meanwhile. So the app opens with the code of the page you open it at and no
// other, and every page still comes in whole.
import type { ReactElement } from 'react'
import { matchRoutes, type RouteObject } from 'react-router'

/** For a route's `lazy`: the page it shows, once its code is here. */
export const page = (load: () => Promise<ReactElement>) => async () => ({ element: await load() })

function toFetch(routes: RouteObject[], path: string) {
  return (matchRoutes(routes, path) ?? []).flatMap(({ route }) => (typeof route.lazy === 'function' ? [{ route, load: route.lazy }] : []))
}

/** Fetch the code of the page at `path`: a promise while there's any to wait for. If it can't be had, the page says so
 * once you're there (pages/Crashed.tsx). */
export function fetchCode(routes: RouteObject[], path: string): Promise<unknown> | undefined {
  const pages = toFetch(routes, path)
  return pages.length ? Promise.all(pages.map(({ load }) => load())).catch(() => {}) : undefined
}

/** Every page's code, one after another. */
export async function fetchTheRest(routes: RouteObject[]): Promise<void> {
  for (const { lazy, children = [] } of routes) {
    if (typeof lazy === 'function') await lazy().catch(() => {})
    await fetchTheRest(children)
  }
}

/** The code of the page the app opens at, before the router is made of `routes`: it then has nothing to wait for, and
 * the logo (index.html) gives way to the whole page. */
export async function openAt(routes: RouteObject[], path: string): Promise<void> {
  await Promise.all(toFetch(routes, path).map(async ({ route, load }) => Object.assign(route, await load(), { lazy: undefined }))).catch(() => {})
}
