import clsx from 'clsx'
import { Flame, Loader2 } from 'lucide-react'
import type { ButtonHTMLAttributes, ComponentType, CSSProperties, ReactNode, TextareaHTMLAttributes } from 'react'
import type { Tone } from './tones'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'good'

export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; loading?: boolean }) {
  return (
    <button
      {...props}
      disabled={props.disabled || loading}
      className={clsx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium',
        // Hover changes colour only (quick, and nothing moves); a press scales down a touch and back.
        '[transition:color_120ms,background-color_120ms,border-color_120ms,opacity_120ms,transform_160ms_var(--ease-settle)]',
        'enabled:active:scale-[0.97]',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' && 'h-8 px-3 text-sm',
        size === 'md' && 'h-10 px-4 text-sm',
        size === 'lg' && 'h-12 px-6 text-base',
        variant === 'primary' &&
          'bg-accent text-accent-fg shadow-[inset_0_1px_0_rgb(255_255_255/0.16)] enabled:hover:bg-[color-mix(in_oklab,var(--accent)_88%,white)]',
        variant === 'secondary' && 'border border-border bg-surface text-text hover:border-[color-mix(in_oklab,var(--border)_55%,var(--muted))] hover:bg-surface-2',
        variant === 'ghost' && 'text-muted hover:bg-surface-2 hover:text-text',
        variant === 'danger' && 'bg-bad text-bg hover:opacity-90',
        variant === 'good' && 'bg-good text-bg enabled:hover:brightness-110',
        className,
      )}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  )
}

/** Hover for anything clickable that looks like a card: its border and surface brighten a little.
 * Nothing moves (hover is something you do all day: it should answer, not perform). */
export const LIFT =
  'transition-[border-color,background-color] duration-150 hover:border-[color-mix(in_oklab,var(--border)_55%,var(--muted))] hover:bg-[color-mix(in_oklab,var(--surface)_80%,var(--surface-2))]'

export function Card({
  className,
  children,
  interactive,
  style,
}: {
  className?: string
  children: ReactNode
  interactive?: boolean
  style?: CSSProperties
}) {
  return (
    <div className={clsx('surface rounded-2xl border border-border p-5 shadow-card', interactive && LIFT, className)} style={style}>
      {children}
    </div>
  )
}

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: 'neutral' | 'accent' | 'good' | 'warn' | 'bad'
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium',
        tone === 'neutral' && 'bg-surface-2 text-muted',
        tone === 'accent' && 'bg-accent-soft text-accent',
        tone === 'good' && 'bg-good-soft text-good',
        tone === 'warn' && 'bg-warn-soft text-warn',
        tone === 'bad' && 'bg-bad-soft text-bad',
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 text-sm text-muted">
      <Loader2 className="h-5 w-5 animate-spin text-accent" />
      {label}
    </div>
  )
}

/** The app's mark: the glowing line from the app icon (scripts/app-icon.svg) on a dark glass tile. */
export function Logo({ size = 32, className }: { size?: number; className?: string }) {
  const id = useId()
  return (
    <span
      className={clsx('relative grid shrink-0 place-items-center overflow-hidden rounded-[28%] border border-white/10 bg-[#0a0606]', className)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <span className="absolute inset-0 bg-[radial-gradient(90%_90%_at_10%_100%,rgb(255_58_31/0.55),transparent_70%),radial-gradient(80%_80%_at_95%_0%,rgb(255_143_61/0.45),transparent_70%)]" />
      <svg viewBox="200 260 624 504" className="relative h-[62%] w-[62%] drop-shadow-[0_0_6px_rgb(255_122_74/0.8)]">
        <defs>
          <linearGradient id={id} x1="0.2" y1="0.8" x2="0.8" y2="0.2">
            <stop offset="0" stopColor="#ff6a3d" />
            <stop offset="1" stopColor="#ffc48a" />
          </linearGradient>
        </defs>
        <path d="M288 672 L448 352 L576 576 L640 480 L736 672" fill="none" stroke={`url(#${id})`} strokeWidth="78" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

/** The streak flame: flickering once today's study is in, a grey ember until then. */
export function StreakFlame({ lit, className }: { lit: boolean; className?: string }) {
  return (
    <Flame
      className={clsx('shrink-0', lit ? 'animate-flicker fill-warn/30 text-warn' : 'text-muted', className ?? 'h-4 w-4')}
      aria-hidden
    />
  )
}

/** Three dots bouncing in turn: someone is writing. */
export function TypingDots({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1', className)} aria-label="Writing…">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent/70"
          style={{ animationDelay: `${i * 140}ms`, animationDuration: '900ms' }}
        />
      ))}
    </span>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('shimmer rounded-md', className)} aria-hidden />
}

