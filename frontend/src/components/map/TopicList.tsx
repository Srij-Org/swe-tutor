// The Map as a list: every track on one line, with how far you are in it and what's due; opened, its topics, each with
// its level and when it's next reviewed. The quickest of the three to look down, and all of it works from the keyboard.
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ChevronRight } from 'lucide-react'
import { useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type Ref, type RefObject } from 'react'
import { Link } from 'react-router'
import { api, isNew, type BrainData, type GraphTopic } from '../../api'
import { typing, usePageKeys } from '../../focus'
import { plural, when } from '../../text'
import { Button, Empty, ErrorBox, LevelDots, ProgressBar } from '../ui'
import { chosen, matching, OnlyChips, type Only } from './Find'
import { Glyph, STATE_LABEL, type TrackTopics } from './TopicDetails'

/** A track's line and its topics' line up: a mark, the name, a bar or dots, how many or how deep, and what's due. */
const LINE = 'grid grid-cols-[1rem_minmax(0,1fr)_4rem_3.5rem_8.5rem] items-center gap-x-3 px-3 text-left text-sm max-sm:grid-cols-[1rem_minmax(0,1fr)_auto]'
const ROW = 'transition-colors duration-150 hover:bg-surface focus-visible:-outline-offset-2'
const FIGURE = 'font-mono text-xs tabular-nums'

/** How many columns of tracks the window has room for. Each folds on its own: opening a track moves only those under it. */
const columnsNow = () => (window.innerWidth >= 2200 ? 3 : window.innerWidth >= 1400 ? 2 : 1)
const onResize = (tell: () => void) => {
  window.addEventListener('resize', tell)
  return () => window.removeEventListener('resize', tell)
}

const isDue = (at: string | null | undefined) => !!at && new Date(at).getTime() <= Date.now()
type Reviews = Map<string, string | null>

export function TopicList({ tracks, open, setOpen, topic, only, setOnly, typed, setTyped, rows }: {
  tracks: TrackTopics[]
  /** The tracks that are open. */
  open: string[]
  setOpen: (open: string[]) => void
  /** The topic you're at on the Map: marked. */
  topic: string | null
  only: Only[]
  setOnly: (only: Only[]) => void
  typed: string
  setTyped: (typed: string) => void
  rows: RefObject<HTMLDivElement | null>
}) {
  const brain = useQuery({ queryKey: ['brain'], queryFn: () => api.get<BrainData>('/brain'), staleTime: 60_000 })
  const reviews: Reviews = useMemo(() => new Map(brain.data?.topics.map((t) => [t.id, t.next_review])), [brain.data])
  const topics = useMemo(() => tracks.flatMap((r) => r.topics), [tracks])

  // Looking for something, what's found is all there is: its tracks are open, whichever you had open before, and one
  // you fold meanwhile is folded until you look for something else.
  const looking = `${typed.trim()} ${only.join()}`.trim()
  const [folded, setFolded] = useState({ looking, tracks: [] as string[] })
  const shut = folded.looking === looking ? folded.tracks : []
  const shown = useMemo(() => {
    const named = typed.trim() ? new Set(matching(topics, typed)) : null
    return tracks
      .map((r) => ({ ...r, found: r.topics.filter((t) => chosen(t, only) && (!named || named.has(t))) }))
      .filter((r) => !looking || r.found.length > 0)
  }, [tracks, topics, typed, only, looking])
  const all = shown.map((r) => r.id)
  const isOpen = (id: string) => (looking ? !shut.includes(id) : open.includes(id))
  const allOpen = all.every(isOpen)
  const setAll = (on: boolean) => (looking ? setFolded({ looking, tracks: on ? [] : all }) : setOpen(on ? all : []))
  const toggle = (id: string) => {
    const flip = (ids: string[]) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])
    if (looking) setFolded({ looking, tracks: flip(shut) })
    else setOpen(flip(open))
  }
  const clear = () => {
    setTyped('')
    setOnly([])
  }
  usePageKeys((e) => {
    if (e.key === 'Escape' && !typing(e.target)) clear()
  })

  // Come from the brain or the graph with a topic picked, it's in sight here too.
  const brought = useRef(false)
  const bring = (row: HTMLElement | null) => {
    if (row && !brought.current) row.scrollIntoView({ block: 'nearest' })
    brought.current ||= !!row
  }

  const columns = useSyncExternalStore(onResize, columnsNow)
  const each = Math.ceil(shown.length / columns)
  return (
    <div className="px-6 pt-4 pb-8">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <OnlyChips topics={topics} only={only} setOnly={setOnly} />
        {all.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => setAll(!allOpen)}>
            {allOpen ? 'Fold all' : 'Open all'}
          </Button>
        )}
      </div>
      {brain.isError && !brain.data && (
        <div className="mb-3">
          <ErrorBox error="The review dates didn't load." onRetry={() => brain.refetch()} />
        </div>
      )}
      <p role="status" className="sr-only">
        {looking && all.length > 0 && `${plural(shown.reduce((n, r) => n + r.found.length, 0), 'topic')} found`}
      </p>
      {all.length === 0 && (
        <Empty title={typed.trim() ? `No topic matches “${typed.trim()}”` : 'No topics like that'}>
          <Button size="sm" onClick={clear}>
            Show them all
          </Button>
        </Empty>
      )}
      <div ref={rows} onKeyDown={onRowKeys} className="grid items-start gap-x-6" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {Array.from({ length: columns }, (_, i) => shown.slice(i * each, (i + 1) * each)).map(
          (column, i) =>
            column.length > 0 && (
              <div key={i} className="min-w-0 border-x border-t border-border bg-bg/85">
                {column.map((r) => (
                  <Track
                    key={r.id}
                    r={r}
                    open={isOpen(r.id)}
                    onToggle={() => toggle(r.id)}
                    topic={topic}
                    marked={typed.trim() && r.id === all[0] ? r.found[0].id : null}
                    reviews={reviews}
                    bring={bring}
                  />
                ))}
              </div>
            ),
        )}
      </div>
    </div>
  )
}

