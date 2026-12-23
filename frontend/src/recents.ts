// The places you've been lately, which ⌘K starts with. Kept on this device, and each subject's its own.
import { useEffect } from 'react'
import { currentSubject } from './subjectStore'
import { useHere, type Here } from './title'

export type Recent = {
  /** Its address, as you left it (a tab, a region of the Map). */
  at: string
  name: string
  /** The pages it's under, as its hint. */
  under: string
}

const KEPT = 12 // more than ⌘K shows: one is the page you're on, and a topic can be gone
const key = () => `tutor.recent:${currentSubject() ?? ''}`
const page = (at: string) => at.split('?')[0]

/** The latest first, leaving out the page you're on. */
export function recentPlaces(on: string): Recent[] {
  return read().filter((r) => page(r.at) !== on)
}

function read(): Recent[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key()) ?? '[]')
    return Array.isArray(kept) ? kept : []
  } catch {
    return []
  }
}

function keep({ at, trail }: Here) {
  const place: Recent = { at, name: trail.at(-1)!.label, under: trail.slice(0, -1).map((step) => step.label).join(' / ') }
  try {
    localStorage.setItem(key(), JSON.stringify([place, ...recentPlaces(page(at))].slice(0, KEPT)))
  } catch {
    // private mode: ⌘K starts with its actions, as on a new device
  }
}

/** The layout's part: a place is kept as you open it, once its name is known. */
export function useRecents() {
  const here = useHere()
  useEffect(() => {
    if (here.recent) keep(here)
  }, [here])
}
