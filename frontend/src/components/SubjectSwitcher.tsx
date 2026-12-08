// The subject you're in, in the header, and the menu that takes you to another: each subject is its own
// space (subject.tsx). With one subject it's just its name. Reviews waiting elsewhere show beside each.
// The phone has it too, without Add and Manage: adding and arranging subjects is done on the Mac.
import clsx from 'clsx'
import { BookPlus, Check, ChevronDown, Settings2 } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router'
import { CLOUD } from '../mode'
import { useCurrentSubject, useSwitchSubject } from '../subject'
import { plural } from '../text'

export function SubjectSwitcher() {
  const { subject, active } = useCurrentSubject()
  const switchTo = useSwitchSubject()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]

  useEffect(() => {
    if (!open) return
    items()[Math.max(0, active.findIndex((s) => s.id === subject?.id))]?.focus()
    const away = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open, active, subject?.id])

  if (!subject) return null
  if (active.length < 2) return <span className="truncate text-sm text-muted">{subject.name}</span>

  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const onKey = (e: KeyboardEvent) => {
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      all[e.key === 'Home' ? 0 : all.length - 1]?.focus()
    } else if (e.key === 'Tab') setOpen(false)
  }
  const go = (to: () => void) => {
    setOpen(false)
    to()
  }

  return (
    <div className="relative min-w-0">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Subject: ${subject.name}. Switch subject`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            setOpen(true)
          }
        }}
        className="inline-flex max-w-full items-center gap-1.5 border border-transparent px-1.5 py-0.5 text-sm text-accent transition-colors duration-150 hover:border-border"
      >
        <span className="truncate">{subject.name}</span>
        <ChevronDown className={clsx('h-3.5 w-3.5 shrink-0 transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="Your subjects"
          onKeyDown={onKey}
          className="absolute top-full left-0 z-50 mt-1.5 w-72 max-w-[calc(100vw-2rem)] border border-border-strong bg-bg py-1 shadow-card"
        >
          {active.map((s) => (
            <button
              key={s.id}
              type="button"
              role="menuitemradio"
              aria-checked={s.id === subject.id}
              tabIndex={-1}
              onClick={() => go(() => switchTo(s.id))}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-surface focus:bg-surface focus:outline-none"
            >
              <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: `var(--subject-${s.accent})` }} />
              <span className="min-w-0 flex-1 truncate">{s.name}</span>
              {s.due > 0 && <span className="shrink-0 font-mono text-label text-muted">{plural(s.due, 'review')} due</span>}
              {s.id === subject.id && <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden />}
            </button>
          ))}
          {!CLOUD && <>
          <div role="separator" className="my-1 border-t border-border" />
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => go(() => navigate('/subjects/new'))}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-muted hover:bg-surface hover:text-text focus:bg-surface focus:text-text focus:outline-none">
            <BookPlus className="h-4 w-4" aria-hidden /> Add a subject
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => go(() => navigate('/settings#subjects'))}
            className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm text-muted hover:bg-surface hover:text-text focus:bg-surface focus:text-text focus:outline-none">
            <Settings2 className="h-4 w-4" aria-hidden /> Manage subjects
          </button>
          </>}
        </div>
      )}
    </div>
  )
}
