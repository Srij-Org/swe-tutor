// What you'd typed, ticked or opened on a page, still there when you come Back to it. It's kept by the page's place in
// the browser's history, as Layout keeps how far down you were: the same page opened afresh starts afresh.
import { useEffect, useState } from 'react'
import { useLocation } from 'react-router'

const kept = new Map<string, unknown>()

/** `useState` that Back and Forward find again. `name` tells it from the page's others. */
export function useKept<T>(name: string, initial: T) {
  const { pathname, key } = useLocation()
  const slot = `${pathname} ${key} ${name}`
  const [value, setValue] = useState(() => (kept.has(slot) ? (kept.get(slot) as T) : initial))
  useEffect(() => void kept.set(slot, value), [slot, value])
  return [value, setValue] as const
}

/** Forgets it all (between tests, whose pages all open at the same place in the history). */
export const forgetKept = () => kept.clear()
