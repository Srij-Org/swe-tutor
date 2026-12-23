import clsx from 'clsx'
import { ArrowLeft, Check, CircleAlert, Copy, Flame, Loader2 } from 'lucide-react'
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ComponentProps, ComponentType, CSSProperties, ReactNode, TextareaHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import type { Tone } from './tones'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ApiError, errorText, isUnreachable } from '../api'
import { BrainRoom } from '../brain/BrainRoom'
import { CLOUD } from '../mode'
import { motionAllowed } from '../calm'
import { onRadioArrows, radioStop, useFocusTrap, useRestoreFocus } from '../focus'
import { risesIn } from '../transitions'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'good'
type Size = 'sm' | 'md' | 'lg'

/** How a button looks, for the two things that look like one: `Button`, and a link that is the
 * page's action (`LinkButton`). */
function buttonClass(variant: Variant, size: Size, className?: string) {
  return clsx(
    'inline-flex items-center justify-center gap-2 rounded-lg font-medium',
    // Hover changes colour only (quick, and nothing moves); a press scales down a touch and back.
    '[transition:color_120ms,background-color_120ms,border-color_120ms,opacity_120ms,transform_160ms_var(--ease-settle)]',
    'enabled:active:scale-[0.97]',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
    'disabled:cursor-not-allowed disabled:opacity-50',
    size === 'sm' && 'h-8 px-3 text-sm',
    size === 'md' && 'h-10 px-4 text-sm',
    size === 'lg' && 'h-12 px-6 text-base',
    variant === 'primary' && 'bg-accent text-accent-fg enabled:hover:bg-[color-mix(in_oklab,var(--accent)_88%,white)]',
    variant === 'secondary' && 'border border-border-strong bg-transparent text-text hover:border-muted hover:bg-surface',
    variant === 'ghost' && 'text-muted hover:bg-surface-2 hover:text-text',
    variant === 'danger' && 'bg-bad text-bg hover:opacity-90',
    variant === 'good' && 'bg-good text-bg enabled:hover:brightness-110',
    className,
  )
}

/** A link drawn as a button: one element, so one tab stop (never a button inside a link). `to` goes
 * through the router; `href` is a plain link (another site, or a fresh load of the app). */
/** `tip`: a hint shown on hover, focus and tap (a Tip), never a `title`, which only a mouse can reach. */
export function LinkButton({
  variant = 'secondary',
  size = 'md',
  className,
  to,
  tip,
  ...props
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'title'> & { variant?: Variant; size?: Size; to?: string; tip?: ReactNode }) {
  // A link is never `:enabled`, so its hover and press states are unconditional.
  const cls = buttonClass(variant, size, className).replaceAll('enabled:', '')
  const link = to ? <Link {...props} to={to} className={cls} /> : <a {...props} className={cls} />
  return tip ? <Tip text={tip} focusable={false}>{link}</Tip> : link
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading,
  className,
  children,
  autoFocus,
  tip,
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & { variant?: Variant; size?: Size; loading?: boolean; tip?: ReactNode }) {
  // `autoFocus` takes the keyboard without scrolling to the button: Continue sits under the feedback,
  // and the browser's own autofocus would open a long explanation at its bottom.
  const own = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (autoFocus) own.current?.focus({ preventScroll: true })
  }, [])
  const button = (
    <button
      {...props}
      ref={own}
      disabled={props.disabled || loading}
      className={buttonClass(variant, size, className)}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  )
  return tip ? <Tip text={tip} focusable={false}>{button}</Tip> : button
}

/** Hover for anything clickable that looks like a panel: its frame and fill brighten a little.
 * Nothing moves (hover is something you do all day: it should answer, not perform). */
export const LIFT = 'transition-[border-color,background-color] duration-150 hover:border-border-strong hover:bg-surface'

/** A HUD panel: a hairline frame with brighter corner brackets, over a near-opaque charcoal (so it
 * stays readable over whatever light is behind it). `bracket` colours the corners. */
