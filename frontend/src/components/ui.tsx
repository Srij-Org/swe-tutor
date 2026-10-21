import clsx from 'clsx'
import { Loader2 } from 'lucide-react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { useEffect, useState } from 'react'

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
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' && 'h-8 px-3 text-sm',
        size === 'md' && 'h-10 px-4 text-sm',
        size === 'lg' && 'h-12 px-6 text-base',
        variant === 'primary' && 'bg-accent text-accent-fg hover:opacity-90',
        variant === 'secondary' && 'border border-border bg-surface text-text hover:bg-surface-2',
        variant === 'ghost' && 'text-muted hover:bg-surface-2 hover:text-text',
        variant === 'danger' && 'bg-bad text-white hover:opacity-90',
        variant === 'good' && 'bg-good text-white hover:opacity-90',
        className,
      )}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={clsx('rounded-xl border border-border bg-surface p-5', className)}>{children}</div>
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

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="flex h-64 items-center justify-center">
      <Spinner label={label} />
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

export function ProgressBar({ value, className, tone = 'accent' }: { value: number; className?: string; tone?: 'accent' | 'good' }) {
  return (
    <div className={clsx('h-1.5 w-full overflow-hidden rounded-full bg-surface-2', className)}>
      <div
        className={clsx('h-full rounded-full transition-all', tone === 'accent' ? 'bg-accent' : 'bg-good')}
        style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }}
      />
    </div>
  )
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  )
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-border p-8 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-2 text-sm text-muted">{children}</div>}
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
