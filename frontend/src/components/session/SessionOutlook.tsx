import { ListOrdered, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { OutlookBlock } from '../../api'
import { typing } from '../../focus'
import { plural } from '../../text'
import { Button, Dialog } from '../ui'

/** One stretch of what's left, in a few words: "New: Strings (lesson + 3 questions)". */
export function blockText(b: OutlookBlock): string {
  const lvl = b.level ? ` L${b.level}` : ''
  const qs = plural(b.questions, 'question')
  switch (b.kind) {
    case 'new':
      return `New: ${b.name}${lvl} (${b.lesson ? `lesson + ${qs}` : qs})`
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
export function SessionOutlook({ outlook }: { outlook?: OutlookBlock[] }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
      if (e.key === 'p' || e.key === 'P') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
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
        <button type="button" onClick={() => setOpen(true)} className="shrink-0 underline decoration-dotted underline-offset-2 hover:text-text" aria-keyshortcuts="P">
          Plan
        </button>
      )}
      {open && <PlanDialog outlook={outlook} onClose={() => setOpen(false)} />}
    </div>
  )
}

function PlanDialog({ outlook, onClose }: { outlook: OutlookBlock[]; onClose: () => void }) {
  const minutes = outlook.reduce((m, b) => m + b.minutes, 0)
  return (
    <Dialog label="The rest of this session" onClose={onClose} className="max-w-md p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-medium">
          <ListOrdered className="h-4 w-4 text-muted" /> The rest of this session
        </h2>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close">
          <X className="h-4 w-4" />
        </Button>
      </div>
      <ol className="space-y-1.5 text-sm">
        {outlook.map((b, i) => (
          <li key={i} className="flex items-baseline justify-between gap-3">
            <span>{blockText(b)}</span>
            {b.minutes > 0 && <span className="shrink-0 text-micro text-muted">~{b.minutes} min</span>}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-micro text-muted">
        About {minutes} min after this step. It changes as you answer: a miss adds a retry, and a level you learn drops its remaining questions.
      </p>
    </Dialog>
  )
}