export function Frame({
  className,
  children,
  interactive,
  style,
  bracket,
}: {
  className?: string
  children: ReactNode
  interactive?: boolean
  style?: CSSProperties
  bracket?: 'accent' | 'good' | 'warn' | 'bad'
}) {
  return (
    <div
      className={clsx('frame bg-bg/85 p-5', interactive && LIFT, className)}
      style={bracket ? ({ ...style, '--bracket': `var(--${bracket})` } as CSSProperties) : style}
    >
      {children}
    </div>
  )
}

/** A layer over the page for one job (submit a solution, read a file). It takes the keyboard and holds
 * Tab while it's open, Esc or a click outside closes it, and focus goes back to where it was. What you
 * type in one is a draft (drafts.ts), so a stray click throws nothing away. */
export function Dialog({
  label,
  onClose,
  className,
  children,
}: {
  label: string
  onClose: () => void
  className?: string
  children: ReactNode
}) {
  const box = useRef<HTMLDivElement>(null)
  useRestoreFocus()
  useFocusTrap(box)
  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) box.current?.focus()
  }, [])
  useEffect(() => {
    // Caught first: Esc here closes this, not whatever the page under it does with Esc.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return createPortal(
    // (mousedown, so a drag that starts in a field and ends outside doesn't close it)
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={clsx('max-h-[90vh] w-full overflow-y-auto border border-border-strong bg-bg outline-none', className)}
      >
        {children}
      </div>
    </div>,
    document.body,
  )
}

/** A number box that lets you type: what you type stays as typed, a number in range is taken at
 * once, and on leaving the box a blank goes back to the number it had when you came to it and one out
 * of range is brought into it. (A box that clamps on every key turns "4" of "45" into the minimum.) */
export function NumberField({
  label,
  value,
  onChange,
  onUnfinished,
  onEmpty,
  min,
  max,
  step,
  placeholder,
  className = 'field w-20 px-2 py-1 text-sm tabular-nums',
}: {
  label: string
  value: number | null
  onChange: (n: number) => void
  /** What's typed isn't one it can take, so far. */
  onUnfinished?: () => void
  /** For a number you may leave out (`value` null, and what that means as its `placeholder`): it's been emptied. */
  onEmpty?: () => void
  min: number
  max?: number
  step?: number | 'any'
  placeholder?: string
  className?: string
}) {
  const shown = value === null ? '' : String(value)
  const [text, setText] = useState(shown)
  const [before, setBefore] = useState(value)
  // A change from outside (a reload) shows at once; one that came from this box is already shown.
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    if (Number(text) !== value || text.trim() === '') setText(shown)
  }
  const inRange = (n: number) => Number.isFinite(n) && n >= min && (max === undefined || n <= max)
  return (
    <input
      type="number"
      inputMode="decimal"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      value={text}
      onFocus={() => setBefore(value)}
      onChange={(e) => {
        setText(e.target.value)
        const n = Number(e.target.value)
        const blank = e.target.value.trim() === ''
        if (blank && onEmpty && !e.target.validity.badInput) onEmpty()
        else if (!blank && inRange(n)) onChange(n)
        else onUnfinished?.()
      }}
      onBlur={() => {
        const n = Number(text)
        const blank = text.trim() === '' || !Number.isFinite(n)
        if (blank && (onEmpty || before === null)) return setText(shown)
        const kept = blank ? before! : Math.min(max ?? Infinity, Math.max(min, n))
        setText(String(kept))
        const unfinished = onUnfinished && (blank || !inRange(n)) // and said so: this is what it came to
        if (kept !== value || unfinished) onChange(kept)
      }}
      className={className}
    />
  )
}

/** Whole seconds since `active` turned on (0 while it's off): for saying more as a wait goes on. */
export function useWaitSeconds(active: boolean, restart: unknown = 0): number {
  const [seconds, setSeconds] = useState(0)
  // A new `restart` counts again from 0 (a request sent again).
  useEffect(() => {
    setSeconds(0)
    if (!active) return
    const start = Date.now()
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(t)
  }, [active, restart])
  return active ? seconds : 0
}

