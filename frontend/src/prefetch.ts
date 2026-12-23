// A page's data is fetched when you point at a link to it (or focus it, or touch it on the phone),
// so by the time you click, the page can fade in with its content instead of a skeleton. The same
// fetch runs before each navigation (transitions.ts waits briefly for it).
import { api } from './api'
import { CLOUD } from './mode'
import { queryClient } from './queryClient'

type Fetch = [queryKey: unknown[], path: string]

const graph: Fetch = [['graph'], '/graph']
const status: Fetch = [['status'], '/status']
const settings: Fetch = [['settings'], '/settings']

/** What each page loads first: the same query keys the pages use. Sessions are left out (asking
 * for the current step has effects: it starts the clock on a question). All of these only read, but the phone's Today,
 * which has its reviews written too: there, touching a link to it is opening it. */
const PAGES: [RegExp, (m: RegExpExecArray) => Fetch[]][] = [
  [/^\/$/, () => (CLOUD ? [[['pocket-today'], '/pocket/today']] : [[['today'], '/today'], graph, [['progress'], '/progress']])],
  [/^\/(map|topics)$/, () => [graph]],
  [/^\/topic\/([^/?#]+)$/, (m) => [[['topic', m[1]], `/topics/${m[1]}`]]],
  [/^\/practice\/library$/, () => [[['resources'], '/resources']]],
  [/^\/practice\/leetcode$/, () => [[['leetcode'], '/leetcode']]],
  [/^\/practice\/projects$/, () => [[['projects'], '/projects'], [['projects', 'path'], '/projects/path'], [['progression'], '/progression']]],
  [/^\/practice\/codebases$/, () => [[['codebases'], '/codebases']]],
  [/^\/practice\/labs$/, () => [[['labs'], '/labs']]],
  [/^\/study$/, () => [graph, [['custom-picks'], '/sessions/custom/picks']]],
  [/^\/progress$/, () => [[['progress'], '/progress']]],
  [/^\/(stats|progress\/memory)$/, () => [[['stats'], '/stats']]],
  [/^\/plan\/goals$/, () => [[['goals'], '/goals']]],
  [/^\/plan\/depth$/, () => [settings, graph, [['open-topics'], '/open-topics']]],
  [/^\/plan\/research$/, () => [graph, [['added-topics'], '/curriculum/added']]],
  [/^\/plan\/(about-you|shelved)$/, () => [settings, graph]],
  [/^\/plan\/rhythm$/, () => [settings]],
  [/^\/settings\/spending$/, () => [settings, status, [['stats'], '/stats']]],
  [/^\/settings\/\w+$/, () => [settings, status]],
  [/^\/interviews$/, () => [[['interviews'], '/interviews']]],
  [/^\/interviews\/practice$/, () => [[['interviews'], '/interviews'], [['interviews', 'ladder'], '/interviews/ladder'], [['interviews', 'own'], '/interviews/own']]],
  [/^\/interviews\/cv$/, () => [[['interviews'], '/interviews'], [['interviews', 'cv'], '/interviews/cv']]],
  [/^\/interviews\/(\d+)$/, (m) => [[['interview', m[1]], `/interviews/${m[1]}`]]],
  [/^\/codebases\/([\w-]+)$/, (m) => [[['codebase', m[1]], `/codebases/${m[1]}`]]],
  [/^\/more$/, () => [status, settings]],
]

// Fetched in the last few seconds: pointing again doesn't fetch again.
const FRESH_MS = 10_000

/** Fetch what the page at `path` shows first. A promise while anything is being fetched. */
export function prefetchPage(path: string): Promise<unknown> | undefined {
  const clean = path.split(/[?#]/)[0]
  for (const [pattern, fetches] of PAGES) {
    const m = pattern.exec(clean)
    if (!m) continue
    return Promise.all(
      fetches(m).map(([queryKey, url]) =>
        queryClient.prefetchQuery({ queryKey, queryFn: () => api.get(url), staleTime: FRESH_MS }),
      ),
    )
  }
  return undefined
}

// Pointing at a link this long counts as meaning it (sweeping the pointer across the rail doesn't).
const INTENT_MS = 60

function internalPath(target: EventTarget | null): string | null {
  const a = target instanceof Element ? target.closest('a[href]') : null
  const href = a?.getAttribute('href')
  return href && href.startsWith('/') && !href.startsWith('//') ? href : null
}

/** Listen for the pointer resting on (or focus reaching, or a finger touching) a link in the app. */
export function prefetchOnIntent(): () => void {
  let timer = 0
  const over = (e: Event) => {
    const path = internalPath(e.target)
    window.clearTimeout(timer)
    if (path) timer = window.setTimeout(() => prefetchPage(path), INTENT_MS)
  }
  const now = (e: Event) => {
    const path = internalPath(e.target)
    if (path) prefetchPage(path)
  }
  document.addEventListener('pointerover', over, { passive: true })
  document.addEventListener('focusin', now)
  document.addEventListener('touchstart', now, { passive: true })
  return () => {
    window.clearTimeout(timer)
    document.removeEventListener('pointerover', over)
    document.removeEventListener('focusin', now)
    document.removeEventListener('touchstart', now)
  }
}
