import clsx from 'clsx'
import { BookOpen, CheckCircle2, Code2, ExternalLink, FileText, FlaskConical, GraduationCap, PlayCircle, Undo2 } from 'lucide-react'
import { useState } from 'react'
import { api, type Resource } from '../api'
import { Badge, Button, IconTile, LIFT, type Tone } from './ui'

const KIND_ICON: Record<string, typeof FileText> = {
  video: PlayCircle,
  article: FileText,
  docs: BookOpen,
  book: BookOpen,
  course: GraduationCap,
  lab: FlaskConical,
  leetcode: Code2,
}

const KIND_TONE: Record<string, Tone> = {
  video: 'rose',
  article: 'sky',
  docs: 'teal',
  book: 'amber',
  course: 'violet',
  lab: 'emerald',
  leetcode: 'fuchsia',
}

const STATUSES: Resource['status'][] = ['todo', 'doing', 'done', 'skipped']

export function ResourceRow({ r, onChange, showTopic }: { r: Resource; onChange: () => void; showTopic?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const Icon = KIND_ICON[r.kind] ?? FileText
  const setStatus = async (status: Resource['status']) => {
    setBusy(true)
    setError(null)
    try {
      await api.patch(`/resources/${r.id}`, { status })
      onChange()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const done = r.status === 'done'
  const skipped = r.status === 'skipped'
  return (
    <div
      className={clsx(
        'flex gap-3 rounded-xl border p-3 shadow-card',
        LIFT,
        done ? 'border-good/30 bg-good-soft' : 'border-border bg-surface',
        skipped && 'opacity-60',
      )}
    >
      {done ? (
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-good/15 text-good" aria-label="Done">
          <CheckCircle2 className="h-5 w-5" />
        </span>
      ) : (
        <IconTile icon={Icon} tone={KIND_TONE[r.kind] ?? 'slate'} />
      )}
      <div className="min-w-0 flex-1">
        <a
          href={r.url}
          target="_blank"
          rel="noreferrer"
          onClick={() => r.status === 'todo' && setStatus('doing')}
          className={clsx('inline-flex items-center gap-1 font-medium hover:text-accent', done && 'text-good')}
        >
          {r.title} <ExternalLink className="h-3 w-3" />
        </a>
        <p className="text-xs text-muted">
          {[r.author, r.kind, r.est_minutes ? `~${r.est_minutes} min` : null, r.level, !r.free ? 'paid' : null]
            .filter(Boolean)
            .join(' · ')}
          {showTopic && r.topic_name && ` · ${r.topic_name}`}
        </p>
        {r.why && !done && !skipped && <p className="mt-1 text-sm text-muted">{r.why}</p>}
        {done && (
          <p className="mt-1 text-xs text-good">
            Finished. Your next session asks you a couple of questions on it, and again in a week, so it sticks.
          </p>
        )}
        {error && <p className="mt-1 text-xs text-bad">Couldn't save: {error}</p>}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        {!r.validated && !done && <Badge tone="warn">link unverified</Badge>}
        {done || skipped ? (
          <div className="flex items-center gap-1">
            <Badge tone={done ? 'good' : 'neutral'}>{done ? 'Done' : 'Skipped'}</Badge>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setStatus('todo')}
              loading={busy}
              title={done ? 'Not finished after all: move it back to your to-do list' : 'Move it back to your to-do list'}
            >
              <Undo2 className="h-4 w-4" /> Undo
            </Button>
          </div>
        ) : (
          <select
            value={r.status}
            disabled={busy}
            onChange={(e) => setStatus(e.target.value as Resource['status'])}
            className="field px-2 py-1 text-xs"
            aria-label="Status"
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  )
}