/** A page-shaped placeholder while a page's data loads. It waits a moment before showing: most loads
 * finish first, and a skeleton that flashes for 80ms reads as flicker. */
export function Loading({ label = 'Loading…' }: { label?: string }) {
  const shown = useAfter(180)
  return (
    <div className={clsx('mx-auto max-w-5xl px-6 py-8 transition-opacity duration-200', !shown && 'opacity-0')} role="status">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-7 w-56" />
      <Skeleton className="mt-2 h-4 w-80 max-w-full" />
      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <Skeleton className="h-48 rounded-xl lg:col-span-2" />
        <div className="space-y-6">
          <Skeleton className="h-20 rounded-xl" />
          <Skeleton className="h-20 rounded-xl" />
        </div>
      </div>
      <div className="mt-8 space-y-2">
        <Skeleton className="h-12 rounded-lg" />
        <Skeleton className="h-12 rounded-lg" />
        <Skeleton className="h-12 rounded-lg" />
      </div>
    </div>
  )
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** True once `ms` have passed since mounting. */
function useAfter(ms: number) {
  const [after, setAfter] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setAfter(true), ms)
    return () => window.clearTimeout(timer)
  }, [ms])
  return after
}

/** False on the first paint, true just after: lets a bar or ring grow from zero on mount. */
export function useEntered() {
  const [entered, setEntered] = useState(prefersReducedMotion)
  useEffect(() => {
    const raf = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(raf)
  }, [])
  return entered
}