/** What a wait on Claude says as it goes on (NN/g's limits: past about 10 s people need to hear
 * it's still working, and past a minute what happens to what they gave it). */
export function waitingText(seconds: number, say: { now: string; slow: string; long: string }): string {
  return seconds >= 60 ? say.long : seconds >= 10 ? say.slow : say.now
}

/** Marking an answer: what the wait says as it goes on. */
export const MARKING = {
  now: 'Marking your answer…',
  slow: 'Still marking: longer answers and close calls take a little while.',
  long: 'Still marking. Your answer is kept here: it can take a minute or two when Claude is busy.',
}

/** A quiet text button that copies `text` (code, a path, a file:lines reference), saying so briefly. */
export function CopyText({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const [copied, copy] = useCopy(text)
  return (
    <button type="button" onClick={copy} className={clsx('inline-flex items-center gap-1 text-xs text-muted hover:text-text', className)}>
      {copied === 'copied' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      <span aria-live="polite">{copied === 'copied' ? 'Copied' : copied === 'failed' ? "Couldn't copy" : label}</span>
    </button>
  )
}

/** Copies `text` when called, then says how it went for a moment: 'copied', or 'failed' (no clipboard,
 * or the browser said no). */
export function useCopy(text: string): ['idle' | 'copied' | 'failed', () => void] {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const t = setTimeout(() => setState('idle'), state === 'failed' ? 3000 : 1500)
    return () => clearTimeout(t)
  }, [state])
  const copy = () => {
    if (!navigator.clipboard) return setState('failed')
    navigator.clipboard.writeText(text).then(
      () => setState('copied'),
      () => setState('failed'),
    )
  }
  return [state, copy]
}

/** A row that opens something: the whole row is the target (its main link, `ROW_LINK`, is stretched
 * over it) and it answers the pointer, while the other controls in it (`ROW_ABOVE`) stay their own.
 * Only for rows where a click goes somewhere: nothing else should light up under the pointer. */
export const ROW = 'group/row relative transition-colors duration-150 hover:bg-surface'
export const ROW_LINK = "font-medium transition-colors duration-150 group-hover/row:text-accent after:absolute after:inset-0 after:content-['']"
export const ROW_ABOVE = 'relative z-10'

/** A panel. Every card in the app is a HUD frame now. */
export const Card = Frame

/** A readout: a lowercase mono label and its value, as on an instrument. */
export function Telemetry({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <div className={clsx('flex items-baseline justify-between gap-4', className)}>
      <span className="eyebrow text-muted">{label}</span>
      <span className="font-mono text-sm text-text tabular-nums">{value}</span>
    </div>
  )
}

/** A hairline across. */
export function Rule({ className }: { className?: string }) {
  return <hr className={clsx('border-0 border-t border-border', className)} />
}

const GLYPHS = '01<>/[]{}#*+=~:;'

/** `text` with everything past `t` (0..1 of its length) replaced by random code glyphs; spaces stay. */
export function scramble(text: string, t: number, rand = Math.random): string {
  const shown = Math.floor(text.length * t)
  return [...text].map((c, i) => (i < shown || c === ' ' ? c : GLYPHS[Math.floor(rand() * GLYPHS.length)])).join('')
}

/** A title that resolves out of code glyphs once, left to right, when it first appears (~0.4s). The
 * real text holds the space and is what screen readers and tests see; the glyphs are drawn over it and
 * kept inside it (wide ones would wrap where the text doesn't).
 * Off under Reduce motion or Fewer animations. */
export function DecodeTitle({ text, className }: { text: string; className?: string }) {
  const [shown, setShown] = useState<string | null>(() => (motionAllowed() ? scramble(text, 0) : null))
  useEffect(() => {
    if (!motionAllowed()) return
    let raf = 0
    const start = performance.now()
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / 420)
      setShown(t < 1 ? scramble(text, t) : null)
      if (t < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    // Frames can stall (a background tab, a busy moment): the title is never left scrambled.
    const settle = window.setTimeout(() => {
      cancelAnimationFrame(raf)
      setShown(null)
    }, 600)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(settle)
    }
  }, [text])
  return (
    <span className={clsx('relative inline-block', className)}>
      <span className={clsx(shown !== null && 'invisible')}>{text}</span>
      {shown !== null && (
        <span aria-hidden className="absolute inset-0 overflow-hidden">
          {shown}
        </span>
      )}
    </span>
  )
}

