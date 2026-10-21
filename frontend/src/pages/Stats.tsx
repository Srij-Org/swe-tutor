import { useQuery } from '@tanstack/react-query'
import { BarChart3, Brain, Coins, Flame, Gauge, ListChecks, Mountain, Receipt, Repeat, TrendingDown, Wallet } from 'lucide-react'
import { Link } from 'react-router'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, type Stats } from '../api'
import { Card, ErrorBox, Loading, PageHeader, SectionHeader, StatTile, TrackBar } from '../components/ui'

const PURPOSE_LABEL: Record<string, string> = {
  generate_items: 'Writing questions',
  generate_diagnostic: 'Diagnostic questions',
  lesson: 'Lessons',
  tutor: 'Tutor chat',
  grade: 'Grading',
  grade_deep: 'Grading (deep)',
  resources: 'Finding resources',
  projects: 'Project proposals',
  code_review: 'Code reviews',
  curriculum_research: 'Curriculum research',
  batch: 'Overnight stock-up (half price)',
  breakdown: "Question breakdowns ('New to me')",
  catchup_plan: 'Catch-up plans',
  note_check: 'Checking your notes',
}

const axisTick = { fill: 'var(--muted)', fontSize: 11 }

function shortDay(iso: string) {
  const d = new Date(iso + 'T00:00:00')
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function Fade({ id, color, from = 1, to = 0.45 }: { id: string; color: string; from?: number; to?: number }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={color} stopOpacity={from} />
      <stop offset="100%" stopColor={color} stopOpacity={to} />
    </linearGradient>
  )
}

function ChartTooltip({ active, payload, label, money }: { active?: boolean; payload?: { name: string; value: number; color: string }[]; label?: string; money?: boolean }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg border border-border bg-surface/95 px-3 py-2 text-xs shadow-lift backdrop-blur">
      <p className="mb-1 font-medium">{label ? shortDay(label) : ''}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-muted">
          <span className="h-2 w-2 rounded-sm" style={{ background: p.color }} />
          {p.name}: <span className="text-text">{money ? `$${p.value.toFixed(3)}` : p.value}</span>
        </p>
      ))}
    </div>
  )
}