function Track({ r, open, onToggle, topic, marked, reviews, bring }: {
  r: TrackTopics & { found: GraphTopic[] }
  open: boolean
  onToggle: () => void
  topic: string | null
  /** The topic Enter opens from the field at the top. */
  marked: string | null
  reviews: Reviews
  bring: Ref<HTMLAnchorElement>
}) {
  const due = r.topics.filter((t) => isDue(reviews.get(t.id))).length
  return (
    <section className="border-b border-border">
      <h2>
        <button type="button" data-row aria-expanded={open} onClick={onToggle} className={clsx(LINE, ROW, 'w-full py-2.5')}>
          <ChevronRight className={clsx('h-4 w-4 text-muted transition-transform duration-150', open && 'rotate-90')} aria-hidden />
          <span className="font-medium">{r.name}</span>
          <ProgressBar value={r.lit / Math.max(1, r.topics.length)} className="max-sm:hidden" />
          <span className={clsx(FIGURE, 'text-muted')}>
            {r.lit}/{r.topics.length}
            <span className="sr-only"> topics lit</span>
          </span>
          <span className={clsx(FIGURE, 'text-warn max-sm:hidden')}>{due > 0 && `${plural(due, 'review')} due`}</span>
        </button>
      </h2>
      {open && (
        <ul className="border-t border-border py-1">
          {r.found.map((t) => {
            const at = reviews.get(t.id)
            return (
              <li key={t.id}>
                <Link
                  to={`/topic/${t.id}`}
                  data-row
                  ref={t.id === topic ? bring : undefined}
                  aria-current={t.id === topic || undefined}
                  className={clsx(LINE, ROW, 'py-1.5', (t.id === topic || t.id === marked) && 'bg-surface-2')}
                >
                  <Glyph state={t.state} />
                  <span className={t.state === 'locked' ? 'text-muted' : undefined}>
                    {t.name}
                    <span className="sr-only">, {STATE_LABEL[t.state].toLowerCase()}. </span>
                    {isNew(t) && <span className="ml-2 bg-accent-soft px-1.5 text-xs font-medium text-accent">New</span>}
                  </span>
                  <LevelDots edge={t.edge} target={t.target} />
                  <span aria-hidden className={clsx(FIGURE, 'text-muted max-sm:hidden')}>
                    L{t.edge} of {t.target}
                  </span>
                  {/* When it comes up for review; or, before you've learned any of it, whether you could start. */}
                  <span className={clsx(FIGURE, 'max-sm:hidden', isDue(at) ? 'text-warn' : at ? 'text-muted' : 'text-accent')}>
                    {at ? `review ${when(at)}` : t.state === 'frontier' && t.edge === 0 && 'ready to start'}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** ↑ and ↓ go from line to line, → opens a track (then goes into it), ← folds it (from a topic: goes up to its track). */
function onRowKeys(e: KeyboardEvent<HTMLElement>) {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-row]')]
  const at = rows.indexOf(e.target as HTMLElement)
  if (at < 0) return
  const isTrack = (row: HTMLElement) => row.hasAttribute('aria-expanded')
  const here = rows[at]
  const open = here.getAttribute('aria-expanded') === 'true'
  if ((e.key === 'ArrowRight' && isTrack(here) && !open) || (e.key === 'ArrowLeft' && open)) here.click()
  else {
    const to = {
      ArrowDown: () => rows[at + 1],
      ArrowUp: () => rows[at - 1],
      ArrowRight: () => (open ? rows[at + 1] : undefined),
      ArrowLeft: () => (isTrack(here) ? undefined : rows.slice(0, at).findLast(isTrack)),
      Home: () => rows[0],
      End: () => rows.at(-1),
    }[e.key]
    if (!to) return
    to()?.focus()
  }
  e.preventDefault()
}