export function Badge({
  tone = 'muted',
  children,
  className,
}: {
  tone?: 'muted' | 'accent' | 'good' | 'warn' | 'bad'
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium',
        tone === 'muted' && 'bg-surface-2 text-muted',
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
      className={clsx('relative grid shrink-0 place-items-center border border-border-strong bg-bg', className)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg viewBox="200 260 624 504" className="relative h-[62%] w-[62%]">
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

/** Three dots brightening in turn: someone is writing. (A loop, because it's waiting; no bounce.) */
export function TypingDots({ className }: { className?: string }) {
  return (
    <span className={clsx('inline-flex items-center gap-1', className)} aria-label="Writing…">
      {[0, 1, 2].map((i) => (
        <span key={i} className="h-1.5 w-1.5 animate-wait-dot bg-accent" style={{ animationDelay: `${i * 160}ms` }} />
      ))}
    </span>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('shimmer', className)} aria-hidden />
}

/** Round the page you're on (keyed by its address): it rises in if you came by a click, a tap or Back, which is
 * settled as it opens (transitions.ts). `still`: not this time, since what it's in does. */
export function PageIn({ still = false, className, children }: { still?: boolean; className?: string; children: ReactNode }) {
  const [rises] = useState(() => !still && risesIn())
  return <div className={clsx(className, rises && 'animate-page-in')}>{children}</div>
}

/** A page's width and padding: most pages; the two with charts side by side; the ones you read down. */
export const PAGE = 'mx-auto max-w-5xl px-6 py-8'
export const PAGE_WIDE = 'mx-auto max-w-6xl px-6 py-8'
export const PAGE_NARROW = 'mx-auto max-w-4xl px-6 py-8'

/** A placeholder in the shape of what's loading, so nothing jumps when it arrives: a page (at that
 * page's `width`), Today's and Progress's `split` (the brain on the left, a column on the right), the Map's `full`
 * window, or a `section` inside a page that is already there. It waits a moment before showing: most
 * loads finish first, and a skeleton that flashes for 80ms reads as flicker. */
export function Loading({
  label = 'Loading…',
  shape = 'page',
  width = PAGE,
}: {
  label?: string
  shape?: 'page' | 'split' | 'full' | 'section'
  width?: string
}) {
  const shown = useAfter(180)
  const fade = clsx('transition-opacity duration-200', !shown && 'opacity-0')
  const rows = (
    <div className="space-y-2">
      <Skeleton className="h-12" />
      <Skeleton className="h-12" />
      <Skeleton className="h-12" />
    </div>
  )
  if (shape === 'section')
    return (
      <div className={fade} role="status">
        <span className="sr-only">{label}</span>
        {rows}
      </div>
    )
  if (shape === 'full')
    return (
      <div className={clsx('px-6 py-8', fade)} role="status">
        <span className="sr-only">{label}</span>
        <Skeleton className="h-7 w-56" />
        <Skeleton className="mt-2 h-4 w-80 max-w-full" />
      </div>
    )
  if (shape === 'split')
    return (
      <div className={clsx('grid min-h-[calc(100dvh-3.5rem)] gap-8 px-6 py-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,31rem)] lg:px-10', fade)} role="status">
        <span className="sr-only">{label}</span>
        <BrainRoom />
        <div className="flex flex-col justify-center gap-6">
          <div>
            <Skeleton className="h-3 w-40" />
            <Skeleton className="mt-3 h-10 w-72 max-w-full" />
          </div>
          <Skeleton className="h-52" />
          {rows}
        </div>
      </div>
    )
  return (
    <div className={clsx(width, fade)} role="status">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-7 w-56" />
      <Skeleton className="mt-2 h-4 w-80 max-w-full" />
      <div className="mt-8 grid gap-6 lg:grid-cols-3">
        <Skeleton className="h-48 lg:col-span-2" />
        <div className="space-y-6">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
      </div>
      <div className="mt-8">{rows}</div>
    </div>
  )
}

/** True once `ms` have passed since mounting. */
export function useAfter(ms: number) {
  const [after, setAfter] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setAfter(true), ms)
    return () => window.clearTimeout(timer)
  }, [ms])
  return after
}

