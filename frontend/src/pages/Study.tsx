// Study something specific (/study): pick topics or whole tracks and a number of minutes. The
// session checks and teaches what they build on, then takes them as deep as it can
// (engine/custom.py). The minutes set what it sets out to do; it runs until that's done or you end
// it. ?topic=<id> and ?track=<id> (repeatable) arrive pre-picked from a topic's page or the end of
// a session.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Crosshair, Play, Search, Trash2, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api, type CustomChoice, type CustomPick, type CustomPreview, type CustomStyle, type GraphData } from '../api'
import { CUSTOM_MAX, CUSTOM_MIN, CUSTOM_MINUTES_KEY, duration, savedCustomMinutes, useStartCustom } from '../customSession'
import { isDrillTrack, isRepoTrack } from '../brain/regions'
import { score } from '../components/CommandPalette'
import { Badge, Button, Card, ErrorBox, Loading, PAGE_NARROW, PageError, PageHeader, ROW, SectionHeader, Segmented, Tip, Toggle } from '../components/ui'
import { WhyLink } from '../components/WhyLink'
import { plural } from '../text'

const PRESETS = [15, 30, 45, 60]
const MIN = CUSTOM_MIN
const MAX = CUSTOM_MAX
const SHOWN_PATH = 14

const STYLES: { value: CustomStyle; label: string; hint: string }[] = [
  { value: 'mixed', label: 'Mixed', hint: 'The usual mix of questions for each level.' },
  { value: 'hands_on', label: 'Hands-on', hint: 'Code, SQL, shell and worked numbers where a level has them; the usual mix where it doesn’t.' },
  { value: 'quick', label: 'Quick', hint: 'Multiple choice and short answers. A level still needs one answer you write before it counts as learned.' },
]