export function StatsPage() {
  const stats = useQuery({ queryKey: ['stats'], queryFn: () => api.get<Stats>('/stats') })
  if (stats.isLoading) return <Loading />
  if (stats.error) return <div className="p-8"><ErrorBox error={stats.error} /></div>
  const s = stats.data!
  const q30 = s.activity.reduce((n, d) => n + d.questions, 0)
  const activity = s.activity.map((d) => ({ day: d.day, 'New learning': d.questions - d.reviews, Reviews: d.reviews }))
  const pct = (x: number | null) => (x === null ? '-' : `${Math.round(x * 100)}%`)
  const maxWeak = Math.max(1, ...s.weak_spots.map((w) => w.weight))
  const maxSpend = Math.max(1e-9, ...Object.values(s.spend.by_purpose))

  return (
    <div className="mx-auto max-w-6xl px-6 py-8">
      <PageHeader
        icon={BarChart3}
        tone="sky"
        title="Stats"
        subtitle={
          <>
            Whether your confidence matches your results, memory and costs. For how far you've come, see{' '}
            <Link to="/progress" className="text-accent hover:underline">Progress</Link>.
          </>
        }
      />

      <div className="stagger grid grid-cols-2 gap-4 md:grid-cols-5">
        <StatTile icon={Flame} tone="amber" label="Streak" value={`${s.streak} day${s.streak === 1 ? "" : "s"}`} />
        <StatTile icon={ListChecks} tone="indigo" label="Questions, last 30 days" value={q30.toLocaleString()} />
        <StatTile icon={Repeat} tone="emerald" label="Review success, 30 days" value={pct(s.retention.review_success)} note={`${s.retention.reviews_30d} reviews`} />
        <StatTile icon={Brain} tone="violet" label="Average recall probability" value={pct(s.retention.avg_retrievability)} note={`${s.retention.units} memory units`} />
        <StatTile icon={Wallet} tone="sky" label="Spend this month" value={`$${s.spend.month_total.toFixed(2)}`} note={`of $${s.budget.budget.toFixed(0)} budget`} />
      </div>

      <Card className="mt-6">
        <SectionHeader icon={ListChecks} tone="indigo" title="Questions per day" subtitle="New learning vs reviews over the last 30 days." />
        <div className="mt-4 h-64">
          <ResponsiveContainer>
            <BarChart data={activity} barCategoryGap={2}>
              <defs>
                <Fade id="fade-new" color="var(--series-1)" from={0.95} to={0.6} />
                <Fade id="fade-reviews" color="var(--series-2)" from={1} to={0.7} />
              </defs>
              <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
              <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} interval={4} />
              <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} width={32} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: 'var(--surface-2)' }} />
              <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12, color: 'var(--muted)' }} />
              <Bar dataKey="New learning" stackId="a" fill="url(#fade-new)" maxBarSize={18} stroke="var(--surface)" strokeWidth={1} />
              <Bar dataKey="Reviews" stackId="a" fill="url(#fade-reviews)" maxBarSize={18} radius={[4, 4, 0, 0]} stroke="var(--surface)" strokeWidth={1} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <SectionHeader
            icon={Gauge}
            tone="fuchsia"
            title="Confidence calibration"
            subtitle="Your accuracy at each confidence level. The dashed mark is where a well-calibrated learner would be. Bars short of the mark mean overconfidence."
          />
          <div className="mt-5 space-y-4">
            {s.calibration.map((c) => (
              <div key={c.confidence} title={`${c.count} answers`}>
                <div className="mb-1 flex justify-between text-sm">
                  <span>{c.label}</span>
                  <span className="text-muted">
                    {c.accuracy === null ? 'no data' : `${Math.round(c.accuracy * 100)}% correct`} · {c.count}
                  </span>
                </div>
                <div className="relative h-3 rounded-full bg-surface-2">
                  {c.accuracy !== null && (
                    <div
                      className="h-full rounded-full bg-linear-to-r from-hue-fuchsia/50 to-hue-fuchsia transition-[width] duration-700"
                      style={{ width: `${c.accuracy * 100}%` }}
                    />
                  )}
                  <div
                    className="absolute -top-1 h-5 border-l-2 border-dashed border-text/60"
                    style={{ left: `${c.expected * 100}%` }}
                    aria-label={`well calibrated: ${Math.round(c.expected * 100)}%`}
                  />
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <SectionHeader icon={TrendingDown} tone="rose" title="Weak spots" subtitle="Topics with the most recent mistakes (confident mistakes count double)." />
          <ul className="mt-4 space-y-2.5 text-sm">
            {s.weak_spots.map((w) => (
              <li key={w.topic_id}>
                <div className="flex justify-between gap-2">
                  <Link to={`/topic/${w.topic_id}`} className="truncate hover:text-accent">
                    {w.name}
                  </Link>
                  <span className="text-muted tabular-nums">{w.weight}</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2">
                  <div className="h-full rounded-full bg-linear-to-r from-hue-amber to-hue-rose" style={{ width: `${(w.weight / maxWeak) * 100}%` }} />
                </div>
              </li>
            ))}
            {s.weak_spots.length === 0 && <li className="text-muted">No recent mistakes.</li>}
          </ul>
        </Card>
      </div>

      <Card className="mt-6">
        <SectionHeader icon={Mountain} tone="violet" title="Progress by track" subtitle="Share of each track's target depth reached (topics done / total on the right)." />
        <div className="mt-5 grid gap-x-8 gap-y-3.5 md:grid-cols-2">
          {s.tracks.map((t) => (
            <TrackBar key={t.track_id} name={t.name} value={t.depth_fraction} right={`${t.done}/${t.total}`} />
          ))}
        </div>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <SectionHeader icon={Coins} tone="sky" title="API spend per day" subtitle="Last 30 days, in US dollars." />
          <div className="mt-4 h-48">
            <ResponsiveContainer>
              <BarChart data={s.spend.by_day} barCategoryGap={2}>
                <defs>
                  <Fade id="fade-spend" color="var(--hue-sky)" />
                </defs>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
                <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={false} interval={4} />
                <YAxis tick={axisTick} axisLine={false} tickLine={false} width={40} tickFormatter={(v) => `$${v}`} />
                <Tooltip content={<ChartTooltip money />} cursor={{ fill: 'var(--surface-2)' }} />
                <Bar dataKey="usd" name="Spend" fill="url(#fade-spend)" maxBarSize={18} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
        <Card>
          <SectionHeader icon={Receipt} tone="teal" title="This month by feature" />
          <table className="mt-3 w-full text-sm">
            <tbody>
              {Object.entries(s.spend.by_purpose)
                .sort((a, b) => b[1] - a[1])
                .map(([k, v]) => (
                  <tr key={k} className="border-b border-border last:border-0">
                    <td className="py-1.5">
                      {PURPOSE_LABEL[k] ?? k}
                      <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-2">
                        <div className="h-full rounded-full bg-hue-teal" style={{ width: `${(v / maxSpend) * 100}%` }} />
                      </div>
                    </td>
                    <td className="py-1.5 pl-3 text-right align-top text-muted tabular-nums">${v.toFixed(2)}</td>
                  </tr>
                ))}
              {Object.keys(s.spend.by_purpose).length === 0 && (
                <tr>
                  <td className="text-muted">No API calls yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  )
}