/** False on the first paint, true just after: lets a bar or ring grow from zero on mount. */
export function useEntered() {
  const [entered, setEntered] = useState(() => !motionAllowed())
  useEffect(() => {
    const raf = requestAnimationFrame(() => setEntered(true))
    return () => cancelAnimationFrame(raf)
  }, [])
  return entered
}

/** A number that counts up to `target` (ease-out), for scores and recap tiles. Straight to the number
 * under Reduce motion or Fewer animations. */
export function useCountUp(target: number, ms = 800, delayMs = 0) {
  const [reduced] = useState(() => !motionAllowed())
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
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={`var(--${tone})`}
          strokeWidth={stroke}
          strokeLinecap="butt"
          strokeDasharray={c}
          strokeDashoffset={entered ? c * (1 - v) : c}
          style={{ transition: 'stroke-dashoffset 0.9s var(--ease-settle), stroke 0.3s' }}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  )
}

/** Something failed: what, in plain words (api.errorText), and a way to try again where there is one. */
export function ErrorBox({ error, onRetry, children }: { error: unknown; onRetry?: () => void; children?: ReactNode }) {
  return (
    <div role="alert" className="border border-bad/30 bg-bad-soft p-4 text-sm text-bad">
      <p className="flex items-start gap-2">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>{errorText(error)}</span>
      </p>
      {/* Where the fix is somewhere else, the way there. */}
      {error instanceof ApiError && error.code === 'billing' && (
        <a href="https://platform.claude.com/settings/billing" target="_blank" rel="noreferrer" className="mt-2 block underline">
          Open Anthropic billing
        </a>
      )}
      {error instanceof ApiError && error.code === 'no_api_key' && !CLOUD && (
        <Link to="/settings/claude" className="mt-2 block underline">
          Add your API key in Settings
        </Link>
      )}
      {error instanceof ApiError && error.code === 'budget' && !CLOUD && (
        <Link to="/settings/spending" className="mt-2 block underline">
          Change your budget in Settings
        </Link>
      )}
      {children}
      {onRetry && (
        <Button size="sm" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}

/** A page whose data didn't load: the error where the page would be, with Try again. */
export function PageError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  // On the Mac the top frame already says the app can't be reached (Layout): don't say it twice.
  const said = !CLOUD && isUnreachable(error)
  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      {said ? (
        <div className="text-sm text-muted">
          <p>This page will load once Personal Tutor is running again.</p>
          {onRetry && (
            <Button size="sm" className="mt-3" onClick={onRetry}>
              Try again
            </Button>
          )}
        </div>
      ) : (
        <ErrorBox error={error} onRetry={onRetry} />
      )}
    </div>
  )
}

const BAR_TONE = { accent: '', good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad' }

/** The heat ramp across a bar's full width: a short bar shows only its cool start, a full one ends
 * at orange, like the brain (light never goes yellow). Status tones (good, warn, bad) stay plain. */
export const HEAT_RAMP = 'linear-gradient(90deg, var(--heat-1), var(--heat-2) 30%, var(--heat-3) 65%, var(--heat-4))'

function rampFill(v: number): CSSProperties {
  return { backgroundImage: HEAT_RAMP, backgroundSize: `${100 / Math.max(v, 0.01)}% 100%` }
}

/** A bar from 0 to 1. Named (`label`), it's a progressbar a screen reader announces with its
 * percentage; unnamed, it's decoration beside text that already says the number, and hidden. */
export function ProgressBar({ value, className, tone = 'accent', label }: { value: number; className?: string; tone?: keyof typeof BAR_TONE; label?: string }) {
  const entered = useEntered()
  const v = Math.max(0, Math.min(1, value))
  const meaning = label
    ? { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(v * 100) }
    : { 'aria-hidden': true }
  return (
    <div className={clsx('h-1 w-full overflow-hidden bg-surface-2', className)} {...meaning}>
      <div
        className={clsx('h-full transition-[width] duration-700 ease-settle', BAR_TONE[tone])}
        style={{ width: `${(entered ? v : 0) * 100}%`, ...(tone === 'accent' ? rampFill(v) : {}) }}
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
        size === 'sm' && 'h-7 w-7',
        size === 'md' && 'h-9 w-9',
        size === 'lg' && 'h-12 w-12',
        solid ? 'bg-tone text-bg' : 'border border-border text-tone',
        className,
      )}
    >
      <Icon className={size === 'sm' ? 'h-3.5 w-3.5' : size === 'md' ? 'h-4 w-4' : 'h-6 w-6'} />
    </span>
  )
}

