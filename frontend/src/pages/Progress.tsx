// Your progress, compared only with your own past: growth that only climbs when you learn,
// accuracy per week, consistency per week (not a streak one missed day breaks), and the topics
// going best and needing work, each with a next step. On the Mac its first screen replays the brain
// lighting up (BrainReplay), and the charts follow below it.

import { CLOUD } from '../mode'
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
  Cell,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { api, type ProgressData, type TopicProgressRow } from '../api'
import { useBrainDrawable } from '../brain/stage'
import { axisTick, ChartTooltip, EndGlow, Fade, GRID, rampAt, shortDay } from '../components/charts'
import { BrainReplay } from '../components/progress/BrainReplay'
import { Button, Card, Loading, PAGE_WIDE, PageError, PageHeader, ProgressBar, SectionHeader, StatTile, TrackBar } from '../components/ui'

const pct = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${Math.round(x * 100)}%`)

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

export function ProgressPage() {
  const progress = useQuery({ queryKey: ['progress'], queryFn: () => api.get<ProgressData>('/progress') })
  const drawable = useBrainDrawable()
  if (progress.isLoading) return <Loading width={PAGE_WIDE} />
  if (progress.error) return <PageError error={progress.error} onRetry={() => progress.refetch()} />
  const p = progress.data!
  const h = p.hero
  const replay = !CLOUD && drawable
  const tiles = (
    <div className={clsx('stagger grid grid-cols-2 gap-4', !replay && 'md:grid-cols-4')}>
      <StatTile icon={GraduationCap} tone="sky" label="Levels learned" value={String(h.learned)} note={`${h.confirmed} confirmed by a spaced review`} />
      <StatTile icon={Clock} tone="sky" label="Study time this week" value={hours(h.this_week.minutes)} note={`${hours(h.last_week.minutes)} last week`} />
      <StatTile icon={CalendarCheck} tone="sky" label="Days studied this week" value={`${h.this_week.days} of 7`} note={`${h.last_week.days} last week`} />
      <StatTile
        icon={Target}
        tone="sky"
        label="Right, last 7 days"
        value={pct(h.right_7d)}
        note={
          h.right_prev_7d === null ? `${h.answers_7d} answers` : <Change now={h.right_7d} before={h.right_prev_7d} format={(x) => pct(x)} />
        }
      />
    </div>
  )
  return (
    <div>
      {replay && <BrainReplay milestones={p.milestones}>{tiles}</BrainReplay>}
      <div className={CLOUD ? 'py-4' : 'mx-auto max-w-6xl px-6 py-8 max-sm:px-4'}>
        {!replay && (
          <>
            <PageHeader icon={TrendingUp} tone="sky" title="Progress" subtitle="How far you've come, compared only with your own past." />
            {tiles}
          </>
        )}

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
            <SectionHeader icon={Mountain} tone="sky" title="Depth by track" subtitle="How deep you’ve gone in each track, out of its target." />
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
            <ProgressBar value={r.median_minutes / longest} className="h-1.5" />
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
  // The two names sit right of where the lines end; one above and one below only when the ends are close.
  const close = !!last && last.learned - last.confirmed < Math.max(4, 0.12 * last.learned)
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={GraduationCap}
        tone="sky"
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
              <Fade id="fade-learned" color="var(--heat-3)" from={0.32} />
              <Fade id="fade-confirmed" color="var(--heat-5)" from={0.16} />
            </defs>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} minTickGap={24} />
            <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} width={32}
              domain={[0, (max: number) => Math.max(5, Math.ceil(max * 1.15))]} />
            <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'var(--muted)', strokeDasharray: '3 3' }} />
            <Legend iconType="plainline" iconSize={14} wrapperStyle={{ fontSize: 12, color: 'var(--muted)' }}
              itemSorter={(item) => (item.value === 'Learned' ? 0 : 1)} />
            <Area type="stepAfter" dataKey="learned" name="Learned" stroke="var(--heat-4)" strokeWidth={1.5} fill="url(#fade-learned)"
              dot={<EndGlow count={p.growth.length} color="var(--heat-4)" />} activeDot={{ r: 3.5, fill: 'var(--heat-5)', strokeWidth: 0 }}
              isAnimationActive={false} label={<EndLabel count={p.growth.length} text="Learned" dy={close ? -6 : 4} />} />
            <Area type="stepAfter" dataKey="confirmed" name="Confirmed by review" stroke="var(--heat-5)" strokeWidth={1.5}
              fill="url(#fade-confirmed)" dot={<EndGlow count={p.growth.length} color="var(--heat-5)" />}
              activeDot={{ r: 3.5, fill: 'var(--heat-6)', strokeWidth: 0 }} isAnimationActive={false}
              label={<EndLabel count={p.growth.length} text="Confirmed" dy={close ? 14 : 4} />} />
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
function EndLabel({ x, y, index, count, text, dy }: { x?: number; y?: number; index?: number; count: number; text: string; dy: number }) {
  if (index !== count - 1 || x === undefined || y === undefined) return null
  return (
    <text x={x + 12} y={y + dy} fill="var(--muted)" fontSize={11}>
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
        tone="sky"
        title="Right first time, by week"
        subtitle={`Your first try at each question (not pretests or diagnostics). Around ${target}–85% is the sweet spot: hard enough to be learning.`}
      />
      <div className="mt-4 h-56">
        <ResponsiveContainer>
          <BarChart data={data} barCategoryGap={2}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="week" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} minTickGap={16} />
            <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={axisTick}
              axisLine={false} tickLine={false} width={40} />
            <Tooltip
              cursor={{ fill: 'var(--surface-2)' }}
              content={<ChartTooltip labelFormat={(l) => `Week of ${shortDay(l)}`}
                format={(v, row) => `${v}% of ${row.count} question${row.count === 1 ? '' : 's'}`} />}
            />
            <ReferenceLine y={target} stroke="var(--border-strong)" strokeDasharray="4 4"
              label={{ value: 'right', position: 'insideTopRight', fill: 'var(--muted)', fontSize: 11 }} />
            {/* Hotter the more you got right. */}
            <Bar dataKey="value" name="Right first time" maxBarSize={28} isAnimationActive={false}>
              {data.map((w) => (
                <Cell key={w.week} fill={rampAt((w.value ?? 0) / 100)} />
              ))}
            </Bar>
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
      <SectionHeader icon={CalendarCheck} tone="sky" title="Consistency" subtitle="Study time each day, last 12 weeks. A missed day is fine; it's the weeks that count." />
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
                  className="h-3.5 w-3.5 rounded-[1px] transition-transform duration-150 hover:scale-125"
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
            <span key={b} className="h-3 w-3 rounded-[1px]" style={{ background: `var(--lvl-${b})` }} />
          ))}
          More
        </span>
        <span>0 · up to 15 min · 30 · 60 · 2 h · more</span>
      </div>
      {bw.minutes > 0 && (
        <p className="mt-4 flex items-center gap-2 border-l border-heat-4 bg-surface-2/60 px-3 py-2 text-sm">
          <Trophy className="h-4 w-4 shrink-0 text-heat-5" /> Best week: <span className="font-medium">{shortDay(bw.week)}</span>, {hours(bw.minutes)} over {bw.days} day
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
              {/* Its heat: the deeper it's confirmed, the hotter; what needs work is marked as such. */}
              <span
                className={clsx('h-8 w-[3px] shrink-0', action && 'bg-bad/70')}
                style={action ? undefined : { background: rampAt((r.confirmed || r.learned) / 5) }}
                aria-hidden
              />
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
                  {!CLOUD && <><Button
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
                  </Button></>}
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
      <SectionHeader icon={Flag} tone="sky" title="Milestones" subtitle="Real steps forward, as they happened." />
      {p.milestones.length === 0 ? (
        <p className="mt-4 text-sm text-muted">Your first one comes with your first learned level.</p>
      ) : (
        <ol className="relative mt-4 space-y-3 before:absolute before:top-3 before:bottom-3 before:left-3.5 before:w-px before:bg-border">
          {p.milestones.map((m) => (
            <li key={m.label} className="relative flex items-center gap-3">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center border border-heat-4/60 bg-bg text-heat-5">
                <Award className="h-4 w-4" />
              </span>
              <span className="flex-1 text-sm">{m.label}</span>
              <span className="font-mono text-xs text-muted">{shortDay(m.day)}</span>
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
