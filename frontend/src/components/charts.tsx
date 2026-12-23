// Charts in the brain's language (Progress, Stats): hairline grids, mono axis labels with short ticks
// like the graduations on the ring under the brain, marks coloured along the heat ramp (colder is
// less, hotter is more) and, like the brain's seams, stopping at orange; lines drawn as a crisp core
// in a faint halo, ending in a small ring like a topic's mark.

import clsx from 'clsx'
import type { ReactNode } from 'react'
import { Fold } from './Fold'

const MONO = "'Geist Mono Variable', ui-monospace, monospace"

export const axisTick = { fill: 'var(--muted)', fontSize: 11, fontFamily: MONO }

/** Recharts' grid: horizontal hairlines only. */
export const GRID = { vertical: false, stroke: 'var(--border)' } as const

/** An X axis's ticks: short hairlines under each label. */
export const GRADUATION = { stroke: 'var(--border-strong)' } as const

/** A 0..1 value as a colour on the heat ramp, from --heat-1 (cold) to --heat-4 (hot: orange, never yellow). */
export function rampAt(v: number): string {
  const t = 1 + 3 * Math.max(0, Math.min(1, v))
  const i = Math.min(3, Math.floor(t))
  const f = Math.round((t - i) * 100)
  return f === 0 ? `var(--heat-${i})` : `color-mix(in oklab, var(--heat-${i}), var(--heat-${i + 1}) ${f}%)`
}

export function shortDay(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

/** A vertical fade of one colour, for filling under a line. */
export function Fade({ id, color, from = 0.3, to = 0.02 }: { id: string; color: string; from?: number; to?: number }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stopColor={color} stopOpacity={from} />
      <stop offset="100%" stopColor={color} stopOpacity={to} />
    </linearGradient>
  )
}

/** Where a line reaches its last point (today): a small ring round a point of its colour, on a cut-out
 * of the page, like a topic's mark on the brain. */
export function EndGlow({ cx, cy, index, count, color }: { cx?: number; cy?: number; index?: number; count: number; color: string }) {
  if (index !== count - 1 || cx === undefined || cy === undefined) return null
  return (
    <g>
      <circle cx={cx} cy={cy} r={7} fill="var(--bg)" />
      <circle cx={cx} cy={cy} r={5.5} fill="none" stroke={color} strokeWidth={1.2} />
      <circle cx={cx} cy={cy} r={2.2} fill={color} />
    </g>
  )
}

/** Props for a series' halo: drawn first, wide and faint, under the same series drawn crisp, so the line
 * reads like a seam (a hot core, a cooler edge). Kept out of the legend and the tooltip. */
export function seamHalo(color: string) {
  return {
    stroke: color,
    strokeWidth: 5,
    strokeOpacity: 0.18,
    fill: 'none',
    legendType: 'none' as const,
    tooltipType: 'none' as const,
    isAnimationActive: false,
    dot: false,
    activeDot: false,
  }
}

export function ChartTooltip({
  active,
  payload,
  label,
  format = (v) => String(v),
  labelFormat = shortDay,
}: {
  active?: boolean
  payload?: { name: string; dataKey: string; value: number; color: string; payload: Record<string, unknown> }[]
  label?: string
  format?: (v: number, row: Record<string, unknown>, key: string) => string
  labelFormat?: (l: string) => string
}) {
  if (!active || !payload?.length) return null
  return (
    <div className="border border-border-strong bg-bg/95 px-3 py-2 font-mono text-xs">
      <p className="mb-1 text-text">{label ? labelFormat(label) : ''}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-muted">
          <span className="h-2 w-2" style={{ background: p.color }} />
          {p.name}: <span className="text-text">{format(p.value, p.payload, p.dataKey)}</span>
        </p>
      ))}
    </div>
  )
}

/** A chart's plot, as one picture to a screen reader: `summary` says what it shows in words (the
 * numbers are in the DataTable beside it). Recharts' own SVG is hidden behind it. */
export function ChartBox({ summary, className, children }: { summary: string; className?: string; children: ReactNode }) {
  return (
    <div role="img" aria-label={summary} className={className}>
      {children}
    </div>
  )
}

/** The numbers behind a chart, folded away under "Show as a table" (and read by screen readers). */
export function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  if (!rows.length) return null
  return (
    <Fold name={`table ${caption}`} className="mt-3 text-sm">
      <summary className="cursor-pointer text-xs text-muted">Show as a table</summary>
      <table className="mt-2 w-full text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="text-xs text-muted">{head.map((x, j) => <th key={x} className={clsx('py-1 font-medium', j > 0 && 'text-right')}>{x}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={clsx('border-t border-border')}>
              {r.map((c, j) => <td key={j} className={clsx('py-1', j > 0 && 'text-right tabular-nums')}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </Fold>
  )
}
