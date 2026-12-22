import clsx from 'clsx'
import { ListOrdered, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { OutlookBlock } from '../../api'
import { duration } from '../../customSession'
import { forPage, typing } from '../../focus'
import { plural } from '../../text'
import { Badge, Button, Dialog } from '../ui'

/** One stretch of what's left, in a few words: "New: Strings (lesson + 3 questions)". */
export function blockText(b: OutlookBlock): string {
  const lvl = b.level ? ` L${b.level}` : ''
  const qs = plural(b.questions, 'question')
  switch (b.kind) {
    case 'new':
      return `New: ${b.name}${lvl} (${b.lesson ? `lesson + ${qs}` : qs})`
    case 'check':
      return `Quick check on ${b.name}`
    case 'practice':
      return `${plural(b.questions, 'more question')} on ${b.name}${lvl}`
    case 'review':
      return plural(b.questions, 'review')
    case 'retry':
      return `Retry ${b.name}${lvl}`
    case 'coding':
      return `Coding on ${b.name}`
    case 'leetcode':
      return 'A LeetCode problem'
    case 'build':
      return `Build: ${b.name}`
    default:
      return b.name ?? 'One more step'
  }
}

/** The rest of the session in one quiet line ("Next: … · then …"); P or Plan shows all of it. */
export function SessionOutlook({ outlook, custom }: { outlook?: OutlookBlock[]; custom?: boolean }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // (With the plan open, P is how you put it away.)
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || (open ? e.repeat : !forPage(e))) return
      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault()
        setOpen(!open)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  if (!outlook) return null
  const [first, second] = outlook
  return (
    <div className="mt-0.5 flex items-center gap-2 text-micro text-muted">
      <span className="min-w-0 truncate">
        {first ? (
          <>
            Next: {blockText(first)}
            {second && <> · then {blockText(second)}</>}
            {outlook.length > 2 && ' …'}
          </>
        ) : (
          'This is the last step'
        )}
      </span>
      {outlook.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-keyshortcuts="P"
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border px-1.5 py-0.5 text-muted transition-colors duration-150 hover:border-border-strong hover:bg-surface hover:text-text"
        >
          <ListOrdered className="h-3 w-3" aria-hidden />
          Plan
          <kbd aria-hidden className="ml-0.5 leading-tight">P</kbd>
        </button>
      )}
      {open && <PlanDialog outlook={outlook} custom={custom} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** One stretch of what's left, split for the plan's rows: a kind, a title and a detail line. */
export function blockParts(b: OutlookBlock): { kind: string; title: string; level: number | null; detail: string | null } {
  const qs = plural(b.questions, 'question')
  const named = (kind: string, detail: string | null = null) => ({ kind, title: b.name ?? 'One more step', level: b.level, detail })
  switch (b.kind) {
    case 'new':
      return named('New', b.lesson ? `lesson + ${qs}` : qs)
    case 'check':
      return named('Check', `${qs}: pass and its lessons are skipped`)
    case 'practice':
      return named('Practice', plural(b.questions, 'more question'))
    case 'review':
      return { kind: 'Review', title: plural(b.questions, 'review'), level: null, detail: 'topics due again' }
    case 'retry':
      return named('Retry', 'another go after a miss')
    case 'coding':
      return named('Coding')
    case 'leetcode':
      return { kind: 'LeetCode', title: 'A LeetCode problem', level: null, detail: null }
    case 'build':
      return named('Build')
    default:
      return named('Step')
  }
}

function PlanDialog({ outlook, custom, onClose }: { outlook: OutlookBlock[]; custom?: boolean; onClose: () => void }) {
  const minutes = outlook.reduce((m, b) => m + b.minutes, 0)
  const questions = outlook.reduce((n, b) => n + b.questions, 0)
  let elapsed = 0
  return (
    <Dialog label="The rest of this session" onClose={onClose} className="max-w-lg">
      <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-border bg-bg px-5 pt-4 pb-3">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <ListOrdered className="h-4 w-4 text-accent" aria-hidden /> The rest of this session
          </h2>
          <p className="mt-1 text-xs text-muted tabular-nums">
            {plural(outlook.length, 'stretch', 'stretches')} · {plural(questions, 'question')} · about {duration(minutes)} after this step
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <ol className="px-5 py-2">
        {outlook.map((b, i) => {
          const p = blockParts(b)
          elapsed += b.minutes
          const last = i === outlook.length - 1
          return (
            <li key={i} className="relative flex gap-3 py-2.5">
              {/* the timeline: a dot per stretch, joined by a thin line */}
              <span aria-hidden className="relative flex w-3 shrink-0 justify-center pt-1.5">
                <span className={clsx('z-[1] h-2 w-2 rounded-full', i === 0 ? 'bg-accent' : 'border border-border-strong bg-bg')} />
                {!last && <span className="absolute top-3.5 -bottom-4 w-px bg-border" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <Badge tone={i === 0 ? 'accent' : 'muted'} className="px-1.5 py-0 text-label">
                    {i === 0 ? `Next · ${p.kind}` : p.kind}
                  </Badge>
                  {p.level && <span className="font-mono text-label text-muted">L{p.level}</span>}
                </div>
                <p className="mt-1 truncate text-sm text-text">{p.title}</p>
                {p.detail && <p className="text-xs text-muted">{p.detail}</p>}
              </div>
              {b.minutes > 0 && (
                <div className="shrink-0 pt-0.5 text-right tabular-nums">
                  <p className="text-compact text-text">~{duration(b.minutes)}</p>
                  <p className="text-micro text-muted">{duration(elapsed)} in</p>
                </div>
              )}
            </li>
          )
        })}
      </ol>
      <p className="border-t border-border px-5 py-3 text-xs text-muted">
        {custom
          ? 'It changes as you answer: a check you pass skips its lessons, and the time saved can add more levels. The session runs until these are learned, or you end it.'
          : 'It changes as you answer: a miss adds a retry, and a level you learn drops its remaining questions.'}{' '}
        Press P or Esc to close.
      </p>
    </Dialog>
  )
}
