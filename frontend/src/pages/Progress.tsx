// Your progress, compared only with your own past: growth that only climbs when you learn,
// accuracy per week, consistency per week (not a streak one missed day breaks), and the topics
// going best and needing work, each with a next step.

import { useMutation, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Award, CalendarCheck, Clock, Flag, GraduationCap, LifeBuoy, Mountain, NotebookPen, Play, RotateCcw, Target, Timer, TrendingUp, Trophy } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Bar,
  BarChart,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { api, type ProgressData, type TopicProgressRow } from '../api'
import { Button, Card, ErrorBox, Loading, PageHeader, SectionHeader, StatTile, TrackBar } from '../components/ui'
import { trackTone } from '../components/tones'

const axisTick = { fill: 'var(--muted)', fontSize: 11 }
const pct = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`)

function shortDay(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function hours(minutes: number) {
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
}

/** "▲ 12% on last week": the change, in ink (the arrow carries the direction, not a colour). */
function Change({ now, before, format }: { now: number | null; before: number | null; format: (x: number) => string }) {
  if (now === null || before === null) return null
  const diff = now - before
  if (Math.abs(diff) < 1e-9) return <span>same as last week</span>
  return (
    <span>
      {diff > 0 ? '▲' : '▼'} {format(Math.abs(diff))} on last week
    </span>
  )
}

/** A vertical fade of one colour, for filling under a line or down a bar. */
function Fade({ id, color, from = 0.35, to = 0.02 }: { id: string; color: string; from?: number; to?: number }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={color} stopOpacity={from} />
      <stop offset="100%" stopColor={color} stopOpacity={to} />
    </linearGradient>
  )
}

function ChartTooltip({
  active,
  payload,
  label,
  format = (v) => String(v),
  labelFormat = shortDay,
}: {
  active?: boolean
  payload?: { name: string; value: number; color: string; payload: Record<string, unknown> }[]
  label?: string
  format?: (v: number, row: Record<string, unknown>) => string
  labelFormat?: (l: string) => string
}) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg border border-border bg-surface/95 px-3 py-2 text-xs shadow-lift backdrop-blur">
      <p className="mb-1 font-medium">{label ? labelFormat(label) : ''}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-muted">
          <span className="h-2 w-2 rounded-sm" style={{ background: p.color }} />
          {p.name}: <span className="text-text">{format(p.value, p.payload)}</span>
        </p>
      ))}
    </div>
  )
}

export function ProgressPage() {
  const progress = useQuery({ queryKey: ['progress'], queryFn: () => api.get<ProgressData>('/progress') })
  if (progress.isLoading) return <Loading />
  if (progress.error) return <div className="p-8"><ErrorBox error={progress.error} /></div>
  const p = progress.data!
  const h = p.hero
  return (
    <div className="mx-auto max-w-6xl px-6 py-8 max-sm:px-4">
      <PageHeader icon={TrendingUp} tone="emerald" title="Progress" subtitle="How far you've come, compared only with your own past." />

      <div className="stagger grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatTile icon={GraduationCap} tone="indigo" label="Levels learned" value={String(h.learned)} note={`${h.confirmed} confirmed by a spaced review`} />
        <StatTile icon={Clock} tone="sky" label="Study time this week" value={hours(h.this_week.minutes)} note={`${hours(h.last_week.minutes)} last week`} />
        <StatTile icon={CalendarCheck} tone="emerald" label="Days studied this week" value={`${h.this_week.days} of 7`} note={`${h.last_week.days} last week`} />
        <StatTile
          icon={Target}
          tone="amber"
          label="Right, last 7 days"
          value={pct(h.right_7d)}
          note={
            h.right_prev_7d === null ? `${h.answers_7d} answers` : <Change now={h.right_7d} before={h.right_prev_7d} format={(x) => pct(x)} />
          }
        />
      </div>

      <GrowthChart p={p} />

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <AccuracyChart p={p} />
        <Consistency p={p} />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <TopicList icon={Trophy} title="Going best" subtitle="Deepest confirmed levels, then accuracy." rows={p.best} />
        <TopicList icon={LifeBuoy} title="Needs work" subtitle="Most misses in the last 30 days (confident misses count double)." rows={p.worst} action />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <SectionHeader icon={Mountain} tone="violet" title="Toward founding engineer" subtitle="Depth reached in each track, out of its target." />
          <div className="mt-5 grid gap-x-6 gap-y-3.5 sm:grid-cols-2">
            {p.tracks.map((t) => (
              <TrackBar key={t.track_id} name={t.name} value={t.depth_fraction} right={pct(t.depth_fraction)}
                title={`${t.done} of ${t.total} topics at target`} />
            ))}
          </div>
        </Card>
        <Milestones p={p} />
      </div>

      <TimeByKind p={p} />
    </div>
  )
}

const KIND_LABEL: Record<string, string> = {
  mcq: 'Multiple choice', short: 'Short answer', predict_output: 'Predict the output', parsons: 'Put lines in order',
  numeric: 'Number or expression', code: 'Write code', modify: 'Change code', fix: 'Fix a bug', shell: 'Shell task',
  scenario: 'Scenario', review_diff: 'Code review', design: 'Design writing',
}

/** Typical minutes per answer for each kind of question: slow formats with low scores stand out. */
function TimeByKind({ p }: { p: ProgressData }) {
  const rows = p.time_by_kind
  if (!rows.length) return null
  const longest = Math.max(...rows.map((r) => r.median_minutes), 1)
  return (
    <Card className="mt-6">
      <SectionHeader icon={Timer} tone="sky" title="Time per answer" subtitle="Typical minutes per answer for each kind of question, last 30 days." />
      <ul className="mt-4 space-y-2.5">
        {rows.map((r) => (
          <li key={r.kind} className="grid grid-cols-[9rem_1fr_auto] items-center gap-3 text-sm max-sm:grid-cols-[7rem_1fr]">
            <span className="truncate">{KIND_LABEL[r.kind] ?? r.kind}</span>
            <span className="h-2 rounded-full bg-surface-2" aria-hidden>
              <span className="block h-2 rounded-full bg-linear-to-r from-hue-sky to-hue-indigo" style={{ width: `${(r.median_minutes / longest) * 100}%` }} />
            </span>
            <span className="text-xs text-muted max-sm:col-span-2">
              {r.median_minutes} min · {pct(r.right)} right · {r.answers} {r.answers === 1 ? 'answer' : 'answers'}
            </span>
          </li>
        ))}
      </ul>
      <DataTable
        caption="Time per answer by kind of question"
        head={['Kind', 'Typical minutes', 'Right', 'Answers']}
        rows={rows.map((r) => [KIND_LABEL[r.kind] ?? r.kind, r.median_minutes, pct(r.right), r.answers])}
      />
    </Card>
  )
}

function GrowthChart({ p }: { p: ProgressData }) {
  const last = p.growth[p.growth.length - 1]
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={GraduationCap}
        tone="indigo"
        title="Levels learned"
        subtitle={
          <>
            Every topic level you've learned, and how many have held up at a spaced review. The gap is what reviews still
            have to confirm.
            {p.estimated_until && ` Before ${shortDay(p.estimated_until)}, worked out from your past answers.`}
          </>
        }
      />
      <div className="mt-4 h-64">
        <ResponsiveContainer>
          <AreaChart data={p.growth} margin={{ right: 72, top: 8 }}>
            <defs>
              <Fade id="fade-learned" color="var(--series-1)" />
              <Fade id="fade-confirmed" color="var(--series-2)" from={0.3} />
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} minTickGap={24} />
            <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} width={32}
              domain={[0, (max: number) => Math.max(5, Math.ceil(max * 1.15))]} />
            <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'var(--muted)', strokeDasharray: '3 3' }} />
            <Legend iconType="plainline" iconSize={14} wrapperStyle={{ fontSize: 12, color: 'var(--muted)' }}
              itemSorter={(item) => (item.value === 'Learned' ? 0 : 1)} />
            <Area type="stepAfter" dataKey="learned" name="Learned" stroke="var(--series-1)" strokeWidth={2} fill="url(#fade-learned)" dot={false}
              activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }} isAnimationActive={false}
              label={<EndLabel count={p.growth.length} text="Learned" />} />
            <Area type="stepAfter" dataKey="confirmed" name="Confirmed by review" stroke="var(--series-2)" strokeWidth={2}
              fill="url(#fade-confirmed)" dot={false} activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }} isAnimationActive={false}
              label={<EndLabel count={p.growth.length} text="Confirmed" below />} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {last && (
        <p className="mt-2 text-sm text-muted">
          Now: <span className="text-text">{last.learned} learned</span>, {last.confirmed} confirmed.
        </p>
      )}
      <DataTable
        caption="Levels learned by day"
        head={['Day', 'Learned', 'Confirmed']}
        rows={p.growth.filter((g, i, all) => i === 0 || g.learned !== all[i - 1].learned || g.confirmed !== all[i - 1].confirmed)
          .map((g) => [shortDay(g.day), g.learned, g.confirmed])}
      />
    </Card>
  )
}

/** The series name beside a line's last point (in ink; the line beside it carries the colour). */
function EndLabel({ x, y, index, count, text, below = false }: { x?: number; y?: number; index?: number; count: number; text: string; below?: boolean }) {
  if (index !== count - 1 || x === undefined || y === undefined) return null
  return (
    <text x={x + 6} y={y + (below ? 12 : -4)} fill="var(--muted)" fontSize={11}>
      {text}
    </text>
  )
}

function AccuracyChart({ p }: { p: ProgressData }) {
  const data = p.accuracy_weekly.map((w) => ({ ...w, value: w.right === null ? null : Math.round(w.right * 100) }))
  const target = Math.round(p.correct_score * 100)
  return (
    <Card>
      <SectionHeader
        icon={Target}
        tone="amber"
        title="Right first time, by week"
        subtitle={`Your first try at each question (not pretests or diagnostics). Around ${target}–85% is the sweet spot: hard enough to be learning.`}
      />
      <div className="mt-4 h-56">
        <ResponsiveContainer>
          <BarChart data={data} barCategoryGap={2}>
            <defs>
              <Fade id="fade-accuracy" color="var(--series-1)" from={1} to={0.45} />
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
            <XAxis dataKey="week" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={axisTick}
              axisLine={false} tickLine={false} width={40} />
            <Tooltip
              cursor={{ fill: 'var(--surface-2)' }}
              content={<ChartTooltip labelFormat={(l) => `Week of ${shortDay(l)}`}
                format={(v, row) => `${v}% of ${row.count} question${row.count === 1 ? '' : 's'}`} />}
            />
            <ReferenceLine y={target} stroke="var(--muted)" strokeDasharray="4 4"
              label={{ value: 'right', position: 'insideTopRight', fill: 'var(--muted)', fontSize: 11 }} />
            <Bar dataKey="value" name="Right first time" fill="url(#fade-accuracy)" radius={[4, 4, 0, 0]} maxBarSize={28} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <DataTable
        caption="Right first time by week"
        head={['Week of', 'Right', 'Questions']}
        rows={p.accuracy_weekly.filter((w) => w.count).map((w) => [shortDay(w.week), pct(w.right), w.count])}
      />
    </Card>
  )
}

// Minutes of study → a step of the level ramp (one hue, light to dark).
const BUCKETS = [0, 15, 30, 60, 120]
function bucket(minutes: number) {
  if (minutes <= 0) return 0
  return BUCKETS.filter((b) => minutes > b).length
}

function Consistency({ p }: { p: ProgressData }) {
  const days = p.daily_minutes
  const weeks: (typeof days)[] = []
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7))
  const bw = p.best_week
  return (
    <Card>
      <SectionHeader icon={CalendarCheck} tone="emerald" title="Consistency" subtitle="Study time each day, last 12 weeks. A missed day is fine; it's the weeks that count." />
      <div className="mt-4 flex gap-3 overflow-x-auto">
        <div className="grid grid-rows-7 gap-[2px] pt-0 text-[10px] leading-3 text-muted" aria-hidden>
          {['Mon', '', 'Wed', '', 'Fri', '', 'Sun'].map((d, i) => (
            <span key={i} className="h-3.5">{d}</span>
          ))}
        </div>
        <div className="flex gap-[2px]" role="img" aria-label="Study minutes per day for the last 12 weeks">
          {weeks.map((w) => (
            <div key={w[0].day} className="grid grid-rows-7 gap-[2px]">
              {w.map((d) => (
                <div
                  key={d.day}
                  title={`${shortDay(d.day)}: ${d.minutes ? hours(d.minutes) : 'no study'}`}
                  className="h-3.5 w-3.5 rounded-[3px] transition-transform duration-150 hover:scale-125"
                  style={{ background: `var(--lvl-${bucket(d.minutes)})` }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <span className="inline-flex items-center gap-1">
          Less
          {[0, 1, 2, 3, 4, 5].map((b) => (
            <span key={b} className="h-3 w-3 rounded-[3px]" style={{ background: `var(--lvl-${b})` }} />
          ))}
          More
        </span>
        <span>0 · up to 15 min · 30 · 60 · 2 h · more</span>
      </div>
      {bw.minutes > 0 && (
        <p className="mt-4 flex items-center gap-2 rounded-lg bg-surface-2/60 px-3 py-2 text-sm">
          <Trophy className="h-4 w-4 shrink-0 text-warn" /> Best week: <span className="font-medium">{shortDay(bw.week)}</span>, {hours(bw.minutes)} over {bw.days} day
          {bw.days === 1 ? '' : 's'}, {bw.questions} questions.
        </p>
      )}
    </Card>
  )
}

function TopicList({ icon, title, subtitle, rows, action = false }: { icon: typeof Trophy; title: string; subtitle: string; rows: TopicProgressRow[]; action?: boolean }) {
  const navigate = useNavigate()
  const focus = useMutation({
    mutationFn: (topic_id: string) => api.post<{ session_id: number }>('/sessions/focus', { topic_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  // Back to the lesson from the lowest level missed lately, then practice.
  const relearn = useMutation({
    mutationFn: (topic_id: string) => api.post<{ session_id: number }>('/sessions/relearn', { topic_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  return (
    <Card>
      <SectionHeader icon={icon} tone={action ? 'rose' : 'emerald'} title={title} subtitle={subtitle} />
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted">{action ? 'Nothing stands out: no topic has several recent misses.' : 'Learn a level to see it here.'}</p>
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {rows.map((r) => (
            <li key={r.topic_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
              <span className={clsx('h-8 w-1 shrink-0 rounded-full', `tone-${trackTone(r.track)}`, 'bg-tone')} aria-hidden />
              <div className="min-w-0 flex-1">
                <Link to={`/topic/${r.topic_id}`} className="font-medium hover:text-accent">{r.name}</Link>
                <p className="text-xs text-muted">
                  {r.track} · {r.confirmed ? `L${r.confirmed} confirmed` : r.learned ? `L${r.learned} learned` : 'not learned yet'}
                  {r.answers > 0 && ` · ${pct(r.right)} right lately`}
                  {action && r.misses !== undefined && ` · ${r.misses} missed`}
                </p>
              </div>
              {action && (
                <div className="flex gap-2">
                  {r.has_notes && (
                    <Link to={`/topic/${r.topic_id}`} className="inline-flex items-center gap-1 text-xs text-muted hover:text-accent">
                      <NotebookPen className="h-3.5 w-3.5" /> Notes
                    </Link>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Read the lesson again from the level you've been missing, then practise it"
                    onClick={() => relearn.mutate(r.topic_id)}
                    loading={relearn.isPending && relearn.variables === r.topic_id}
                  >
                    <RotateCcw className="h-3.5 w-3.5" /> Relearn
                  </Button>
                  <Button size="sm" onClick={() => focus.mutate(r.topic_id)} loading={focus.isPending && focus.variables === r.topic_id}>
                    <Play className="h-3.5 w-3.5" /> Practise
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function Milestones({ p }: { p: ProgressData }) {
  return (
    <Card>
      <SectionHeader icon={Flag} tone="fuchsia" title="Milestones" subtitle="Real steps forward, as they happened." />
      {p.milestones.length === 0 ? (
        <p className="mt-4 text-sm text-muted">Your first one comes with your first learned level.</p>
      ) : (
        <ol className="relative mt-4 space-y-3 before:absolute before:top-3 before:bottom-3 before:left-3.5 before:w-px before:bg-border">
          {p.milestones.map((m) => (
            <li key={m.label} className="relative flex items-center gap-3">
              <span className="tone-fuchsia flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-tone-soft text-tone ring-4 ring-surface">
                <Award className="h-4 w-4" />
              </span>
              <span className="flex-1 text-sm">{m.label}</span>
              <span className="text-xs text-muted">{shortDay(m.day)}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  )
}

/** The chart's numbers as a table, for reading exact values (and screen readers). */
function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  if (!rows.length) return null
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer text-xs text-muted">Show as a table</summary>
      <table className="mt-2 w-full text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-xs text-muted">{head.map((x) => <th key={x} className="py-1 font-medium">{x}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={clsx('border-t border-border')}>
              {r.map((c, j) => <td key={j} className="py-1">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )
}
