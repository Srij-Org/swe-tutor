// Charts in the HUD style (Progress, Stats): hairline grids, mono axis labels, square marks coloured
// along the heat ramp (the brain's own scale: colder is less, hotter is more), and a glowing point
// where a line reaches today.

const MONO = "'Geist Mono Variable', ui-monospace, monospace"

export const axisTick = { fill: 'var(--muted)', fontSize: 11, fontFamily: MONO }

/** Recharts' grid: horizontal hairlines only. */
export const GRID = { vertical: false, stroke: 'var(--border)' } as const

/** A 0..1 value as a colour on the heat ramp, from --heat-1 (cold) to --heat-5 (hot). */
export function rampAt(v: number): string {
  const t = 1 + 4 * Math.max(0, Math.min(1, v))
  const i = Math.min(4, Math.floor(t))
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

/** Where a line reaches its last point (today): a white-hot point in a soft halo of its colour. */
export function EndGlow({ cx, cy, index, count, color }: { cx?: number; cy?: number; index?: number; count: number; color: string }) {
  if (index !== count - 1 || cx === undefined || cy === undefined) return null
  return (
    <g>
      <circle cx={cx} cy={cy} r={8} fill={color} opacity={0.16} />
      <circle cx={cx} cy={cy} r={4.5} fill={color} opacity={0.35} />
      <circle cx={cx} cy={cy} r={2.5} fill="var(--heat-6)" />
    </g>
  )
}

export function ChartTooltip({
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
    <div className="border border-border-strong bg-bg/95 px-3 py-2 font-mono text-xs">
      <p className="mb-1 text-text">{label ? labelFormat(label) : ''}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-muted">
          <span className="h-2 w-2" style={{ background: p.color }} />
          {p.name}: <span className="text-text">{format(p.value, p.payload)}</span>
        </p>
      ))}
    </div>
  )
}
