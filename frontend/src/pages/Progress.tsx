// Your progress, compared only with your own past: growth that only climbs when you learn,
// accuracy per week, consistency per week (not a streak one missed day breaks), and the topics
// going best and needing work, each with a next step. On the Mac its first screen replays the brain
// lighting up (BrainReplay), and the charts follow below it.

import { useKept } from '../kept'
import { CLOUD } from '../mode'
import { plural } from '../text'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import clsx from 'clsx'
import { Anchor, Award, CalendarCheck, Clock, Flag, GraduationCap, LifeBuoy, ListChecks, Mountain, NotebookPen, Play, RotateCcw, Snail, Sparkles, Sunrise, Target, Timer, TrendingUp, Trophy } from 'lucide-react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { PageTabs } from '../components/PageTabs'
import { StatsPage } from './Stats'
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
import { kindLabel } from '../labels'
import { api, type HardLevel, type ProgressData, type Right, type TopicProgressRow } from '../api'
import { useBrainDrawable } from '../brain/stage'
import { axisTick, ChartBox, DataTable, ChartTooltip, EndGlow, Fade, GRADUATION, GRID, rampAt, seamHalo, shortDay } from '../components/charts'
import { BrainReplay } from '../components/progress/BrainReplay'
import { Button, Card, ErrorBox, Loading, PAGE_WIDE, PageError, PageHeader, ProgressBar, ROW, ROW_ABOVE, ROW_LINK, SectionHeader, StatTile, TrackBar } from '../components/ui'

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

const PROGRESS_TABS = [
  { to: '/progress', label: 'Growth', end: true },
  { to: '/progress/memory', label: 'Memory and calibration' },
]

/** Progress: how far you've come (Growth) and how well it's held (Memory, the old Stats page), as tabs
 * with their own addresses. What it cost is in Settings, beside the budget. The phone shows Growth alone. */
export function ProgressHub() {
  const { tab } = useParams()
  const page = tab === undefined ? <ProgressPage /> : tab === 'memory' ? <StatsPage part="memory" /> : null
  if (tab === 'spend') return <Navigate to="/settings/spending" replace /> // spend moved beside the budget
  if (!page) return <Navigate to="/progress" replace />
  return (
    <>
      <PageTabs label="Progress" tabs={PROGRESS_TABS} wide />
      {page}
    </>
  )
}

export function ProgressPage() {
  const progress = useQuery({ queryKey: ['progress'], queryFn: () => api.get<ProgressData>('/progress') })
  const replay = useBrainDrawable() && !CLOUD
  if (progress.isLoading) return <Loading shape={replay ? 'split' : 'page'} width={PAGE_WIDE} />
  if (progress.error) return <PageError error={progress.error} onRetry={() => progress.refetch()} />
  const p = progress.data!
  const h = p.hero
  const tiles = (
    <div className={clsx('stagger grid grid-cols-2 gap-4', replay ? '[&>:last-child]:col-span-2' : 'md:grid-cols-3')}>
      <StatTile icon={GraduationCap} label="Levels learned" value={String(h.learned)} note={`${h.confirmed} confirmed by a spaced review`} />
      <StatTile icon={Clock} label="Study time this week" value={hours(h.this_week.minutes)} note={`${hours(h.last_week.minutes)} last week`} />
      <StatTile
        icon={Target}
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
      <div className={CLOUD ? 'py-4' : PAGE_WIDE}>
        {!replay && (
          <>
            <PageHeader icon={TrendingUp} title="Progress" subtitle="How far you've come, compared only with your own past." />
            {tiles}
          </>
        )}

        <GrowthChart p={p} />

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <AccuracyChart p={p} />
          <Consistency p={p} />
        </div>

        <Lasting lasting={p.lasting} />

        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <TopicList icon={Trophy} title="Going best" subtitle="Deepest confirmed levels, then accuracy." rows={p.best} />
          <TopicList icon={LifeBuoy} title="Needs work" subtitle="Most misses in the last 30 days (confident misses count double)." rows={p.worst} action />
        </div>

        {p.hard.length > 0 && <HardLevels rows={p.hard} />}

        <div className="mt-6 grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <SectionHeader icon={Mountain} title="Depth by track" subtitle="How deep you’ve gone in each track, out of its target." />
            <div className="mt-5 grid gap-x-6 gap-y-3.5 sm:grid-cols-2">
              {p.tracks.map((t) => (
                <TrackBar key={t.track_id} name={t.name} value={t.depth_fraction} right={pct(t.depth_fraction)}
                  title={`${t.done} of ${t.total} topics at target`} />
              ))}
            </div>
          </Card>
          <Milestones p={p} />
        </div>

        <Forecast p={p} />
        <FunFacts p={p} />
        <TimeByKind p={p} />
      </div>
    </div>
  )
}

