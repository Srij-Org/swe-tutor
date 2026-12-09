// An answer box that makes writing maths easy: the topic's most-used symbols above it, a search
// for any symbol by name (⌥M), Tab to hop between the boxes of a formula, and a live preview.
// Symbols go in as LaTeX between $ signs, which the preview, the grader and Obsidian all render.

import clsx from 'clsx'
import { Search, Sigma } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from 'react'
import { Markdown } from '../Markdown'
import { AS_TYPED, Tip } from '../ui'
import { searchSymbols, symbolsFor, usesMaths, type MathSymbol } from './symbols'
import { CLOUD } from '../../mode'
import { altChord } from '../../platform'

type Topic = { id: string; track_id: string }

/** How many unescaped $ come before `pos`: odd means the cursor is inside maths. */
function inMath(text: string, pos: number) {
  let n = 0
  for (let i = 0; i < pos; i++) if (text[i] === '$' && text[i - 1] !== '\\') n++
  return n % 2 === 1
}

export function MathTextarea({
  value,
  onChange,
  topic,
  compact = false,
  preview = true,
  onKeyDown,
  className,
  disabled,
  ...rest
}: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string
  onChange: (value: string) => void
  topic?: Topic
  /** Just a ∑ button (for small boxes like the tutor chat). */
  compact?: boolean
  preview?: boolean
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [open, setOpen] = useState(false)
  const quick = symbolsFor(topic)
  // The full symbol bar only where answers use maths; elsewhere (Git, SQL, networking...) the
  // small ∑ button, so the box isn't cluttered with symbols nobody needs there.
  const small = compact || (topic !== undefined && !usesMaths(topic))

  const insert = (s: MathSymbol) => {
    const el = ref.current
    const start = el?.selectionStart ?? value.length
    const end = el?.selectionEnd ?? start
    const selected = value.slice(start, end)
    const math = inMath(value, start)
    let body = s.latex
    if (selected && body.includes('{}')) body = body.replace('{}', `{${selected}}`) // e.g. select x, then hat
    const text = math ? body : `$${body.trimEnd()}$`
    const box = text.indexOf('{}')
    // Into the first empty box; otherwise after the symbol (still inside the maths, so you can keep going).
    const caret = start + (box >= 0 ? box + 1 : math ? text.length : text.length - 1)
    onChange(value.slice(0, start) + text + value.slice(end))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(caret, caret)
    })
  }

  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget
    if (e.altKey && e.code === 'KeyM') {
      e.preventDefault() // ⌥M would otherwise type µ
      setOpen(true)
      return
    }
    if (e.key === 'Tab' && !e.shiftKey && inMath(value, el.selectionStart)) {
      // Next empty box in this formula, else just past its closing $.
      const pos = el.selectionStart
      const close = value.indexOf('$', pos)
      const box = value.indexOf('{}', pos)
      const target = box >= 0 && (close < 0 || box < close) ? box + 1 : close >= 0 ? close + 1 : -1
      if (target >= 0) {
        e.preventDefault()
        el.setSelectionRange(target, target)
        return
      }
    }
    onKeyDown?.(e)
  }

  const textarea = (
    <textarea
      {...AS_TYPED}
      ref={ref}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={keyDown}
      className={clsx(className, small && !compact && 'pr-10')}
      {...rest}
    />
  )
  const panel = open && (
    <SymbolSearch
      quick={quick}
      above={compact}
      onPick={(s) => {
        insert(s)
        setOpen(false)
      }}
      onClose={() => {
        setOpen(false)
        ref.current?.focus()
      }}
    />
  )

  if (small)
    return (
      <div className={clsx('relative min-w-0', compact ? 'flex-1' : 'space-y-2')}>
        {textarea}
        {!disabled && !CLOUD && (
          <Tip text={`Insert a maths symbol (${altChord('M')})`} focusable={false} className="absolute right-2 top-2">
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpen((o) => !o)}
              aria-label="Insert a maths symbol"
              className="rounded-md p-1 text-muted hover:bg-surface-2 hover:text-accent"
            >
              <Sigma className="h-4 w-4" />
            </button>
          </Tip>
        )}
        {panel}
        {!compact && preview && value.includes('$') && (
          <div className="rounded-lg border border-dashed border-border p-3">
            <Markdown>{value}</Markdown>
          </div>
        )}
      </div>
    )

  return (
    <div className="space-y-2">
      {!disabled && (
        <div className="relative flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-xs text-muted">
            <Sigma className="h-3.5 w-3.5" /> Maths
          </span>
          {quick.map((s) => (
            <button
              key={s.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()} // keep the cursor where it is
              onClick={() => insert(s)}
              title={`${s.name}: ${s.latex.trim()}`}
              className="h-8 min-w-8 rounded-md border border-border bg-surface px-2 text-sm hover:border-accent hover:text-accent"
            >
              {s.glyph}
            </button>
          ))}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpen((o) => !o)}
            className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-muted hover:border-accent hover:text-accent"
          >
            <Search className="h-3.5 w-3.5" /> Search symbols <kbd>{altChord('M')}</kbd>
          </button>
          {panel}
        </div>
      )}
      {textarea}
      {preview && value.includes('$') && (
        <div className="rounded-lg border border-dashed border-border p-3">
          <p className="mb-1 text-xs text-muted">Preview · Tab jumps to the next box or out of the maths</p>
          <Markdown>{value}</Markdown>
        </div>
      )}
    </div>
  )
}

/** Type a name ("sum of", "sigma", "not equal") and pick with ↑↓ Enter. */
function SymbolSearch({
  quick,
  above,
  onPick,
  onClose,
}: {
  quick: MathSymbol[]
  above: boolean
  onPick: (s: MathSymbol) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const results = query.trim() ? searchSymbols(query) : quick

  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) onClose()
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [onClose])

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation() // the session's own shortcuts shouldn't fire while searching
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (results[active]) onPick(results[active])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <div
      ref={box}
      className={clsx(
        'absolute right-0 z-30 w-80 overflow-hidden rounded-lg border border-border bg-surface shadow-lg',
        above ? 'bottom-full mb-1' : 'top-full mt-1',
      )}
    >
      <div className="flex items-center gap-2 border-b border-border px-3">
        <Search className="h-4 w-4 shrink-0 text-muted" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={keyDown}
          placeholder="Search: sum of, sigma, integral, not equal…"
          className="h-10 w-full bg-transparent text-sm outline-none"
        />
      </div>
      {!query.trim() && <p className="px-3 pt-2 text-xs text-muted">Common for this topic</p>}
      <ul className="max-h-72 overflow-y-auto p-1">
        {results.map((s, i) => (
          <li key={s.id}>
            <button
              type="button"
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(s)}
              className={clsx('flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left', i === active && 'bg-accent-soft')}
            >
              <span className="w-12 shrink-0 text-center text-base">{s.glyph}</span>
              <span className="min-w-0">
                <span className="block text-sm">{s.name}</span>
                <code className="block truncate text-xs text-muted">{s.latex.trim()}</code>
              </span>
            </button>
          </li>
        ))}
        {results.length === 0 && <li className="px-2 py-3 text-sm text-muted">No symbol by that name. Try “sum”, “theta”, “matrix”.</li>}
      </ul>
    </div>
  )
}
