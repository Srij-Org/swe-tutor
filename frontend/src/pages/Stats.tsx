import { CLOUD } from '../mode'
import clsx from 'clsx'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BarChart3, Brain, Coins, Gauge, ListChecks, Receipt, Repeat, Wallet } from 'lucide-react'
import { Link } from 'react-router'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, type Stats } from '../api'
import { motionAllowed } from '../calm'
import { axisTick, ChartBox, ChartTooltip, DataTable, GRADUATION, GRID, rampAt, shortDay } from '../components/charts'
import { PURPOSE_LABEL } from '../labels'
import { plural } from '../text'
import { Card, ErrorBox, Loading, PAGE_WIDE, PageError, PageHeader, ProgressBar, SectionHeader, StatTile } from '../components/ui'


/** The whole page (the phone), or its memory half as Progress's *Memory and calibration* tab. On the
 * Mac, spend lives in Settings beside the budget (`SpendCharts`); topics needing work are on Progress. */
export function StatsPage({ part = 'all' }: { part?: 'all' | 'memory' } = {}) {
  const spending = part === 'all'
  const stats = useQuery({ queryKey: ['stats'], queryFn: () => api.get<Stats>('/stats') })
  if (stats.isLoading) return <Loading width={PAGE_WIDE} />
  const header = (
    <PageHeader
      icon={BarChart3}
      title={part === 'memory' ? 'Memory and calibration' : 'Stats'}
      back={CLOUD ? { to: '/more', label: 'More' } : undefined}
      subtitle={
        part === 'memory' ? (
          'Whether your confidence matches your results, and how well reviews hold.'
        ) : (
          <>
            Whether your confidence matches your results, memory and costs. For how far you've come, see{' '}
            <Link to="/progress" className="text-accent hover:underline">Progress</Link>.
          </>
        )
      }
    />
  )
  if (stats.error) {
    if (!CLOUD) return <PageError error={stats.error} onRetry={() => stats.refetch()} />
    return (
      <div className="py-4">
        {header}
        <ErrorBox error={stats.error} onRetry={() => stats.refetch()} />
      </div>
    )
  }
  const s = stats.data!
  const q30 = s.activity.reduce((n, d) => n + d.questions, 0)
  const activity = s.activity.map((d) => ({ day: d.day, 'New learning': d.questions - d.reviews, Reviews: d.reviews }))
  const pct = (x: number | null) => (x === null ? '-' : `${Math.round(x * 100)}%`)

  return (
    <div className={CLOUD ? 'py-4' : PAGE_WIDE}>
      {header}

      <div className={clsx('stagger grid grid-cols-2 gap-4', spending ? 'md:grid-cols-4' : 'md:grid-cols-3')}>
        <StatTile icon={ListChecks} label="Questions, last 30 days" value={q30.toLocaleString()} />
        <StatTile icon={Repeat} label="Review success, 30 days" value={pct(s.retention.review_success)} note={`${s.retention.reviews_30d} reviews`} />
        <StatTile icon={Brain} label="Average recall probability" value={pct(s.retention.avg_retrievability)} note={`${s.retention.units} memory units`} />
        {spending && (
          <StatTile icon={Wallet} label="Spend this month" value={`$${s.spend.month_total.toFixed(2)}`} note={`of $${s.budget.budget.toFixed(0)} budget`} />
        )}
      </div>

      <Card className="mt-6">
        <SectionHeader icon={ListChecks} title="Questions per day" subtitle="New learning vs reviews over the last 30 days." />
        <ChartBox
          className="mt-4 h-64"
          summary={`Questions per day over the last 30 days: ${q30} in all, ${s.activity.reduce((n, d) => n + d.reviews, 0)} of them reviews, on ${s.activity.filter((d) => d.questions).length} days.`}
        >
          <ResponsiveContainer>
            <BarChart data={activity} barCategoryGap={2}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={GRADUATION} tickSize={4} interval={4} />
              <YAxis allowDecimals={false} tick={axisTick} axisLine={false} tickLine={false} width={32} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: 'var(--surface-2)' }} />
              <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12, color: 'var(--muted)' }} />
              {/* New learning burns hottest; reviews keep what's lit warm. */}
              <Bar isAnimationActive={motionAllowed()} dataKey="New learning" stackId="a" fill="var(--heat-4)" maxBarSize={18} stroke="var(--bg)" strokeWidth={1} />
              <Bar isAnimationActive={motionAllowed()} dataKey="Reviews" stackId="a" fill="var(--heat-2)" maxBarSize={18} stroke="var(--bg)" strokeWidth={1} />
            </BarChart>
          </ResponsiveContainer>
        </ChartBox>
        <DataTable
          caption="Questions per day"
          head={['Day', 'New learning', 'Reviews']}
          rows={s.activity.filter((d) => d.questions).map((d) => [shortDay(d.day), d.questions - d.reviews, d.reviews])}
        />
      </Card>

      <Card className="mt-6">
          <SectionHeader
            icon={Gauge}
            title="Confidence calibration"
            subtitle="Your accuracy at each confidence level. The dashed mark is where a well-calibrated learner would be. Bars short of the mark mean overconfidence."
          />
          <div className="mt-5 space-y-4">
            {s.calibration.map((c) => (
              <div key={c.confidence}>
                <div className="mb-1 flex justify-between text-sm">
                  <span>{c.label}</span>
                  <span className="text-muted">
                    {c.accuracy === null ? 'no data' : `${Math.round(c.accuracy * 100)}% correct`} · {plural(c.count, 'answer')}
                    <span className="sr-only">; well calibrated: {Math.round(c.expected * 100)}%</span>
                  </span>
                </div>
                <div className="relative h-2 bg-surface-2">
                  {c.accuracy !== null && (
                    <div
                      className="h-full transition-[width] duration-700 ease-settle"
                      style={{ width: `${c.accuracy * 100}%`, background: rampAt(c.accuracy) }}
                    />
                  )}
                  <div
                    className="absolute -top-1.5 h-5 border-l border-dashed border-text/70"
                    style={{ left: `${c.expected * 100}%` }}
                    aria-hidden
                  />
                </div>
              </div>
            ))}
          </div>
      </Card>

      {spending && <SpendCharts s={s} />}
    </div>
  )
}