/** A number of weeks as words: "about 6 weeks", "about 14 months", "about 3 years". */
export function horizon(weeks: number | null): string {
  if (weeks === null) return 'not yet known'
  if (weeks === 0) return 'reached'
  if (weeks < 9) return `about ${plural(Math.max(1, Math.round(weeks)), 'week')}`
  const months = Math.round(weeks / 4.35)
  if (months <= 24) return `about ${plural(months, 'month')}`
  return `about ${plural(Math.round(weeks / 52.18), 'year')}`
}

/** Two horizons as one: "about 5–8 weeks", or "about 6 weeks to 5 months" across units. */
export function horizonRange(soon: number | null, late: number | null): string {
  if (soon === null || late === null) return 'not yet known'
  const a = horizon(soon)
  const b = horizon(late)
  if (a === b) return a
  const [, n1, unit1] = a.match(/^about (\d+) (\w+?)s?$/) ?? []
  const [, n2, unit2] = b.match(/^about (\d+) (\w+?)s?$/) ?? []
  if (unit1 && unit1 === unit2) return `about ${n1}–${n2} ${unit2}s`
  return `${a} to ${b.replace(/^about /, '')}`
}

/** Weeks to learn `levels` at `minutesPerLevel`, studying `weeklyMinutes` a week. */
export function weeksAt(levels: number, minutesPerLevel: number | null, weeklyMinutes: number): number | null {
  if (levels <= 0) return 0
  if (!minutesPerLevel || !(weeklyMinutes > 0)) return null
  return Math.round(((levels * minutesPerLevel) / weeklyMinutes) * 10) / 10
}

/** "3", "2-3", "2–3" or "2 to 3" hours a week, lowest first; null for anything else. */
export function parseHours(text: string): [number, number] | null {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s*(?:(?:-|–|—|to)\s*(\d+(?:\.\d+)?))?$/i)
  if (!m) return null
  const a = Number(m[1])
  const b = m[2] === undefined ? a : Number(m[2])
  if (!(a > 0) || !(b > 0)) return null
  return a <= b ? [a, b] : [b, a]
}

/** An hour of the day, 0-23, as "8 pm". */
export function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12
  return `${h} ${hour < 12 ? 'am' : 'pm'}`
}

