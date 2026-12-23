// After a rebuild (an update, `make build`) with a window open, the window goes on with the build it has: the files
// of the last ones stay for a while (keepOldFiles.ts). The next page you go to is then loaded from the server, the
// moment when nothing is lost: what you'd half written is kept (drafts.ts), and a page's own state goes anyway.
import type { QueryClient } from '@tanstack/react-query'
import { createPath, type createBrowserRouter } from 'react-router'
import type { StatusData } from './api'

type Router = ReturnType<typeof createBrowserRouter>

/** The files this window's page asked for, which name its build; the server names the one it serves the same way
 * (api/meta.py served_build). Empty in development, where nothing is built. */
export const thisBuild = () =>
  [...document.head.querySelectorAll('[src^="/assets/"], [href^="/assets/"]')].map((el) => el.getAttribute('src') ?? el.getAttribute('href')).join(' ')
const BUILD = thisBuild() // before anything loaded later adds to the page

const loadPage = (to: string, replace: boolean) => (replace ? window.location.replace(to) : window.location.assign(to))

/** Changing page is a full load once another build is being served, unless something is still being saved. (Back and
 * Forward are the browser's own, and return to a page as it was.) */
export function freshAfterUpdate(router: Router, qc: QueryClient, load = loadPage, mine = BUILD): Router {
  const navigate = router.navigate.bind(router)
  router.navigate = ((to: Parameters<Router['navigate']>[0], opts?: Parameters<Router['navigate']>[1]) => {
    const path = typeof to === 'string' ? to : typeof to === 'object' && to ? createPath(to) : ''
    const elsewhere = path.startsWith('/') && path.split(/[?#]/)[0] !== window.location.pathname
    const served = qc.getQueryData<StatusData>(['status'])?.build
    if (!elsewhere || !mine || !served || served === mine || qc.isMutating()) return navigate(to as never, opts)
    load(path, !!opts?.replace)
    return Promise.resolve()
  }) as Router['navigate']
  return router
}
