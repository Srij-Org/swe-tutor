// The app's settings (Settings and Plan). Each saves itself as you change it, and says so beside it
// (components/Setting.tsx): a switch or a menu at once; a number, a time or a row of picks when you stop (`wait`), leave
// the field or leave the page. Long text is the exception: it waits for a Save button, whose press is the `set`.
import { useQuery, type QueryKey } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type SettingsData } from './api'
import { useSave } from './save'
import { currentSubject, subjectHeader } from './subjectStore'

type Values = SettingsData['settings']
/** A change, and the subject it was made in: some settings are each subject's own, and you may be in another by the time
 * it's sent. */
type Change = { values: Partial<Values>; subject: string | null }

/** How long after the last key or pick something is saved. */
export const SETTLE_MS = 800
/** `affects` for a setting most pages follow (what topics aim at, which tracks are studied). */
export const EVERYTHING: QueryKey[] = [[]]

export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })

const put = async ({ values, subject }: Change) => {
  const answer = await api.put<{ settings: Values }>('/settings', { settings: values }, { headers: subjectHeader(subject), keepalive: true })
  return { ...answer, subject }
}
const inThisSubject = (of: { subject: string | null }) => of.subject === currentSubject()

export type Setting<V> = {
  /** What it's set to, as you've left it. */
  value: V
  set: (value: V) => void
  /** What's typed or picked now can't be saved (half a number, one area too many): nothing is sent until it can. */
  pause: () => void
  /** Save what's waiting now: you've left the field. */
  settle: () => void
  state: 'saving' | 'saved' | undefined
  /** When the last change was sent. */
  at: number
  error: unknown
}

/** One setting, for something on a page whose settings have loaded (`WithSettings`). */
export function useSetting<K extends keyof Values>(name: K, { wait = 0, affects }: {
  wait?: number
  /** Other queries that follow it. */
  affects?: QueryKey[]
} = {}): Setting<Values[K]> {
  const settings = useSettings()
  const { mutate, ...sent } = useSave<SettingsData, Change, Awaited<ReturnType<typeof put>>>({
    key: ['settings'],
    send: put,
    shown: (d, change) => (inThisSubject(change) ? { ...d, settings: { ...d.settings, ...change.values } } : d),
    saved: (d, answer) => (inThisSubject(answer) ? { ...d, settings: answer.settings } : d),
    affects,
  })
  // Changed and not sent yet. It's kept here, not with the rest: another setting's answer from the server would take it
  // back. Also in a ref, for what comes before it's drawn (leaving the field on the last key) or once it's gone.
  const [waiting, setWaiting] = useState<{ value: Values[K] } | null>(null)
  const next = useRef<{ change: Change; ready: boolean } | null>(null)
  const timer = useRef<number>(undefined)

  const settle = useCallback(() => {
    if (!next.current?.ready) return
    window.clearTimeout(timer.current)
    mutate(next.current.change)
    next.current = null
    setWaiting(null)
  }, [mutate])
  const set = (value: Values[K]) => {
    window.clearTimeout(timer.current)
    if (JSON.stringify(value) === JSON.stringify(settings.data?.settings[name])) { // as it already is: nothing to save
      next.current = null
      return setWaiting(null)
    }
    next.current = { change: { values: { [name]: value }, subject: currentSubject() }, ready: true }
    if (!wait) return settle()
    setWaiting({ value })
    timer.current = window.setTimeout(settle, wait)
  }
  const pause = () => {
    window.clearTimeout(timer.current)
    if (next.current) next.current.ready = false
  }
  useEffect(() => {
    // A closing page has no time for more than sending it.
    const closing = () => {
      if (next.current?.ready) void put(next.current.change).catch(() => {})
    }
    window.addEventListener('pagehide', closing)
    return () => {
      window.removeEventListener('pagehide', closing)
      settle()
    }
  }, [settle])

  // Sent, and a moment from being in what every page reads (save.ts): without this the old value would show for a frame.
  const going = sent.isPending && !sent.context ? { value: sent.variables.values[name] as Values[K] } : null
  const mine = waiting ?? going
  return {
    value: mine ? mine.value : (settings.data?.settings[name] as Values[K]),
    set,
    pause,
    settle,
    state: waiting ? undefined : sent.isPending ? 'saving' : sent.isSuccess ? 'saved' : undefined,
    at: sent.submittedAt,
    error: waiting ? null : sent.error,
  }
}
