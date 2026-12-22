// Progress's first screen, beside the brain: replay it from before your first level to today. Each
// day the brain shows the depth you'd reached by then (GET /brain/history, brain/replay.ts), so you
// watch it light up, region by region. Mac only, where the brain is drawn.
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Pause, Play } from 'lucide-react'
import { useMemo, type ReactNode } from 'react'
import { api, type BrainData, type ProgressData } from '../../api'
import { daysBefore, edgesOn, type BrainHistory } from '../../brain/replay'
import { useReplay } from '../../brain/useReplay'
import { DecodeTitle, ErrorBox, Frame, HERO_TITLE } from '../ui'

/** Every day from `from` to `to` (ISO days), in order. */
export function dayRange(from: string, to: string): string[] {
  const n = Math.max(0, Math.round((Date.parse(`${to}T12:00:00`) - Date.parse(`${from}T12:00:00`)) / 86_400_000))
  return Array.from({ length: n + 1 }, (_, i) => daysBefore(to, n - i))
}

/** About six seconds for the whole history, however long it is. */
const stepFor = (days: number) => Math.max(25, Math.min(300, Math.round(6000 / Math.max(1, days))))

const dayLabel = (iso: string, year: boolean) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short', year: year ? 'numeric' : undefined })

export function BrainReplay({ milestones, children }: { milestones: ProgressData['milestones']; children: ReactNode }) {
  const brain = useQuery({ queryKey: ['brain'], queryFn: () => api.get<BrainData>('/brain'), staleTime: 60_000 })
  const history = useQuery({ queryKey: ['brain-history'], queryFn: () => api.get<BrainHistory>('/brain/history'), staleTime: 60_000 })
  const failed = [history, brain].find((q) => q.error && !q.data)
  const h = history.data
  // From the day before your first level (the brain still dark) to today.
  const days = useMemo(() => (h?.events.length ? dayRange(daysBefore(h.events[0].day, 1), h.today) : []), [h])
  const { at, playing, play, stop, scrub } = useReplay(brain.data, h, days, stepFor(days.length))
  const last = days.length - 1
  const day = days[at]

  const shown = useMemo(() => {
    const b = brain.data
    if (!b || !h || !day) return null
    const edges = at === last ? new Map(b.topics.map((t) => [t.id, t.edge])) : edgesOn(b.topics, h.events, day)
    const before = at > 0 ? edgesOn(b.topics, h.events, days[at - 1]) : null
    const lit = b.topics.filter((t) => (edges.get(t.id) ?? 0) > 0)
    return {
      levels: lit.reduce((n, t) => n + (edges.get(t.id) ?? 0), 0),
      lit: lit.length,
      // Deeper than the day before: what this day lit.
      newly: before ? b.topics.filter((t) => (edges.get(t.id) ?? 0) > (before.get(t.id) ?? 0)).map((t) => t.name) : [],
    }
  }, [brain.data, h, days, day, at, last])
  const milestone = day ? [...milestones].reverse().find((m) => m.day <= day) : undefined
  const thisYear = h?.today.slice(0, 4)
  const date = !day ? '' : at === last ? 'Today' : dayLabel(day, day.slice(0, 4) !== thisYear)
  // Month marks under the track, and milestones above it.
  const pos = (i: number) => `${last > 0 ? (i / last) * 100 : 0}%`
  const months = days.flatMap((d, i) => (d.endsWith('-01') ? [{ i, label: new Date(`${d}T12:00:00`).toLocaleDateString([], { month: 'short' }) }] : []))
  const marks = milestones.flatMap((m) => {
    const i = days.indexOf(m.day)
    return i < 0 ? [] : [{ i, label: m.label }]
  })

  const readout = (
    <>
      <p className="eyebrow text-muted">{at === last ? 'your brain' : 'your brain on'}</p>
      <p className="mt-1 font-display text-5xl leading-none font-medium tabular-nums">{date}</p>
      {shown && (
        <p className="mt-3 font-mono text-xs text-muted">
          <span className="text-text">{shown.levels}</span> {shown.levels === 1 ? 'level' : 'levels'},{' '}
          <span className="text-text">{shown.lit}</span> {shown.lit === 1 ? 'topic' : 'topics'} lit
        </p>
      )}
    </>
  )

  return (
    <section className="grid min-h-[calc(100dvh-3.5rem)] gap-8 px-6 py-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,31rem)] lg:px-10">
      <div className="relative hidden lg:block">
        <div className="absolute bottom-2 left-0">{readout}</div>
      </div>
      <div className="flex flex-col justify-center gap-6">
        <header>
          <h1 className={HERO_TITLE}>
            <DecodeTitle text="Progress" />
          </h1>
          <p className="mt-2 text-sm text-muted">How far you've come, compared only with your own past.</p>
        </header>

        <Frame bracket="accent" className="p-6">
          <div className="mb-5 lg:hidden">{readout}</div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="font-display text-2xl font-medium">Replay</h2>
              {!failed && (
                <p className="mt-1 text-sm text-muted">
                  {days.length
                    ? 'Watch your brain light up, from before your first level to today.'
                    : history.isLoading
                      ? 'Reading your history…'
                      : 'Your replay starts with the first level you learn.'}
                </p>
              )}
            </div>
            {!failed && days.length > 1 && (
              <button
                type="button"
                onClick={playing ? stop : play}
                aria-label={playing ? 'Pause the replay' : 'Play the replay'}
                className="grid h-11 w-11 shrink-0 place-items-center border border-accent text-accent transition-colors duration-150 hover:bg-accent hover:text-bg"
              >
                {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
              </button>
            )}
          </div>
          {failed && <div className="mt-3"><ErrorBox error={failed.error} onRetry={() => failed.refetch()} /></div>}
          {!failed && days.length > 1 && (
            <>
              <div className="relative mt-6">
                {marks.map((m) => (
                  <span
                    key={`${m.i}:${m.label}`}
                    title={m.label}
                    className={clsx('absolute -top-2.5 h-1.5 w-1.5 -translate-x-1/2', m.i <= at ? 'bg-heat-5 shadow-[0_0_6px_var(--heat-4)]' : 'bg-border-strong')}
                    style={{ left: pos(m.i) }}
                  />
                ))}
                <input
                  type="range"
                  min={0}
                  max={last}
                  step={1}
                  value={at}
                  onChange={(e) => scrub(Number(e.target.value))}
                  aria-label="Day"
                  aria-valuetext={at === last ? 'today' : dayLabel(day, true)}
                  className="scrub w-full"
                />
                <div className="relative h-4 font-mono text-xs text-muted">
                  {months.map((m) => (
                    <span key={m.i} className="absolute -translate-x-1/2" style={{ left: pos(m.i) }}>
                      {m.label}
                    </span>
                  ))}
                </div>
              </div>
              {marks.length > 0 && (
                <p className="mt-2 flex items-center gap-2 font-mono text-xs text-muted">
                  <span className="h-1.5 w-1.5 bg-heat-5" aria-hidden /> a milestone (point at one to see it)
                </p>
              )}
              <div className="mt-3 min-h-10 space-y-1 font-mono text-xs">
                {shown && shown.newly.length > 0 && (
                  <p className="text-heat-5">
                    + {shown.newly.slice(0, 3).join(', ')}
                    {shown.newly.length > 3 && <span className="text-muted"> and {shown.newly.length - 3} more</span>}
                  </p>
                )}
                {milestone && <p className="text-muted">{milestone.label}</p>}
              </div>
            </>
          )}
        </Frame>

        {children}
      </div>
    </section>
  )
}
