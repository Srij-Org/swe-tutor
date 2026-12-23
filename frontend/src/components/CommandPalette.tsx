// Cmd K: jump to any page or topic by typing a few letters of its name. It opens on the last few you had open, so
// Cmd K then Enter goes back to the one before.

import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowLeftRight, CornerDownLeft, Crosshair, Play, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { api, type GraphData, type GraphTopic, type Pulse } from '../api'
import { goalText } from '../customSession'
import { recentPlaces } from '../recents'
import { savedLength } from '../sessionLength'
import { useCurrentSubject, useSwitchSubject } from '../subject'
import { plural } from '../text'
import { typing, useDismiss, useFocusTrap, useRestoreFocus, useResults } from '../focus'
import { islandError } from './Island'
import { NAV, placeAt, SECTIONS, TAB_PAGES, useFeatures } from './nav'
import { LevelDots } from './ui'

const STATE_DOT: Record<GraphTopic['state'], string> = {
  done: 'bg-good',
  frontier: 'bg-accent',
  learning: 'bg-warn',
  ready: 'bg-muted/50',
  locked: 'border border-dashed border-muted bg-transparent',
}

const GROUPS = ['Recent', 'Actions', 'Pages', 'Topics'] as const
const FEW = 5 // recent places, and topics ready to learn, with nothing typed
const NOTE = 'px-3 py-6 text-center text-sm text-muted'

type Entry = {
  id: string
  group: (typeof GROUPS)[number]
  label: string
  hint?: string
  icon?: ComponentType<{ className?: string }>
  topic?: GraphTopic
  run: () => void
}

/** How well `query` matches `text`: higher is better, null for no match. A substring (earlier is
 * better) beats the words' initials ("dp" for "Dynamic programming"), which beats the letters in
 * order with a few skipped ("pytrch"). */
export function score(text: string, query: string): number | null {
  if (!query) return 0
  const t = text.toLowerCase()
  const at = t.indexOf(query)
  if (at >= 0) return 1000 - at * 2 - (t.length - query.length) * 0.1 + (at === 0 || t[at - 1] === ' ' ? 50 : 0)
  const initials = t.split(/[^a-z0-9]+/).filter(Boolean).map((w) => w[0]).join('')
  if (query.length >= 2 && initials.startsWith(query)) return 700
  for (let start = t.indexOf(query[0]); start >= 0; start = t.indexOf(query[0], start + 1)) {
    let i = 0
    let end = start
    while (end < t.length && i < query.length) if (t[end++] === query[i]) i++
    if (i === query.length && end - start <= query.length + 3) return 500 - (end - start)
  }
  return null
}

export function CommandPalette({ open, setOpen }: { open: boolean; setOpen: (o: boolean) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, setOpen])
  return open ? <Palette setOpen={setOpen} /> : null
}