/** How long until every target (the depth plan's, if you have one): at your recent pace and at your weekly target. */
function Forecast({ p }: { p: ProgressData }) {
  const f = p.forecast
  if (!f || f.levels_left === 0) return null
  const names = new Map(p.tracks.map((t) => [t.track_id, t.name]))
  const acc = p.practice_accuracy
  return (
    <Card className="mt-6">
      <SectionHeader icon={TrendingUp} title="Ahead" subtitle={`${f.levels_left} levels to every target. From the last four weeks: ${f.per_week} levels a week.`} />
      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <div>
          <p className="eyebrow text-muted">at your recent pace</p>
          <p className="mt-1 font-display text-xl font-medium">{horizon(f.weeks_at_pace)}</p>
        </div>
        <div>
          <p className="eyebrow text-muted">at your weekly target</p>
          <p className="mt-1 font-display text-xl font-medium">{horizon(f.weeks_at_target)}</p>
          {f.minutes_per_level && <p className="text-xs text-muted">about {f.minutes_per_level} minutes a level lately</p>}
        </div>
        <div>
          <p className="eyebrow text-muted">practice right lately</p>
          <p className="mt-1 font-display text-xl font-medium">{acc.recent === null ? 'not enough yet' : `${Math.round(acc.recent * 100)}%`}</p>
          <p className="text-xs text-muted">aim: about {Math.round(acc.aim * 100)}%; questions get easier or harder to keep you near it</p>
        </div>
      </div>
      <TrackFinish p={p} names={names} />
      <ul className="mt-5 space-y-1 text-sm">
        {f.tracks.slice(0, 6).map((t) => (
          <li key={t.track_id} className="flex justify-between gap-4">
            <span>{names.get(t.track_id) ?? t.track_id}</span>
            <span className="font-mono text-xs text-muted">{t.levels_left} levels · {horizon(t.weeks)}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

const HOURS_KEY = 'tutor.progressHours'

function savedHours(): string {
  try {
    return localStorage.getItem(HOURS_KEY) ?? '2-3'
  } catch {
    return '2-3'
  }
}

/** One track's finish: the one you've learned most in lately (or any you pick), at today's rate,
 * at your weekly target, and at hours a week you type. Uses your recent minutes per level. */
function TrackFinish({ p, names }: { p: ProgressData; names: Map<string, string> }) {
  const f = p.forecast
  const [picked, setPicked] = useKept<string | null>('finish', null)
  const [typed, setTyped] = useState(savedHours)
  const row = f.tracks.find((t) => t.track_id === (picked ?? f.default_track)) ?? f.tracks[0]
  if (!row) return null
  const range = parseHours(typed)
  const type = (v: string) => {
    setTyped(v)
    try {
      localStorage.setItem(HOURS_KEY, v)
    } catch {
      // Not remembered: fine.
    }
  }
  return (
    <section aria-label="Finishing one track" className="mt-5 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex min-w-0 max-w-full items-center gap-2 text-sm">
          Track
          <select className="field min-w-0 max-w-full truncate px-2 py-1" value={row.track_id} onChange={(e) => setPicked(e.target.value)}>
            {f.tracks.map((t) => (
              <option key={t.track_id} value={t.track_id}>
                {names.get(t.track_id) ?? t.track_id}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-muted">
          {plural(row.levels_left, 'level')} left · {plural(row.recent, 'level')} learned in the last four weeks
        </p>
      </div>
      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        <div>
          <p className="eyebrow text-muted">at today's rate</p>
          <p className="mt-1 font-display text-xl font-medium">
            {f.minutes_today ? horizon(weeksAt(row.levels_left, f.minutes_per_level, f.minutes_today * 7)) : 'study today to see'}
          </p>
          <p className="text-xs text-muted">{f.minutes_today} min so far today, as if every day were like it</p>
        </div>
        <div>
          <p className="eyebrow text-muted">at your weekly target</p>
          <p className="mt-1 font-display text-xl font-medium">{horizon(weeksAt(row.levels_left, f.minutes_per_level, f.weekly_minutes))}</p>
          <p className="text-xs text-muted">
            {f.weekly_minutes % 60 ? hours(f.weekly_minutes) : `${f.weekly_minutes / 60} h`} a week{!CLOUD && <> · <Link to="/plan/rhythm" className="underline">change</Link></>}
          </p>
        </div>
        <div>
          <label className="eyebrow flex items-center gap-1.5 text-muted">
            at
            <input
              aria-label="Hours a week"
              className="field w-16 px-1.5 py-0.5 text-center normal-case"
              value={typed}
              onChange={(e) => type(e.target.value)}
            />
            hours a week
          </label>
          <p className="mt-1 font-display text-xl font-medium">
            {range
              ? horizonRange(weeksAt(row.levels_left, f.minutes_per_level, range[1] * 60), weeksAt(row.levels_left, f.minutes_per_level, range[0] * 60))
              : 'type hours, like 2-3'}
          </p>
        </div>
      </div>
      {!f.minutes_per_level && <p className="mt-2 text-xs text-muted">Not yet known until you've learned a level or two in the last four weeks.</p>}
    </section>
  )
}

/** A few all-time numbers, for fun: time studied, questions answered, streaks, and your best hour. */
function FunFacts({ p }: { p: ProgressData }) {
  const x = p.facts
  if (!x || !x.questions) return null
  return (
    <Card className="mt-6">
      <SectionHeader icon={Sparkles} title="Fun facts" subtitle="All time." />
      <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile icon={Clock} label="Time studied" value={hours(x.total_minutes)} note={`across ${plural(x.study_days, 'day')}`} />
        <StatTile icon={ListChecks} label="Questions answered" value={x.questions.toLocaleString()} note={`${pct(x.first_right)} right first go`} />
        <StatTile icon={CalendarCheck} label="Longest streak" value={plural(x.longest_streak, 'day')} note={`now ${plural(x.current_streak, 'day')}`} />
        {x.best_hour && (
          <StatTile icon={Sunrise} label="Your best hour" value={hourLabel(x.best_hour.hour)}
            note={`${pct(x.best_hour.right)} right first go then, over ${x.best_hour.answers} answers`} />
        )}
      </div>
    </Card>
  )
}

/** Typical minutes per answer for each kind of question: slow formats with low scores stand out. */
function TimeByKind({ p }: { p: ProgressData }) {
  const rows = p.time_by_kind
  if (!rows.length) return null
  const longest = Math.max(...rows.map((r) => r.median_minutes), 1)
  return (
    <Card className="mt-6">
      <SectionHeader icon={Timer} title="Time per answer" subtitle="Typical minutes per answer for each kind of question, last 30 days." />
      <ul className="mt-4 space-y-2.5">
        {rows.map((r) => (
          <li key={r.kind} className="grid grid-cols-[9rem_1fr_auto] items-center gap-3 text-sm max-sm:grid-cols-[7rem_1fr]">
            <span className="truncate">{kindLabel(r.kind)}</span>
            <ProgressBar value={r.median_minutes / longest} className="h-1.5" />
            <span className="text-xs text-muted tabular-nums max-sm:col-span-2">
              {r.median_minutes} min · {pct(r.right)} right · {plural(r.answers, 'answer')}
            </span>
          </li>
        ))}
      </ul>
      <DataTable
        caption="Time per answer by kind of question"
        head={['Kind', 'Typical minutes', 'Right', 'Answers']}
        rows={rows.map((r) => [kindLabel(r.kind), r.median_minutes, pct(r.right), r.answers])}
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
        title="Levels learned"
        subtitle={
          <>
            Every topic level you've learned, and how many have held up at a spaced review. The gap is what reviews still
            have to confirm.
            {p.estimated_until && ` Some dates up to ${shortDay(p.estimated_until)} are worked out from your past answers.`}
          </>
        }
      />
      <ChartBox className="mt-4 h-64" summary={last ? `Levels learned over time: ${last.learned} learned now, ${last.confirmed} confirmed by review.` : 'Levels learned over time: none yet.'}>
        <ResponsiveContainer>
          <AreaChart data={p.growth} margin={{ right: 72, top: 8 }}>
            <defs>
              <Fade id="fade-learned" color="var(--heat-2)" from={0.34} />
              <Fade id="fade-confirmed" color="var(--heat-3)" from={0.16} />
            </defs>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={GRADUATION} tickSize={4} minTickGap={24} />
            <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} width={32}
              domain={[0, (max: number) => Math.max(5, Math.ceil(max * 1.15))]} />
            <Tooltip content={<ChartTooltip />} cursor={{ stroke: 'var(--muted)', strokeDasharray: '3 3' }} />
            <Legend iconType="plainline" iconSize={14} wrapperStyle={{ fontSize: 12, color: 'var(--muted)' }}
              itemSorter={(item) => (item.value === 'Learned' ? 0 : 1)} />
            <Area type="stepAfter" dataKey="learned" {...seamHalo('var(--heat-3)')} />
            <Area type="stepAfter" dataKey="confirmed" {...seamHalo('var(--heat-4)')} />
            <Area type="stepAfter" dataKey="learned" name="Learned" stroke="var(--heat-3)" strokeWidth={1.25} fill="url(#fade-learned)"
              dot={<EndGlow count={p.growth.length} color="var(--heat-3)" />} activeDot={{ r: 3.5, fill: 'var(--heat-3)', strokeWidth: 0 }}
              isAnimationActive={false} label={<EndLabel count={p.growth.length} text="Learned" dy={close ? -6 : 4} />} />
            <Area type="stepAfter" dataKey="confirmed" name="Confirmed by review" stroke="var(--heat-4)" strokeWidth={1.25}
              fill="url(#fade-confirmed)" dot={<EndGlow count={p.growth.length} color="var(--heat-4)" />}
              activeDot={{ r: 3.5, fill: 'var(--heat-4)', strokeWidth: 0 }} isAnimationActive={false}
              label={<EndLabel count={p.growth.length} text="Confirmed" dy={close ? 14 : 4} />} />
          </AreaChart>
        </ResponsiveContainer>
      </ChartBox>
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
    <text x={x + 12} y={y + dy} fill="var(--muted)" fontSize={12}>
      {text}
    </text>
  )
}

/** The accuracy chart in words: the latest week against the target. */
function accuracySummary(p: ProgressData, target: number): string {
  const weeks = p.accuracy_weekly.filter((w) => w.count && w.right !== null)
  const lastWeek = weeks[weeks.length - 1]
  if (!lastWeek) return 'Right first time by week: no answers yet.'
  return `Right first time by week, against a target of ${target}%: latest week ${pct(lastWeek.right)} of ${lastWeek.count} questions, over ${weeks.length} weeks with answers.`
}

function AccuracyChart({ p }: { p: ProgressData }) {
  const data = p.accuracy_weekly.map((w) => ({ ...w, value: w.right === null ? null : Math.round(w.right * 100) }))
  const target = Math.round(p.correct_score * 100)
  return (
    <Card>
      <SectionHeader
        icon={Target}
        title="Right first time, by week"
        subtitle={`Your first try at each question (not pretests or diagnostics). Around ${target}% or a little above is the sweet spot: hard enough to be learning.`}
      />
      <ChartBox className="mt-4 h-56" summary={accuracySummary(p, target)}>
        <ResponsiveContainer>
          <BarChart data={data} barCategoryGap={2}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="week" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={GRADUATION} tickSize={4} minTickGap={16} />
            <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={axisTick}
              axisLine={false} tickLine={false} width={40} />
            <Tooltip
              cursor={{ fill: 'var(--surface-2)' }}
              content={<ChartTooltip labelFormat={(l) => `Week of ${shortDay(l)}`}
                format={(v, row) => `${v}% of ${plural(Number(row.count), 'question')}`} />}
            />
            <ReferenceLine y={target} stroke="var(--border-strong)" strokeDasharray="4 4"
              label={{ value: 'right', position: 'insideTopRight', fill: 'var(--muted)', fontSize: 12 }} />
            {/* Hotter the more you got right. */}
            <Bar dataKey="value" name="Right first time" maxBarSize={28} isAnimationActive={false}>
              {data.map((w) => (
                <Cell key={w.week} fill={rampAt((w.value ?? 0) / 100)} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </ChartBox>
      <DataTable
        caption="Right first time by week"
        head={['Week of', 'Right', 'Questions']}
        rows={p.accuracy_weekly.filter((w) => w.count).map((w) => [shortDay(w.week), pct(w.right), w.count])}
      />
    </Card>
  )
}

const share = (s: Right) => (s.count ? `${pct(s.right)} of ${s.count}` : '–')

/** What the levels learned since the rules changed say about those rules, once there are enough to tell. */
function verdict({ before, after, aim, enough }: ProgressData['lasting']): string {
  const question = before.count ? 'whether the stricter rules work' : 'whether your levels last'
  if (!after.count) return `0 of about ${enough} reviews: that many will say ${question}`
  if (after.count < enough) return `of ${plural(after.count, 'review')} so far: about ${enough} will say ${question}`
  if (after.right! < aim) return `of ${after.count} reviews, under ${pct(aim)}: a level should take more right answers to learn`
  return `of ${after.count} reviews: ${before.count ? 'the stricter rules work, so they can stay' : 'your levels last'}`
}

/** Do your levels last: how often each one's first written review was right. Levels learned since the rules for
 * learning one got stricter are what's judged; the ones from before, if you have any, are there to compare. */
export function Lasting({ lasting }: { lasting: ProgressData['lasting'] }) {
  const { aim, since, before, after, levels } = lasting
  if (!before.count && !after.count) return null
  const compare = before.count > 0
  const day = shortDay(since)
  const target = Math.round(aim * 100)
  const seen = levels.filter((l) => l.before.count || l.after.count)
  const words = (which: 'before' | 'after') => seen.filter((l) => l[which].count).map((l) => `L${l.level} ${share(l[which])}`).join(', ') || 'none yet'
  const data = levels.map((l) => ({
    level: `L${l.level}`,
    before: l.before.right === null ? null : Math.round(l.before.right * 100), beforeCount: l.before.count,
    after: l.after.right === null ? null : Math.round(l.after.right * 100), afterCount: l.after.count,
  }))
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Anchor}
        title="Do your levels last?"
        subtitle={`How often you're right the first time a level you've learned comes back with no options to pick from. The aim is ${target}%.`}
      />
      <div className="mt-4 grid gap-6 lg:grid-cols-3">
        <div className="space-y-5">
          <div>
            <p className="eyebrow text-muted">{compare ? `learned since ${day.toLowerCase()}` : 'so far'}</p>
            <p className="mt-1 font-display text-xl font-medium">{after.count ? pct(after.right) : 'none yet'}</p>
            <p className="text-xs text-muted">{verdict(lasting)}</p>
          </div>
          {compare && (
            <div>
              <p className="eyebrow text-muted">learned before</p>
              <p className="mt-1 font-display text-xl font-medium">{pct(before.right)}</p>
              <p className="text-xs text-muted">of {plural(before.count, 'review')}, under the easier rules</p>
            </div>
          )}
        </div>
        <div className="lg:col-span-2">
          <ChartBox
            className="h-56"
            summary={`Right at the first written review, by level, against an aim of ${target}%. ${compare ? `Levels learned before ${day}: ${words('before')}. Since: ` : ''}${words('after')}.`}
          >
            <ResponsiveContainer>
              <BarChart data={data} barGap={2}>
                <CartesianGrid {...GRID} />
                <XAxis dataKey="level" tick={axisTick} axisLine={false} tickLine={GRADUATION} tickSize={4} />
                <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} tick={axisTick}
                  axisLine={false} tickLine={false} width={40} />
                <Tooltip
                  cursor={{ fill: 'var(--surface-2)' }}
                  content={<ChartTooltip labelFormat={(l) => `Level ${l.slice(1)}`}
                    format={(v, row, key) => `${v}% of ${plural(Number(row[`${key}Count`]), 'review')}`} />}
                />
                {compare && (
                  <Legend iconType="square" iconSize={9} wrapperStyle={{ fontSize: 12 }} formatter={(name) => <span className="text-muted">{name}</span>} />
                )}
                {/* The ones from before are context, so they're grey. */}
                {compare && (
                  <Bar dataKey="before" name={`Learned before ${day}`} fill="color-mix(in oklab, var(--muted) 70%, var(--surface))"
                    maxBarSize={24} isAnimationActive={false} />
                )}
                <Bar dataKey="after" name={compare ? 'Since' : 'Right'} fill="var(--accent)" maxBarSize={24} isAnimationActive={false} />
                <ReferenceLine y={target} stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="6 4"
                  label={{ value: `aim ${target}%`, position: 'insideTopRight', fill: 'var(--muted)', fontSize: 12 }} />
              </BarChart>
            </ResponsiveContainer>
          </ChartBox>
          <DataTable
            caption="Right at the first written review, by level"
            head={['Level', ...(compare ? [`Before ${day}`, 'Since'] : ['Right'])]}
            rows={[...seen.map((l) => ({ name: `L${l.level}`, ...l })), { name: 'All', before, after }]
              .map((r) => [r.name, ...(compare ? [share(r.before)] : []), share(r.after)])}
          />
        </div>
      </div>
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
      <SectionHeader icon={CalendarCheck} title="Consistency" subtitle="Study time each day, last 12 weeks. A missed day is fine; it's the weeks that count." />
      <div className="mt-4 flex gap-3 overflow-x-auto">
        <div className="grid grid-rows-7 gap-[2px] pt-0 text-micro leading-3 text-muted" aria-hidden>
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
        <span>minutes studied in a day: none, up to 15, 30, 60, 2 hours, more</span>
      </div>
      {bw.minutes > 0 && (
        <p className="mt-4 flex items-center gap-2 border-l border-heat-4 bg-surface-2/60 px-3 py-2 text-sm">
          <Trophy className="h-4 w-4 shrink-0 text-heat-5" />
          <span>
            Best week: <span className="font-medium">{shortDay(bw.week)}</span>, {hours(bw.minutes)} over {plural(bw.days, 'day')},{' '}
            {plural(bw.questions, 'question')}.
          </span>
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
      <SectionHeader icon={icon} tone={action ? 'bad' : 'good'} title={title} subtitle={subtitle} />
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted">{action ? 'Nothing stands out: no topic has several recent misses.' : 'Learn a level to see it here.'}</p>
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {rows.map((r) => (
            <li key={r.topic_id} className={clsx(ROW, '-mx-2 flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2.5')}>
              {/* Its heat: the deeper it's confirmed, the hotter; what needs work is marked as such. */}
              <span
                className={clsx('h-8 w-[3px] shrink-0', action && 'bg-bad/70')}
                style={action ? undefined : { background: rampAt((r.confirmed || r.learned) / 5) }}
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <Link to={`/topic/${r.topic_id}`} className={ROW_LINK}>{r.name}</Link>
                <p className="text-xs text-muted">
                  {r.track} · {r.confirmed ? `L${r.confirmed} confirmed` : r.learned ? `L${r.learned} learned` : 'not learned yet'}
                  {r.answers > 0 && ` · ${pct(r.right)} right lately`}
                  {action && r.misses !== undefined && ` · ${r.misses} missed`}
                </p>
              </div>
              {action && (
                <div className={clsx(ROW_ABOVE, 'flex gap-2')}>
                  {r.has_notes && (
                    <Link to={`/topic/${r.topic_id}`} className="inline-flex items-center gap-1 text-xs text-muted hover:text-accent">
                      <NotebookPen className="h-3.5 w-3.5" /> Notes
                    </Link>
                  )}
                  {!CLOUD && <><Button
                    size="sm"
                    variant="ghost"
                    tip="Read the lesson again from the level you've been missing, then practise it"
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

/** Levels ramping more slowly: re-taught after one bad day, in smaller steps, learned once right
 * again on a later day. Un-flagging one (on the Mac) puts it back on the usual ramp. */
function HardLevels({ rows }: { rows: HardLevel[] }) {
  const qc = useQueryClient()
  const unflag = useMutation({
    meta: { inline: true },
    mutationFn: (h: HardLevel) => api.put(`/topics/${h.topic_id}/levels/${h.level}/hard`, { on: false }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['progress'] }),
  })
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Snail}
        tone="warn"
        title="Taking it slower"
        subtitle="Levels that haven't settled: each is re-taught after one bad day, in smaller steps, and counts as learned once it's right again on a later day."
      />
      {unflag.error && <div className="mt-4"><ErrorBox error={unflag.error} /></div>}
      <ul className="mt-4 divide-y divide-border">
        {rows.map((h) => (
          <li key={`${h.topic_id}:${h.level}`} className={clsx(ROW, '-mx-2 flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2.5')}>
            <div className="min-w-48 flex-1">
              <Link to={`/topic/${h.topic_id}`} className={ROW_LINK}>{h.name} L{h.level}</Link>
              <p className="text-xs text-muted">{h.track} · {h.reason}</p>
            </div>
            {!CLOUD && (
              <div className={ROW_ABOVE}>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => unflag.mutate(h)}
                  loading={unflag.isPending && unflag.variables === h}
                >
                  Back to the usual pace
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Milestones({ p }: { p: ProgressData }) {
  return (
    <Card>
      <SectionHeader icon={Flag} title="Milestones" subtitle="Real steps forward, as they happened." />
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
