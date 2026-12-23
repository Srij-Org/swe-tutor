import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Search } from 'lucide-react'
import { useMemo } from 'react'
import { Link } from 'react-router'
import { api, type GraphData } from '../../api'
import { ErrorBox, LevelDots, Loading } from '../../components/ui'
import { useKept } from '../../kept'

const STATE_LABEL: Record<string, string> = {
  done: 'At target',
  learning: 'Learning',
  frontier: 'Next up',
  ready: 'Ready',
  locked: 'Locked',
}

/** Every topic by track, with how deep you are: a list, which reads better on a phone than the
 * Mac's map. Tap one for its page. */
export function TopicsPage() {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const [query, setQuery] = useKept('typed', '')
  const [startedOnly, setStartedOnly] = useKept('started', true)
  const tracks = useMemo(() => {
    const data = graph.data
    if (!data) return []
    const q = query.trim().toLowerCase()
    return [...data.tracks]
      .sort((a, b) => a.order - b.order)
      .map((track) => ({
        track,
        topics: data.topics
          .filter((t) => t.track_id === track.id)
          .filter((t) => (q ? t.name.toLowerCase().includes(q) : !startedOnly || t.edge > 0 || t.state === 'learning'))
          .sort((a, b) => a.order - b.order),
      }))
      .filter((g) => g.topics.length)
  }, [graph.data, query, startedOnly])

  if (graph.isLoading) return <Loading />
  if (graph.error) return <ErrorBox error={graph.error} onRetry={() => graph.refetch()} />
  return (
    <div className="space-y-4 py-4">
      <h1 className="font-display text-2xl font-medium">Topics</h1>
      <label className="flex h-12 items-center gap-2 border border-border bg-bg/85 px-3">
        <Search className="h-4 w-4 shrink-0 text-muted" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search topics"
          className="w-full bg-transparent text-base outline-none"
        />
      </label>
      {!query && (
        <div role="group" aria-label="Which topics" className="flex gap-2 text-sm">
          {[true, false].map((v) => (
            <button
              key={String(v)}
              type="button"
              aria-pressed={startedOnly === v}
              onClick={() => setStartedOnly(v)}
              className={
                'h-9 border px-3 ' +
                (startedOnly === v ? 'border-accent bg-accent-soft text-accent' : 'border-border bg-surface text-muted')
              }
            >
              {v ? 'Started' : 'All'}
            </button>
          ))}
        </div>
      )}
      {tracks.map(({ track, topics }) => (
        <section key={track.id}>
          <h2 className="eyebrow mb-2 text-muted">{track.name.toLowerCase()}</h2>
          <ul className="divide-y divide-border overflow-hidden border border-border bg-bg/85">
            {topics.map((t) => (
              <li key={t.id}>
                <Link to={`/topic/${t.id}`} className="flex min-h-14 items-center gap-3 px-4 py-2.5 active:bg-surface-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{t.name}</span>
                    <span className="text-xs text-muted">
                      {STATE_LABEL[t.state] ?? t.state} · L{t.edge} of {t.target}
                    </span>
                  </span>
                  <LevelDots edge={t.edge} target={t.target} />
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!tracks.length && <p className="text-sm text-muted">No topics match.</p>}
    </div>
  )
}