export function StudyPage() {
  const [params] = useSearchParams()
  const qc = useQueryClient()
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const saved = useQuery({ queryKey: ['custom-picks'], queryFn: () => api.get<{ recent: CustomPick[]; saved: CustomPick[] }>('/sessions/custom/picks') })
  const [choice, setChoice] = useState<CustomChoice>({ topics: params.getAll('topic'), tracks: params.getAll('track') })
  const [minutes, setMinutes] = useState(savedCustomMinutes)
  const [style, setStyle] = useState<CustomStyle>('mixed')
  const [makeGoals, setMakeGoals] = useState(false)
  const [saveAs, setSaveAs] = useState('')
  const start = useStartCustom()
  const forget = useMutation({
    meta: { inline: true },
    mutationFn: (name: string) => api.delete(`/sessions/custom/picks/${encodeURIComponent(name)}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['custom-picks'] }),
  })
  const chooseMinutes = (m: number) => {
    const v = Math.max(MIN, Math.min(MAX, Math.round(m) || MIN))
    setMinutes(v)
    try {
      localStorage.setItem(CUSTOM_MINUTES_KEY, String(v))
    } catch {
      /* private mode: remembered for this visit only */
    }
  }
  const picked = choice.topics.length + choice.tracks.length > 0
  const body = { ...choice, minutes, style }
  const preview = useQuery({
    queryKey: ['custom-preview', body],
    queryFn: () => api.post<CustomPreview>('/sessions/custom/preview', body),
    enabled: picked,
    placeholderData: (prev) => prev,
  })

  if (graph.isLoading) return <Loading width={PAGE_NARROW} />
  if (graph.error) return <PageError error={graph.error} onRetry={() => graph.refetch()} />
  const g = graph.data!
  const trackName = new Map(g.tracks.map((t) => [t.id, t.name]))
  const topicName = new Map(g.topics.map((t) => [t.id, t.name]))
  // Picked one topic (from its page)? Offer its whole track in one click.
  const only = choice.topics.length === 1 && !choice.tracks.length ? g.topics.find((t) => t.id === choice.topics[0]) : undefined
  const wholeTrack = only?.track_id
  const go = () =>
    start.mutate({ ...body, make_goals: makeGoals, ...(saveAs.trim() ? { save_as: saveAs.trim() } : {}) })

  return (
    <div className={PAGE_NARROW}>
      <PageHeader
        icon={Crosshair}
        title="Study something specific"
        subtitle="Pick topics or whole tracks. The session checks what they build on, teaches only what’s missing, then takes them as deep as it can."
        actions={<WhyLink id="study-specific" />}
      />

      {!!(saved.data?.saved.length || saved.data?.recent.length) && (
        <Card className="mb-6 !p-0">
          <ul>
            {[...(saved.data?.saved ?? []), ...(saved.data?.recent ?? [])].map((p, i) => (
              <li key={`${p.name ?? ''}:${i}`} className={clsx(ROW, 'flex items-center gap-3 border-t border-border px-4 py-3 first:border-t-0')}>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">
                    {p.name ? `${p.name}: ` : 'Continue: '}
                    {p.title}
                  </p>
                  <p className="font-mono text-xs text-muted">
                    {p.levels_left ? `${plural(p.levels_left, 'level')} to go · about ${duration(p.minutes_left)}` : 'all learned'} · {p.minutes} min sessions
                  </p>
                </div>
                <Button
                  size="sm"
                  variant={i === 0 ? 'primary' : 'secondary'}
                  disabled={!p.levels_left}
                  loading={start.isPending && start.variables?.tracks === p.tracks && start.variables?.topics === p.topics}
                  onClick={() => start.mutate({ topics: p.topics, tracks: p.tracks, minutes: p.minutes, style: p.style })}
                >
                  <Play className="h-4 w-4" /> {p.minutes} min
                </Button>
                {p.name && (
                  <Button size="sm" variant="ghost" aria-label={`Forget ${p.name}`} onClick={() => forget.mutate(p.name!)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="space-y-6">
        <section>
          <SectionHeader as="h2" title="What to study" subtitle="Type to find a topic or a track. Pick as many as you like." />
          <Picker graph={g} choice={choice} onChange={setChoice} />
          {wholeTrack && (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => setChoice({ topics: [], tracks: [...choice.tracks, wholeTrack] })}>
              + The whole {trackName.get(wholeTrack)} track
            </Button>
          )}
          {picked && (
            <ul className="mt-3 flex flex-wrap gap-2" aria-label="Picked">
              {choice.tracks.map((id) => (
                <Chip key={`track:${id}`} label={`${trackName.get(id) ?? id} (track)`} onRemove={() => setChoice({ ...choice, tracks: choice.tracks.filter((t) => t !== id) })} />
              ))}
              {choice.topics.map((id) => (
                <Chip key={`topic:${id}`} label={topicName.get(id) ?? id} onRemove={() => setChoice({ ...choice, topics: choice.topics.filter((t) => t !== id) })} />
              ))}
            </ul>
          )}
        </section>

        <section>
          <SectionHeader as="h2" title="How long" subtitle="Sets how much the session sets out to do. It keeps going until that’s learned, or you end it." />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Segmented<number | null>
              label="Minutes"
              options={PRESETS.map((m) => ({ value: m, label: `${m} min` }))}
              value={PRESETS.includes(minutes) ? minutes : null}
              onChange={(m) => m && chooseMinutes(m)}
            />
            <label className="flex items-center gap-2 text-sm text-muted">
              or
              <input
                type="number"
                min={MIN}
                max={MAX}
                step={5}
                value={minutes}
                onChange={(e) => chooseMinutes(Number(e.target.value))}
                aria-label="Minutes, any number from 10 to 180"
                className="field w-20 px-2 py-1 text-sm tabular-nums"
              />
              min
            </label>
          </div>
        </section>

        <section>
          <SectionHeader as="h2" title="Questions" />
          <div className="mt-3">
            <Segmented label="Question style" options={STYLES.map((s) => ({ value: s.value, label: s.label }))} value={style} onChange={setStyle} />
            <p className="mt-2 text-xs text-muted">{STYLES.find((s) => s.value === style)?.hint}</p>
          </div>
        </section>

        <section className="space-y-2">
          <Toggle
            checked={makeGoals}
            onChange={setMakeGoals}
            label="Also make these goals"
            description="Daily sessions then take the topics on the way to them first, between these sessions."
          />
          <label className="flex flex-wrap items-center gap-2 px-2 text-sm">
            <span className="text-muted">Save as</span>
            <input
              value={saveAs}
              onChange={(e) => setSaveAs(e.target.value)}
              placeholder="e.g. Databases (optional)"
              aria-label="Save these picks as"
              className="field flex-1 px-3 py-1.5 text-sm"
            />
          </label>
        </section>

        {picked && <PathPreview preview={preview.data} loading={preview.isFetching && !preview.data} error={preview.error} />}

        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" onClick={go} disabled={!picked || preview.data?.path.length === 0} loading={start.isPending && start.variables?.make_goals !== undefined}>
            <Play className="h-4 w-4" /> Start
          </Button>
          {preview.data && preview.data.path.length > 0 && (
            <span className="text-xs text-muted">
              Sets out to learn {plural(preview.data.path.filter((r) => r.in_session).length, 'level')} (about {duration(preview.data.session_minutes)})
            </span>
          )}
        </div>
        {start.error && <ErrorBox error={start.error} />}
        {forget.error && <ErrorBox error={forget.error} />}
      </Card>
    </div>
  )
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <li className="inline-flex items-center gap-1.5 border border-accent/50 bg-accent-soft px-2 py-1 text-sm">
      {label}
      <button type="button" onClick={onRemove} aria-label={`Remove ${label}`} className="text-muted hover:text-text">
        <X className="h-3.5 w-3.5" />
      </button>
    </li>
  )
}

type Match = { kind: 'track' | 'topic'; id: string; name: string; hint: string }

/** A search over the subject's tracks and topics; Enter or a click picks the highlighted one. */
function Picker({ graph, choice, onChange }: { graph: GraphData; choice: CustomChoice; onChange: (c: CustomChoice) => void }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const studyable = (track: string) => !isRepoTrack(track) && !isDrillTrack(track)
  const trackName = new Map(graph.tracks.map((t) => [t.id, t.name]))
  const matches: Match[] = useMemo(() => {
    const query = q.trim().toLowerCase()
    if (!query) return []
    const all: (Match & { s: number })[] = [
      ...graph.tracks
        .filter((t) => studyable(t.id) && !choice.tracks.includes(t.id))
        .map((t) => ({ kind: 'track' as const, id: t.id, name: t.name, hint: 'whole track', s: (score(t.name, query) ?? -1) + 1 })),
      ...graph.topics
        .filter((t) => studyable(t.track_id) && !choice.topics.includes(t.id) && t.edge < 5)
        .map((t) => ({ kind: 'topic' as const, id: t.id, name: t.name, hint: `${trackName.get(t.track_id)?.toLowerCase() ?? ''} · L${t.edge} of L${t.target}`, s: score(t.name, query) ?? -1 })),
    ]
    return all.filter((m) => m.s >= 0).sort((a, b) => b.s - a.s).slice(0, 8)
  }, [q, graph, choice])
  const choose = (m: Match) => {
    onChange(m.kind === 'track' ? { ...choice, tracks: [...choice.tracks, m.id] } : { ...choice, topics: [...choice.topics, m.id] })
    setQ('')
    setAt(0)
  }
  return (
    <div className="relative mt-3">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
      <input
        type="search"
        value={q}
        onChange={(e) => {
          setQ(e.target.value)
          setAt(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (matches.length) setAt((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length)
          }
          if (e.key === 'Enter' && matches.length) {
            e.preventDefault()
            choose(matches[at] ?? matches[0])
          }
        }}
        placeholder="e.g. Databases, joins, gradient descent"
        aria-label="Find a topic or track"
        role="combobox"
        aria-expanded={matches.length > 0}
        aria-controls="study-search-results"
        aria-activedescendant={matches[at] ? `study-search-${matches[at].kind}-${matches[at].id}` : undefined}
        className="field w-full py-2 pr-3 pl-8 text-sm"
      />
      {matches.length > 0 && (
        <ul id="study-search-results" role="listbox" aria-label="Topics and tracks found" className="absolute inset-x-0 z-30 mt-1 border border-border bg-surface">
          {matches.map((m, i) => (
            <li key={`${m.kind}:${m.id}`} id={`study-search-${m.kind}-${m.id}`} role="option" aria-selected={i === at}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(m)}
                className={clsx('flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left text-sm', i === at ? 'bg-surface-2 text-text' : 'text-muted hover:bg-surface-2')}
              >
                <span className="min-w-0 truncate">{m.name}</span>
                <span className="shrink-0 font-mono text-xs text-muted">{m.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PathPreview({ preview, loading, error }: { preview?: CustomPreview; loading: boolean; error: unknown }) {
  const [all, setAll] = useState(false)
  if (error) return <ErrorBox error={error} />
  if (loading || !preview) return <Loading shape="section" />
  if (!preview.path.length) {
    return <p className="text-sm text-muted">{preview.picks.length ? 'You already know all of that to the deepest level.' : 'Nothing there to study in this subject.'}</p>
  }
  const rows = all ? preview.path : preview.path.slice(0, SHOWN_PATH)
  const checks = preview.path.filter((r) => r.check).length
  return (
    <section>
      <SectionHeader
        as="h2"
        title="The path"
        subtitle={`${plural(preview.path.length, 'level')} in all, about ${duration(preview.total_minutes)}${checks ? `. ${plural(checks, 'prerequisite')} checked first: pass and its lessons are skipped` : ''}.`}
      />
      <ol className="mt-3 border border-border">
        {rows.map((r, i) => (
          <li
            key={`${r.topic_id}:${r.level}`}
            className={clsx('flex items-baseline gap-3 border-t border-border px-3 py-2 text-sm first:border-t-0', !r.in_session && 'text-muted')}
          >
            <span className="w-6 shrink-0 font-mono text-xs text-muted tabular-nums">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">
              {r.name} <span className="font-mono text-xs text-muted">L{r.level}</span>
            </span>
            {r.check && (
              <Tip text="Two harder questions first: get both right and its lessons are skipped">
                <Badge tone="accent">check first</Badge>
              </Tip>
            )}
            {r.prereq && <span className="font-mono text-xs text-muted">needed first</span>}
            {r.in_session && <span className="font-mono text-xs text-accent">this session</span>}
          </li>
        ))}
      </ol>
      {preview.path.length > SHOWN_PATH && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-xs text-muted underline decoration-dotted hover:text-accent">
          {all ? 'Show less' : `Show all ${preview.path.length}`}
        </button>
      )}
    </section>
  )
}
