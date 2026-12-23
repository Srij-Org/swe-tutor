// Where you are, said the same way everywhere: the header's trail (Map / Databases / Indexes), the tab's title (Indexes –
// Databases – Map – Personal Tutor, so the app's tabs and history entries can be told apart) and ⌘K's recent places. The
// layout gives what the address says (nav.ts `placeAt`); a page about one thing (a topic, an application) adds that
// thing's name once it knows it.
import { useLayoutEffect, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router'
import { placeAt, type Crumb } from './components/nav'

const APP = 'Personal Tutor'

export type Here = {
  /** The page's address, with its query. */
  at: string
  trail: Crumb[]
  /** One of ⌘K's recent places, now that its name is known. */
  recent: boolean
}

let address: { path: string; at: string } | null = null
let own: { name: string; within?: Crumb; up?: string } | null = null
let here: Here = { at: '', trail: [], recent: false }
const listeners = new Set<() => void>()

function say() {
  const place = address && placeAt(address.path)
  const at = address?.at ?? ''
  const trail = [...(place?.trail ?? [])]
  if (own) {
    if (own.up && trail.length) trail.push({ ...trail.pop()!, to: own.up })
    if (own.within) trail.push(own.within)
    trail.push({ to: at, label: own.name })
  }
  here = { at, trail, recent: !!place && !place.passing && (!place.about || !!own) }
  document.title = [...trail.map((step) => step.label).reverse(), APP].join(' – ')
  for (const tell of listeners) tell()
}

/** A layout's part: the page in it is the one at this address. (A session has the window to itself, so it's under nothing.) */
export function useAddress() {
  const { pathname, search } = useLocation()
  useLayoutEffect(() => {
    address = { path: pathname, at: pathname + search }
    say()
  }, [pathname, search])
  useLayoutEffect(
    () => () => {
      address = null
      say()
    },
    [],
  )
}

/** What this page is about, once it's known: the last step of the trail while it's showing. `within` is the step before
 * it, when that isn't in the address (a topic's track); `up` is where the page it's under is found from here. */
export function useTitle(name: string | undefined | null, { within, up }: { within?: Crumb; up?: string } = {}) {
  useLayoutEffect(() => {
    if (!name) return
    const mine = { name, within: within && { to: within.to, label: within.label }, up }
    own = mine
    say()
    return () => {
      if (own !== mine) return
      own = null
      say()
    }
  }, [name, within?.to, within?.label, up])
}

const listen = (tell: () => void) => {
  listeners.add(tell)
  return () => void listeners.delete(tell)
}

export const useHere = () => useSyncExternalStore(listen, () => here)
