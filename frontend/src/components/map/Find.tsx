// Finding topics on the Map: by name (the field at its top), and by state or how new they are (the chips over the graph
// and the list).
import clsx from 'clsx'
import { Search, Sparkles } from 'lucide-react'
import { useMemo, useRef, type KeyboardEvent, type RefObject } from 'react'
import { isNew, type GraphTopic } from '../../api'
import { typing, useDismiss, usePageKeys, useResults } from '../../focus'
import { score } from '../CommandPalette'
import { Glyph, STATE_LABEL } from './TopicDetails'

/** The topics whose names match what's typed, the best match first. */
export function matching(topics: GraphTopic[], typed: string): GraphTopic[] {
  const q = typed.trim().toLowerCase()
  if (!q) return []
  return topics
    .map((t) => ({ t, s: score(t.name, q) ?? -Infinity }))
    .filter((x) => x.s > -Infinity)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.t)
}

/** Shown alone: topics in a state, or those added lately. */
export type Only = GraphTopic['state'] | 'new'
const ONLY: Only[] = ['frontier', 'learning', 'done', 'ready', 'locked', 'new']
const is = (t: GraphTopic, o: Only) => (o === 'new' ? isNew(t) : t.state === o)
/** Whether a topic is one of those chosen (none chosen: all of them are). */
export const chosen = (t: GraphTopic, only: Only[]) => only.length === 0 || only.some((o) => is(t, o))

/** What each state looks like, and which to show alone. States no topic is in are left out. */
export function OnlyChips({ topics, only, setOnly }: { topics: GraphTopic[]; only: Only[]; setOnly: (only: Only[]) => void }) {
  return (
    <div role="group" aria-label="Show only" className="flex flex-wrap gap-1">
      {ONLY.filter((o) => only.includes(o) || topics.some((t) => is(t, o))).map((o) => {
        const on = only.includes(o)
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            onClick={() => setOnly(on ? only.filter((x) => x !== o) : [...only, o])}
            className={clsx(
              'inline-flex h-8 items-center gap-1.5 border px-2.5 text-xs transition-colors duration-150',
              on ? 'border-accent bg-accent-soft text-text' : 'border-border text-muted hover:border-border-strong hover:text-text',
            )}
          >
            {o === 'new' ? <Sparkles className="h-3.5 w-3.5" aria-hidden /> : <Glyph state={o} className="h-3.5 w-3.5" />}
            {o === 'new' ? 'Recently added' : STATE_LABEL[o]}
          </button>
        )
      })}
    </div>
  )
}

/** The field at the Map's top (/ goes to it). Over the brain and the graph it lists what it finds, among all topics,
 * and takes you to the one you choose. Over the list, which shows what's found itself (`rows`), ↓ goes into it and
 * Enter opens the first. */
export function FindTopic({ topics, typed, setTyped, onPick, rows }: {
  topics: GraphTopic[]
  typed: string
  setTyped: (typed: string) => void
  onPick: (id: string) => void
  rows?: RefObject<HTMLElement | null>
}) {
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const found = useMemo(() => (rows ? [] : matching(topics, typed).slice(0, 8)), [topics, typed, rows])
  const listing = !rows && typed.trim() !== ''
  const results = useResults(found.length, (i) => {
    setTyped('')
    input.current?.blur()
    onPick(found[i].id)
  })
  useDismiss(box, listing, () => setTyped(''))
  usePageKeys((e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || typing(e.target)) return
    e.preventDefault()
    input.current?.focus()
  })
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && (rows || !typed)) {
      e.preventDefault()
      if (typed) setTyped('')
      else input.current?.blur()
    } else if (!rows) results.field.onKeyDown(e)
    else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      e.preventDefault()
      const row = rows.current?.querySelector<HTMLElement>(e.key === 'Enter' ? 'a[data-row]' : '[data-row]')
      if (e.key === 'ArrowDown') row?.focus()
      else if (typed.trim() && !e.repeat) row?.click()
    }
  }
  return (
    <div ref={box} className="relative">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted" />
      <input
        ref={input}
        type="search"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value)
          results.restart()
        }}
        {...(rows ? {} : results.field)}
        onKeyDown={onKeyDown}
        placeholder="Find a topic"
        aria-label="Find a topic"
        className={clsx('field h-8 w-56 bg-bg/85 pl-8 text-sm', typed ? 'pr-2' : 'pr-7')}
      />
      {!typed && <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">/</kbd>}
      {listing && (
        <div className="absolute right-0 z-30 mt-1 w-80 border border-border bg-surface text-sm max-lg:right-auto max-lg:left-0">
          {found.length > 0 ? (
            <div {...results.list} aria-label="Topics found">
              {found.map((t, i) => (
                <div key={t.id} {...results.row(i)} className={clsx('flex cursor-pointer items-center gap-2 px-3 py-1.5', i === results.marked && 'bg-surface-2')}>
                  <Glyph state={t.state} className="h-3.5 w-3.5" /> <span className="truncate">{t.name}</span>
                </div>
              ))}
            </div>
          ) : (
            <p role="status" className="px-3 py-2 text-muted">
              No topic matches “{typed.trim()}”.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