function Palette({ setOpen }: { setOpen: (o: boolean) => void }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [query, setQuery] = useState('')
  const [starting, setStarting] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)
  useRestoreFocus()
  useFocusTrap(dialog)
  useDismiss(dialog, true, () => setOpen(false))
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const today = useQuery({ queryKey: ['pulse'], queryFn: () => api.get<Pulse>('/pulse') })

  const shows = useFeatures()
  const { subject, active: subjects } = useCurrentSubject()
  const switchTo = useSwitchSubject()
  const entries = useMemo(() => {
    const go = (to: string) => () => {
      setOpen(false)
      navigate(to)
    }
    const openSession = today.data?.open_session
    const session: Entry = openSession
      ? { id: 'resume', group: 'Actions', label: 'Resume your session', hint: openSession.goal ? goalText(openSession.goal) : `step ${openSession.done + 1} of ~${openSession.total}`, icon: Play, run: go(`/session/${openSession.id}`) }
      : {
          id: 'start',
          group: 'Actions',
          label: "Start today's session",
          icon: Play,
          run: async () => {
            if (starting) return
            setStarting(true)
            try {
              const r = await api.post<{ session_id: number }>('/sessions/daily', { minutes: savedLength() })
              setOpen(false)
              navigate(`/session/${r.session_id}`)
            } catch (e) {
              islandError(e)
            } finally {
              setStarting(false)
            }
          },
        }
    const all: Entry[] = [
      ...(today.data ? [session] : []), // not before it's known whether one is open: starting one ends it
      { id: 'study', group: 'Actions', label: 'Study something specific…', hint: 'topics or a track, and their prerequisites', icon: Crosshair, run: go('/study') },
      // Each subject is its own space: going into another is an action here too.
      ...subjects
        .filter((s) => s.id !== subject?.id)
        .map((s) => ({
          id: `subject:${s.id}`,
          group: 'Actions' as const,
          label: `Switch to ${s.name}`,
          hint: s.due ? `${plural(s.due, 'review')} due` : undefined,
          icon: ArrowLeftRight,
          run: () => {
            setOpen(false)
            switchTo(s.id)
          },
        })),
      ...NAV.filter(shows).map((n) => ({ id: `page:${n.to}`, group: 'Pages' as const, label: n.label, icon: n.icon, run: go(n.to) })),
      ...[...TAB_PAGES, ...(query.trim() ? SECTIONS : [])].filter(shows).map((n) => ({ id: `tab:${n.to}`, group: 'Pages' as const, label: n.label, hint: [n.under?.label, n.hint].filter(Boolean).join(' · '), icon: n.icon, run: go(n.to) })),
    ]
    const tracks = new Map(graph.data?.tracks.map((t) => [t.id, t.name]))
    const topics: Entry[] = (graph.data?.topics ?? []).map((t) => (
      { id: `topic:${t.id}`, group: 'Topics', label: t.name, hint: tracks.get(t.track_id), topic: t, run: go(`/topic/${t.id}`) }))

    const q = query.trim().toLowerCase()
    if (!q) {
      const recent = recentPlaces(pathname).flatMap(({ at, name, under }): Entry[] => {
        const id = /^\/topic\/(.+)/.exec(at.split('?')[0])?.[1]
        const topic = topics.find((e) => e.topic!.id === id)?.topic
        if (id && graph.data && !topic) return [] // it's gone
        const icon = id ? undefined : placeAt(at.split('?')[0]).trail.findLast((step) => step.icon)?.icon
        return [{ id: `recent:${at}`, group: 'Recent', label: name, hint: under, icon, topic, run: go(at) }]
      })
      return [...recent.slice(0, FEW), ...all, ...topics.filter((e) => e.topic!.state === 'frontier').slice(0, FEW)]
    }
    return [...all, ...topics]
      .map((e) => ({ e, s: score(e.label, q) ?? (e.hint ? (score(e.hint, q) ?? -Infinity) - 600 : -Infinity) }))
      .filter((x) => x.s > -Infinity)
      .sort((a, b) => GROUPS.indexOf(a.e.group) - GROUPS.indexOf(b.e.group) || b.s - a.s)
      .slice(0, 40)
      .map((x) => x.e)
  }, [graph.data, today.data, query, pathname, navigate, setOpen, shows, subjects, subject?.id, switchTo, starting])
  const results = useResults(entries.length, (i) => entries[i].run())

  // No opening animation, and the highlight moves instantly: you open this from the keyboard many
  // times a day, and anything animated there reads as lag (Raycast opens the same way).
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-[12vh]">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label="Jump to"
        className="w-full max-w-xl overflow-hidden surface rounded-2xl border border-border shadow-lift"
        onMouseDown={(e) => !typing(e.target) && e.preventDefault()} // the keyboard stays in the field
      >
        <div className="flex items-center gap-3 border-b border-border px-4">
          <Search className="h-4 w-4 shrink-0 text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              results.restart()
            }}
            {...results.field}
            placeholder="Jump to a page or topic…"
            aria-label="Search pages and topics"
            className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-muted"
          />
          <kbd>Esc</kbd>
        </div>
        <div className="max-h-[50vh] overflow-y-auto p-2">
          {entries.length > 0 && (
            <div {...results.list} aria-label="Pages and topics">
              {GROUPS.map((group) => {
                const first = entries.findIndex((e) => e.group === group)
                const name = group === 'Topics' && !query.trim() ? 'Ready to learn now' : group
                return (
                  first >= 0 && (
                    <div key={group} role="group" aria-label={name}>
                      <p aria-hidden className="px-3 pt-2 pb-1 text-label font-medium tracking-wide text-muted uppercase">
                        {name}
                      </p>
                      {entries
                        .filter((e) => e.group === group)
                        .map((e, n) => {
                          const Icon = e.icon
                          const marked = first + n === results.marked
                          return (
                            <div
                              key={e.id}
                              {...results.row(first + n)}
                              className={clsx(
                                'flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left text-sm',
                                marked ? 'bg-accent-soft text-accent' : 'text-text',
                              )}
                            >
                              {Icon ? (
                                <Icon className="h-4 w-4 shrink-0" />
                              ) : (
                                <span className={clsx('mx-1 h-2 w-2 shrink-0 rounded-full', e.topic && STATE_DOT[e.topic.state])} />
                              )}
                              <span className="min-w-0 flex-1 truncate">
                                {e.label}
                                {e.hint && <span className="ml-2 text-xs text-muted">{e.hint}</span>}
                              </span>
                              {e.topic && <LevelDots edge={e.topic.edge} target={e.topic.target} />}
                              {marked && (e.id === 'start' && starting ? <span className="text-xs">Starting…</span> : <CornerDownLeft className="h-3.5 w-3.5 shrink-0" />)}
                            </div>
                          )
                        })}
                    </div>
                  )
                )
              })}
            </div>
          )}
          {graph.data ? (
            entries.length === 0 && <p className={NOTE}>Nothing matches “{query}”.</p>
          ) : graph.isError ? (
            <p role="alert" className={NOTE}>
              The topics didn’t load.{' '}
              <button type="button" onClick={() => graph.refetch()} className="text-accent hover:underline">
                Try again
              </button>
            </p>
          ) : (
            <p role="status" className={NOTE}>
              Loading topics…
            </p>
          )}
        </div>
        <div className="flex gap-4 border-t border-border px-4 py-2 text-label text-muted">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>↵</kbd> to open
          </span>
        </div>
      </div>
    </div>
  )
}