/** What Claude has cost: per day for the last 30 days, and this month by feature. In Settings beside
 * the budget (`stacked`, inside its card), and on the phone's Stats page as cards of their own. */
export function SpendCharts({ s, stacked = false }: { s: Stats; stacked?: boolean }) {
  const maxSpend = Math.max(1e-9, ...Object.values(s.spend.by_purpose))
  const Box = stacked ? Plain : Card
  return (
    <div className={clsx('mt-6 grid gap-6', !stacked && 'lg:grid-cols-3')}>
      <Box className={stacked ? undefined : 'lg:col-span-2'}>
        <SectionHeader as={stacked ? 'h3' : undefined} icon={Coins} title="API spend per day" subtitle="Last 30 days, in US dollars." />
        <ChartBox
          className="mt-4 h-48"
          summary={`API spend per day over the last 30 days: $${s.spend.by_day.reduce((n, d) => n + d.usd, 0).toFixed(2)} in all.`}
        >
          <ResponsiveContainer>
            <BarChart data={s.spend.by_day} barCategoryGap={2}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="day" tickFormatter={shortDay} tick={axisTick} axisLine={false} tickLine={GRADUATION} tickSize={4} interval={4} />
              <YAxis tick={axisTick} axisLine={false} tickLine={false} width={40} tickFormatter={(v) => `$${v}`} />
              <Tooltip content={<ChartTooltip format={(v) => `$${v.toFixed(3)}`} />} cursor={{ fill: 'var(--surface-2)' }} />
              <Bar isAnimationActive={motionAllowed()} dataKey="usd" name="Spend" fill="var(--heat-3)" maxBarSize={18} />
            </BarChart>
          </ResponsiveContainer>
        </ChartBox>
        <DataTable
          caption="API spend per day"
          head={['Day', 'Spend']}
          rows={s.spend.by_day.filter((d) => d.usd > 0).map((d) => [shortDay(d.day), `$${d.usd.toFixed(3)}`])}
        />
      </Box>
      <Box>
        <SectionHeader as={stacked ? 'h3' : undefined} icon={Receipt} title="This month by feature" />
        <table className="mt-3 w-full text-sm">
          <tbody>
            {Object.entries(s.spend.by_purpose)
              .sort((a, b) => b[1] - a[1])
              .map(([k, v]) => (
                <tr key={k} className="border-b border-border last:border-0">
                  <td className="py-1.5">
                    {PURPOSE_LABEL[k] ?? k}
                    <ProgressBar value={v / maxSpend} className="mt-1 h-1" />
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
      </Box>
    </div>
  )
}

function Plain({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={className}>{children}</div>
}