/** A number that counts up to `target` (ease-out), for scores and recap tiles. */
export function useCountUp(target: number, ms = 800, delayMs = 0) {
  const [reduced] = useState(prefersReducedMotion)
  const [value, setValue] = useState(0)
  useEffect(() => {
    if (reduced) return
    let raf = 0
    let start: number | null = null
    const tick = (now: number) => {
      if (start === null) start = now + delayMs
      const t = Math.min(1, Math.max(0, (now - start) / ms))
      setValue(target * (1 - (1 - t) ** 3))
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, ms, delayMs, reduced])
  return reduced ? target : value
}

/** Text whose digits roll into place like an odometer ("67%", "3 of 7", "12.5 h"), each column a
 * moment after the one to its right; changing the value rolls them again. The real text stays the
 * element's text (screen readers, copying); the reel is drawn by CSS (.odo-digit in index.css). */
export function Odometer({ text, className }: { text: string | number; className?: string }) {
  const chars = [...String(text)]
  const entered = useEntered()
  const digits = chars.filter((c) => /\d/.test(c)).length
  let seen = 0
  return (
    <span className={clsx('odo', className)}>
      {chars.map((c, i) => {
        if (!/\d/.test(c)) return c
        const fromRight = digits - ++seen
        return (
          <span
            key={i}
            className="odo-digit"
            style={{ '--n': entered ? Number(c) : 0, '--d': `${fromRight * 70}ms` } as CSSProperties}
          >
            <span className="odo-real">{c}</span>
          </span>
        )
      })}
    </span>
  )
}

/** A circular progress ring, drawn in from empty, with anything in its middle. */
export function Ring({
  value,
  size = 72,
  stroke = 7,
  tone = 'accent',
  children,
  className,
  label,
}: {
  value: number
  size?: number
  stroke?: number
  tone?: 'accent' | 'good' | 'warn'
  children?: ReactNode
  className?: string
  label?: string
}) {
  const entered = useEntered()
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(1, value))
  return (
    <div className={clsx('relative inline-grid shrink-0 place-items-center', className)} style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--surface-2)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={`var(--${tone})`}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={entered ? c * (1 - v) : c}
          style={{ transition: 'stroke-dashoffset 0.9s var(--ease-settle), stroke 0.3s' }}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  )
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : String(error)
  return (
    <div className="rounded-lg border border-bad/30 bg-bad-soft p-4 text-sm text-bad">
      <p>{message}</p>
      {onRetry && (
        <Button size="sm" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}

const BAR_TONE = { accent: 'bg-accent', good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad' }

export function ProgressBar({ value, className, tone = 'accent' }: { value: number; className?: string; tone?: keyof typeof BAR_TONE }) {
  const entered = useEntered()
  const v = Math.max(0, Math.min(1, value))
  return (
    <div className={clsx('h-1.5 w-full overflow-hidden rounded-full bg-surface-2', className)}>
      <div
        className={clsx(
          'h-full rounded-full transition-[width] duration-700 ease-settle',
          BAR_TONE[tone],
        )}
        style={{ width: `${(entered ? v : 0) * 100}%` }}
      />
    </div>
  )
}

export type { Tone }
type IconType = ComponentType<{ className?: string }>

/** An icon on a tinted square, in the surrounding tone (or the one given). */
export function IconTile({ icon: Icon, tone, size = 'md', solid, className }: { icon: IconType; tone?: Tone; size?: 'sm' | 'md' | 'lg'; solid?: boolean; className?: string }) {
  return (
    <span
      className={clsx(
        'grid shrink-0 place-items-center',
        tone && `tone-${tone}`,
        size === 'sm' && 'h-7 w-7 rounded-md',
        size === 'md' && 'h-9 w-9 rounded-lg',
        size === 'lg' && 'h-12 w-12 rounded-xl',
        solid
          ? 'bg-tone text-bg'
          : 'bg-tone-soft text-tone ring-1 ring-tone/15',
        className,
      )}
    >
      <Icon className={size === 'sm' ? 'h-3.5 w-3.5' : size === 'md' ? 'h-4 w-4' : 'h-6 w-6'} />
    </span>
  )
}

export function PageHeader({
  title,
  subtitle,
  actions,
  icon,
  tone = 'indigo',
  eyebrow,
}: {
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  icon?: IconType
  tone?: Tone
  eyebrow?: ReactNode
}) {
  return (
    <div className={clsx('mb-8 flex flex-wrap items-end justify-between gap-4', `tone-${tone}`)}>
      <div className="flex min-w-0 items-center gap-3.5">
        {icon && <IconTile icon={icon} size="lg" />}
        <div className="min-w-0">
          {eyebrow && <p className="eyebrow mb-1 text-tone">{eyebrow}</p>}
          <h1 className="title-in text-[1.75rem] leading-tight font-semibold">{title}</h1>
          {subtitle && <p className="title-in title-in-2 mt-1 max-w-2xl text-sm text-muted">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  )
}

/** A card or section heading: icon tile, title, a line of explanation, and an action on the right. */
export function SectionHeader({
  icon,
  tone,
  title,
  subtitle,
  action,
  as: H = 'h2',
  className,
}: {
  icon?: IconType
  tone?: Tone
  title: ReactNode
  subtitle?: ReactNode
  action?: ReactNode
  as?: 'h2' | 'h3'
  className?: string
}) {
  return (
    <div className={clsx('flex items-start gap-3', tone && `tone-${tone}`, className)}>
      {icon && <IconTile icon={icon} />}
      <div className="min-w-0 flex-1">
        <H className="font-semibold tracking-tight">{title}</H>
        {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

/** A headline number with its label, an icon and a wash of colour in the corner. */
export function StatTile({ icon, tone = 'indigo', label, value, note }: { icon: IconType; tone?: Tone; label: string; value: string; note?: ReactNode }) {
  return (
    <div className={clsx('surface rounded-2xl border border-border p-4 shadow-card', `tone-${tone}`)}>
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow text-muted">{label}</p>
        <IconTile icon={icon} size="sm" />
      </div>
      <p className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
        <Odometer text={value} />
      </p>
      {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
    </div>
  )
}

/** A row of mutually exclusive choices; a raised marker springs across to the chosen one. */
export function Segmented<T extends string | number | boolean | null>({
  options,
  value,
  onChange,
  label,
  size = 'md',
}: {
  options: { value: T; label: ReactNode }[]
  value: T
  onChange: (v: T) => void
  label: string
  size?: 'sm' | 'md'
}) {
  const group = useRef<HTMLDivElement>(null)
  const [marker, setMarker] = useState<{ left: number; width: number } | null>(null)
  const index = options.findIndex((o) => o.value === value)
  useLayoutEffect(() => {
    const el = group.current?.children[index + 1] as HTMLElement | undefined // [0] is the marker
    setMarker(el ? { left: el.offsetLeft, width: el.offsetWidth } : null)
  }, [index, options.length])
  return (
    <div ref={group} role="radiogroup" aria-label={label} className="relative inline-flex rounded-xl border border-border bg-surface-2/70 p-1 shadow-card">
      <span
        aria-hidden
        className={clsx(
          'absolute top-1 bottom-1 rounded-lg bg-surface shadow-lift ring-1 ring-border',
          'transition-[left,width] duration-300 ease-smooth',
          !marker && 'opacity-0',
        )}
        style={marker ?? undefined}
      />
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            'relative rounded-lg font-medium transition-colors duration-150',
            size === 'md' ? 'px-3.5 py-1.5 text-sm' : 'px-2.5 py-1 text-xs',
            value === o.value ? 'text-text' : 'text-muted hover:text-text',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A filter pill. */
export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={clsx(
        'rounded-full border px-3 py-1 text-xs font-medium capitalize transition-colors duration-150',
        active ? 'border-accent bg-accent text-accent-fg' : 'border-border bg-surface text-muted hover:border-accent/50 hover:text-text',
      )}
    >
      {children}
    </button>
  )
}

/** An on/off switch with its label and explanation. */
export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg p-2 text-sm transition-colors hover:bg-surface-2/60">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span
        aria-hidden
        className={clsx(
          'relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors duration-200 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent',
          checked ? 'bg-accent' : 'bg-border',
        )}
      >
        <span
          className={clsx(
            'absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-[#fff4ec] shadow transition-transform duration-200 ease-smooth',
            checked && 'translate-x-4',
          )}
        />
      </span>
      <span>
        <span className="font-medium">{label}</span>
        {description && <span className="block text-xs text-muted">{description}</span>}
      </span>
    </label>
  )
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: IconType }) {
  return (
    <div className="flex flex-col items-center rounded-xl border border-dashed border-border bg-surface/50 p-10 text-center">
      {icon && <IconTile icon={icon} size="lg" className="mb-3" />}
      <p className="font-medium">{title}</p>
      {children && <div className="mt-2 max-w-md text-sm text-muted">{children}</div>}
    </div>
  )
}

/** Five dots showing depth L1-L5: filled up to the edge, ringed at the target. */
export function LevelDots({ edge, target }: { edge: number; target: number }) {
  return (
    <span className="inline-flex items-center gap-1" title={`Edge L${edge} of target L${target}`}>
      {[1, 2, 3, 4, 5].map((l) => (
        <span
          key={l}
          className={clsx(
            'h-2 w-2 rounded-full',
            l <= edge ? 'bg-accent' : 'bg-surface-2',
            l === target && 'ring-2 ring-accent/40 ring-offset-1 ring-offset-surface',
          )}
        />
      ))}
    </span>
  )
}

export const LEVEL_NAMES: Record<number, string> = {
  1: 'Recall',
  2: 'Explain',
  3: 'Apply',
  4: 'Analyse',
  5: 'Design',
}

/** Two-step actions, so a stray click can't submit: the first press of a key arms it (shown
 * highlighted), a second press of the same key within a few seconds does it. Pressing another
 * key arms that one instead. */
export function useTwoStep(timeoutMs = 5000) {
  const [armed, setArmed] = useState<string | null>(null)
  useEffect(() => {
    if (armed === null) return
    const timer = window.setTimeout(() => setArmed(null), timeoutMs)
    return () => window.clearTimeout(timer)
  }, [armed, timeoutMs])
  const press = (key: string, action: () => void) => {
    if (armed === key) {
      setArmed(null)
      action()
    } else {
      setArmed(key)
    }
  }
  return { armed, press, reset: () => setArmed(null) }
}

/** The ring an armed two-step button wears. */
export const ARMED = 'ring-2 ring-accent ring-offset-2 ring-offset-bg'

/** Fired when ⌘↵ leaves an answer box: Monaco handles its own keys, so the page never sees them. */
export const LEAVE_ANSWER = 'tutor:leave-answer'

/** A track's progress bar: indigo while under way, green at its target (colour means status). */
export function TrackBar({ name, value, right, title }: { name: string; value: number; right: string; title?: string }) {
  return (
    <div className={value >= 1 ? 'tone-emerald' : 'tone-indigo'} title={title}>
      <div className="mb-1 flex items-center justify-between gap-2 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{name}</span>
        </span>
        <span className="shrink-0 text-muted tabular-nums">{right}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-surface-2">
        <div
          className="h-full rounded-full bg-tone transition-[width] duration-700 ease-settle"
          style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
        />
      </div>
    </div>
  )
}

/** For answer boxes: macOS autocorrect and inline predictions (on by default, and active in
 * Chrome) rewrite what you type when you press space, e.g. `>> ` lost its first `>`. Answers are
 * code, shell and maths as often as prose, so the box keeps exactly what you type. */
export const AS_TYPED = {
  autoCorrect: 'off',
  autoCapitalize: 'off',
  autoComplete: 'off',
  writingsuggestions: 'false', // macOS/Chrome inline predictive text
} as unknown as TextareaHTMLAttributes<HTMLTextAreaElement>