/** A page's title: one size and face everywhere… */
export const PAGE_TITLE = 'font-display text-[1.75rem] leading-tight font-medium'
/** …but for the two screens where the brain is forward and the title greets you (Today, Progress's replay). */
export const HERO_TITLE = 'font-display text-4xl leading-tight font-medium'

/** The way back up from a page about one thing (a topic to the map, an application to the list). */
export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="eyebrow group inline-flex items-center gap-1.5 text-muted hover:text-text">
      <ArrowLeft className="h-3.5 w-3.5 transition-transform duration-150 group-hover:-translate-x-0.5" aria-hidden />
      {children}
    </Link>
  )
}

/** The top of a page: where it sits (`back`, or an `eyebrow`), its title, a line on what it's for,
 * a quiet line of facts (`telemetry`), and its actions on the right. */
export function PageHeader({
  title,
  subtitle,
  actions,
  icon,
  tone = 'accent',
  eyebrow,
  back,
  telemetry,
}: {
  title: string
  subtitle?: ReactNode
  actions?: ReactNode
  icon?: IconType
  tone?: Tone
  eyebrow?: ReactNode
  back?: { to: string; label: string }
  telemetry?: ReactNode
}) {
  return (
    <div className={clsx('mb-8 flex flex-wrap items-end justify-between gap-4', `tone-${tone}`)}>
      <div className="flex min-w-0 items-center gap-3.5">
        {icon && <IconTile icon={icon} size="lg" />}
        <div className="min-w-0">
          {back && (
            <p className="mb-1.5">
              <BackLink to={back.to}>{back.label}</BackLink>
            </p>
          )}
          {eyebrow && <p className="eyebrow mb-1.5 text-muted">{eyebrow}</p>}
          <h1 className={PAGE_TITLE}>
            <DecodeTitle text={title} />
          </h1>
          {subtitle && <p className="mt-1.5 max-w-2xl text-sm text-muted">{subtitle}</p>}
          {telemetry && <p className="mt-1.5 font-mono text-xs text-muted">{telemetry}</p>}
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
        <H className="font-medium">{title}</H>
        {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

/** A headline number with its label and an icon: a readout in a frame. */
export function StatTile({ icon, tone = 'accent', label, value, note }: { icon: IconType; tone?: Tone; label: string; value: string; note?: ReactNode }) {
  return (
    <div className={clsx('frame bg-bg/85 p-4', `tone-${tone}`)}>
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow text-muted">{label}</p>
        <IconTile icon={icon} size="sm" />
      </div>
      <p className="mt-2 font-display text-2xl font-medium tabular-nums">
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
    const el = index < 0 ? undefined : (group.current?.children[index + 1] as HTMLElement | undefined) // [0] is the marker
    setMarker(el ? { left: el.offsetLeft, width: el.offsetWidth } : null)
  }, [index, options.length])
  return (
    <div ref={group} role="radiogroup" aria-label={label} onKeyDown={(e) => onRadioArrows(e, (i) => onChange(options[i].value))} className="relative inline-flex border border-border p-0.5">
      <span
        aria-hidden
        className={clsx(
          'absolute top-0.5 bottom-0.5 bg-surface-2 ring-1 ring-border-strong',
          'transition-[left,width] duration-300 ease-smooth',
          !marker && 'opacity-0',
        )}
        style={marker ?? undefined}
      />
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={radioStop(i, index)}
          onClick={() => onChange(o.value)}
          className={clsx(
            'relative font-medium transition-colors duration-150',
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
export function Chip({ active, onClick, disabled, children }: { active: boolean; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={clsx(
        'border px-3 py-1 font-mono text-xs transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50',
        active ? 'border-accent bg-accent-soft text-text' : 'border-border-strong text-muted hover:border-muted hover:text-text',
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
          'relative mt-0.5 h-5 w-9 shrink-0 transition-colors duration-200 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent',
          checked ? 'bg-accent' : 'bg-border-strong',
        )}
      >
        <span
          className={clsx(
            'absolute top-0.5 left-0.5 h-4 w-4 bg-text transition-transform duration-200 ease-smooth',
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
    <div className="flex flex-col items-center border border-border p-10 text-center">
      {icon && <IconTile icon={icon} size="lg" className="mb-3" />}
      <p className="font-medium">{title}</p>
      {children && <div className="mt-2 max-w-md text-sm text-muted">{children}</div>}
    </div>
  )
}

/** Five marks showing depth L1-L5: lit up to the edge, outlined at the target. */
export function LevelDots({ edge, target }: { edge: number; target: number }) {
  return (
    <span className="inline-flex items-center gap-1" role="img" aria-label={`Learned to L${edge} of a target of L${target}`}>
      {[1, 2, 3, 4, 5].map((l) => (
        <span
          key={l}
          className={clsx('h-2 w-2 border', l <= edge ? 'border-heat-4 bg-heat-4' : l === target ? 'border-accent' : 'border-border-strong')}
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
 * highlighted, and announced), a second press of the same key does it. Pressing another key arms
 * that one instead; Esc disarms. There's no time limit to confirm (WCAG 2.2.1). */
export function useTwoStep() {
  const [armed, setArmed] = useState<string | null>(null)
  useEffect(() => {
    if (armed === null) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setArmed(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [armed])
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

/** A button for what nothing brings back: the first press asks (`again` is what it says meanwhile), the second does it.
 * Esc, or going on to something else, lets it be. */
export function SureButton({ again, onSure, children, className, 'aria-label': label, ...props }: Omit<ComponentProps<typeof Button>, 'onClick' | 'onBlur'> & {
  again: string
  onSure: () => void
}) {
  const { armed, press, reset } = useTwoStep()
  return (
    <>
      <Button {...props} aria-label={armed ? undefined : label} className={clsx(className, armed && ARMED)} onClick={() => press('sure', onSure)} onBlur={reset}>
        {armed ? again : children}
      </Button>
      <ArmedNote armed={armed} />
    </>
  )
}

/** Says out loud that a two-step action is armed: a polite live region, empty while nothing is. */
export function ArmedNote({ armed, children = 'Press it again to confirm, or Esc to cancel.' }: { armed: unknown; children?: ReactNode }) {
  return (
    <span role="status" className="sr-only">
      {armed ? children : ''}
    </span>
  )
}

/** Fired when ⌘↵ leaves an answer box: Monaco handles its own keys, so the page never sees them. */
export const LEAVE_ANSWER = 'tutor:leave-answer'

/** A track's progress bar: the heat ramp while under way, green at its target (colour means status). */
export function TrackBar({ name, value, right, title }: { name: string; value: number; right: string; title?: string }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2 text-sm">
        <Tip text={title} className="min-w-0">
          <span className="truncate">{name}</span>
        </Tip>
        <span className="shrink-0 font-mono text-xs text-muted tabular-nums">{right}</span>
      </div>
      <ProgressBar value={value} tone={value >= 1 ? 'good' : 'accent'} className="h-1.5" label={name} />
    </div>
  )
}

type TipPlace = { below: boolean; left: number }
const TIP_GAP = 6 // mb-1.5 / mt-1.5
const TIP_MARGIN = 8 // the closest a hint comes to the window's edge

/** Where a hint goes: above its anchor unless that runs past `ceiling` (the top of the space it can
 * be seen in), lined up with the anchor's left edge unless that runs off a side (`left` is relative
 * to the anchor). */
export function tipPlace(anchor: DOMRect, tip: { width: number; height: number }, viewWidth: number, ceiling = 0): TipPlace {
  const below = anchor.top - TIP_GAP - tip.height < ceiling + TIP_MARGIN
  const overRight = anchor.left + tip.width - (viewWidth - TIP_MARGIN)
  return { below, left: Math.max(-Math.max(0, overRight), TIP_MARGIN - anchor.left) }
}

/** Where the room above `el` starts: the top of the nearest box that scrolls (it clips what sticks
 * out), or the bottom of a sticky header marked `data-tip-ceiling`, whichever is lower. */
function tipCeiling(el: HTMLElement): number {
  let top = 0
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p)
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'hidden') {
      top = p.getBoundingClientRect().top
      break
    }
  }
  for (const bar of document.querySelectorAll<HTMLElement>('[data-tip-ceiling]')) top = Math.max(top, bar.getBoundingClientRect().bottom)
  return top
}

/** A hint that a `title` would hide from keyboards, touch and screen readers: it shows on hover and
 * on focus, stays while the pointer is over it, closes with Esc (WCAG 1.4.13), and describes what it
 * wraps. `focusable={false}` when what it wraps is already a control. */
export function Tip({ text, children, className, focusable = true }: { text?: ReactNode; children: ReactNode; className?: string; focusable?: boolean }) {
  const id = useId()
  const [closed, setClosed] = useState(false)
  // Where nothing hovers (a phone, a tablet), a tap opens it and another closes it. A Tip around a
  // control leaves the tap to the control.
  const [tapped, setTapped] = useState(false)
  const tipRef = useRef<HTMLSpanElement>(null)
  const [place, setPlace] = useState<TipPlace>({ below: false, left: 0 })
  if (!text) return <span className={clsx('inline-flex', className)}>{children}</span>
  // Measured as it opens (CSS shows it on hover or focus): a hint at the top of the window, its
  // scrolling column or under a sticky header opens below instead, and one near a side moves in,
  // so it's always on screen.
  const fit = (e: { currentTarget: HTMLElement }) => {
    const box = tipRef.current?.getBoundingClientRect()
    if (!box?.width) return // not shown yet
    setPlace(tipPlace(e.currentTarget.getBoundingClientRect(), box, window.innerWidth, tipCeiling(e.currentTarget)))
  }
  return (
    <span
      className={clsx('group/tip relative inline-flex', className)}
      tabIndex={focusable ? 0 : undefined}
      aria-describedby={id}
      onMouseEnter={fit}
      onFocus={fit}
      onClick={(e) => {
        if (!focusable || !window.matchMedia?.('(hover: none)').matches) return
        const host = e.currentTarget
        setTapped((t) => !t)
        requestAnimationFrame(() => fit({ currentTarget: host }))
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !closed) {
          e.stopPropagation()
          setClosed(true)
          setTapped(false)
        }
      }}
      onMouseLeave={() => setClosed(false)}
      onBlur={() => {
        setClosed(false)
        setTapped(false)
      }}
    >
      {children}
      <span
        role="tooltip"
        id={id}
        ref={tipRef}
        style={{ left: place.left }}
        className={clsx(
          place.below ? 'top-full mt-1.5' : 'bottom-full mb-1.5',
          'absolute z-40 w-max max-w-64 border border-border-strong bg-surface px-2 py-1 text-left text-xs leading-snug font-normal tracking-normal whitespace-normal text-text normal-case shadow-lift',
          tapped && !closed ? 'block' : 'hidden',
          !closed && 'group-hover/tip:block group-focus-within/tip:block',
        )}
      >
        {text}
      </span>
    </span>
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
