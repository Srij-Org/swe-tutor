// The session header's "More" menu: the actions you rarely need (put a question off, report a bad
// one, the keyboard shortcuts), each saying what it does, so the header keeps only Back and End.
// A menu as the subject switcher is one: arrow keys, Home/End, Esc or a click away closes it.
import clsx from 'clsx'
import { MoreHorizontal, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ARMED } from '../ui'

export type MoreItem = {
  key: string
  icon: LucideIcon
  label: string
  /** One line on what it does (shown, not a hover title). */
  note: string
  onSelect: () => void
  /** A first press that only arms it (a two-press action): the menu stays open for the second. */
  armed?: boolean
  /** Arming, not acting: keep the menu open after this press. */
  keepOpen?: boolean
}

export function MoreMenu({ items, onOpen }: { items: MoreItem[]; onOpen?: () => void }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const all = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]

  useEffect(() => {
    if (!open) return
    all()[0]?.focus()
    const away = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  if (!items.length) return null
  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const onKey = (e: KeyboardEvent) => {
    const list = all()
    const at = list.indexOf(document.activeElement as HTMLElement)
    // The menu's keys are its own: the page's shortcuts (⌥← back, P plan) wait until it's closed.
    e.stopPropagation()
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      list[(at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      list[e.key === 'Home' ? 0 : list.length - 1]?.focus()
    } else if (e.key === 'Tab') setOpen(false)
  }

  return (
    <div className="relative">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More"
        onClick={() => {
          setOpen((o) => !o)
          onOpen?.()
        }}
        className="grid h-8 w-8 place-items-center text-muted hover:text-text"
      >
        <MoreHorizontal className="h-5 w-5" aria-hidden />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="More session actions"
          onKeyDown={onKey}
          className="absolute top-full right-0 z-50 mt-1.5 w-80 max-w-[calc(100vw-2rem)] border border-border-strong bg-bg py-1 shadow-card"
        >
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                if (!it.keepOpen) setOpen(false)
                it.onSelect()
              }}
              className={clsx(
                'flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-surface focus:bg-surface focus:outline-none',
                it.armed && ARMED,
              )}
            >
              <it.icon className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-hidden />
              <span className="min-w-0">
                <span className="block text-sm">{it.label}</span>
                <span className="block text-xs text-muted">{it.note}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
