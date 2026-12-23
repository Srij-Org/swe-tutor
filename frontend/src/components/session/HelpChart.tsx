// A lesson help card's chart (HelpVisuals.tsx), in a file of its own: most sessions never show one, and what draws it
// is a big library to fetch for a review on the phone.
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { HelpChart as Chart } from '../../api'
import { motionAllowed } from '../../calm'
import { axisTick, ChartBox, ChartTooltip, DataTable, GRADUATION, GRID, seamHalo } from '../charts'

// Series colours along the heat ramp, hottest first, stopping at orange (charts.tsx).
const SERIES = ['var(--heat-4)', 'var(--heat-2)', 'var(--heat-3)']

// Room for half of the last number under the axis.
const MARGIN = { top: 5, right: 28, bottom: 5, left: 0 }

const num = (v: number) => (Number.isInteger(v) ? v.toLocaleString() : Number(v.toPrecision(4)).toLocaleString())

/** A small line or bar chart, its numbers in a table under it, and what to notice. */
export default function HelpChart({ chart }: { chart: Chart }) {
  // On a log scale only positive values can be drawn.
  const usable = (y: number) => Number.isFinite(y) && (!chart.log_y || y > 0)
  const names = chart.series.map((s) => s.name)
  const xs = [...new Set(chart.series.flatMap((s) => s.points.filter(([, y]) => usable(y)).map(([x]) => x)))].sort((a, b) => a - b)
  const data = xs.map((x) => {
    const row: Record<string, number> = { x }
    for (const s of chart.series) {
      const hit = s.points.find(([px, py]) => px === x && usable(py))
      if (hit) row[s.name] = hit[1]
    }
    return row
  })
  const summary = `${chart.y_label} against ${chart.x_label}: ${names.join(' and ')}. ${chart.notice}`
  const animate = motionAllowed()
  const axes = (
    <>
      <CartesianGrid {...GRID} />
      <XAxis dataKey="x" tick={axisTick} axisLine={false} tickLine={GRADUATION} tickSize={4} tickFormatter={num} />

      <YAxis tick={axisTick} axisLine={false} tickLine={false} width="auto" tickFormatter={num}
        scale={chart.log_y ? 'log' : 'auto'} domain={chart.log_y ? ['auto', 'auto'] : [0, 'auto']} allowDataOverflow={chart.log_y} />
      <Tooltip content={<ChartTooltip format={num} labelFormat={(l) => `${chart.x_label} = ${num(Number(l))}`} />} />
      {names.length > 1 && <Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12 }} formatter={(name) => <span className="text-muted">{name}</span>} />}
    </>
  )
  return (
    <figure className="space-y-2">
      <p className="text-xs text-muted" aria-hidden>
        {chart.y_label}{chart.log_y ? ' (log scale)' : ''} by {chart.x_label}
      </p>
      <ChartBox summary={summary} className="h-48">

        <ResponsiveContainer>
          {chart.kind === 'bar' ? (
            <BarChart data={data} margin={MARGIN} barCategoryGap={4}>
              {axes}
              {names.map((n, i) => (
                <Bar key={n} dataKey={n} fill={SERIES[i % SERIES.length]} maxBarSize={18} isAnimationActive={animate} />
              ))}
            </BarChart>
          ) : (
            <LineChart data={data} margin={MARGIN}>
              {axes}
              {names.map((n, i) => (
                <Line key={`${n}-halo`} dataKey={n} type="monotone" connectNulls {...seamHalo(SERIES[i % SERIES.length])} />
              ))}
              {names.map((n, i) => (
                <Line key={n} dataKey={n} type="monotone" connectNulls stroke={SERIES[i % SERIES.length]} strokeWidth={1.5}
                  dot={false} isAnimationActive={animate} />
              ))}
            </LineChart>
          )}
        </ResponsiveContainer>
      </ChartBox>
      <figcaption className="text-sm">{chart.notice}</figcaption>
      <DataTable
        caption={summary}
        head={[chart.x_label, ...names]}
        rows={data.map((r) => [num(r.x), ...names.map((n) => (n in r ? num(r[n]) : ''))])}
      />
    </figure>
  )
}
