// Notes in your own words: written after a mistake (prompted by the points you missed),
// checked by Claude for accuracy, and shown back next to lessons and after you answer.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Archive, CheckCircle2, NotebookPen, Pencil, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { api, errorText, type LearnerNote } from '../../api'
import { readDraft, useDraft } from '../../drafts'
import { INLINE, Markdown } from '../Markdown'
import { MathTextarea } from '../math/MathTextarea'
import { Fold } from '../Fold'
import { island } from '../Island'
import { Button, LEVEL_NAMES, Tip } from '../ui'

const SOFT_LIMIT = 60 // words: what you'll actually remember

function words(text: string) {
  return text.trim().split(/\s+/).filter(Boolean).length
}

/** A note as it came with its page, asked for again only while Claude's check is on its way (a few
 * seconds). */
function useNote(initial: LearnerNote) {
  return useQuery({
    queryKey: ['note', initial.id],
    queryFn: () => api.get<LearnerNote>(`/notes/${initial.id}`),
    initialData: initial,
    staleTime: Infinity,
    refetchInterval: (q) => (q.state.data?.checking ? 2000 : false),
  })
}

/** ✓, or what's off: a wrong point in your own words would stick, so it's flagged. A check that never
 * ran says so, and `editable` offers it. */
function NoteCheckLine({ note, editable }: { note: LearnerNote; editable: boolean }) {
  const qc = useQueryClient()
  const check = useMutation({
    mutationFn: () => api.post<LearnerNote>(`/notes/${note.id}/check`),
    onSuccess: (checked) => qc.setQueryData(['note', note.id], checked),
    meta: { inline: true },
  })
  if (!note.check)
    return note.checking || check.isPending ? (
      <p className="text-xs text-muted">Checking…</p>
    ) : (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        <span>Not checked yet</span>
        {editable && <button className="hover:text-accent" onClick={() => check.mutate()}>Check it</button>}
        {check.error && <span role="alert" className="text-bad">{errorText(check.error)}</span>}
      </div>
    )
  if (note.check.ok)
    return (
      <p className="inline-flex items-center gap-1 text-xs text-good">
        <CheckCircle2 className="h-3.5 w-3.5" /> Accurate
      </p>
    )
  return (
    <div className="flex gap-1.5 rounded-md bg-warn-soft p-2 text-xs text-warn">
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <Markdown className="prose-sm! [&_p]:my-0">{note.check.comment || 'Something in this note isn’t quite right.'}</Markdown>
    </div>
  )
}

/** One note: your words, its level and date, the check, and edit / archive (which the card then says,
 * with a way back while it's on screen). */
export function NoteCard({ note: initial, topic, editable = true }: { note: LearnerNote; topic?: { id: string; track_id: string }; editable?: boolean }) {
  const qc = useQueryClient()
  const note = useNote(initial).data
  const draft = `note:${note.id}`
  const [editing, setEditing] = useState(() => editable && readDraft(draft) !== undefined) // an edit you began
  const [text, setText, forget] = useDraft(draft, () => note.text)
  const save = useMutation({
    mutationFn: (body: { text?: string; archived?: boolean }) => api.patch<LearnerNote>(`/notes/${note.id}`, body),
    onSuccess: (updated, body) => {
      qc.setQueryData(['note', note.id], updated)
      if (body.text !== undefined) {
        forget()
        void qc.invalidateQueries({ queryKey: ['notes', note.topic_id] })
      }
      setEditing(false)
    },
    meta: { inline: true },
  })
  const failed = save.error && <p role="alert" className="text-sm text-bad">{errorText(save.error)}</p>
  if (note.archived)
    return (
      <div className="space-y-2 rounded-lg border border-border p-3 text-sm text-muted">
        <p>
          Archived: this note won't come up again.{' '}
          <button className="text-accent hover:underline" onClick={() => save.mutate({ archived: false })}>Put it back</button>
        </p>
        {failed}
      </div>
    )
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      {editing ? (
        <>
          <MathTextarea value={text} onChange={setText} topic={topic} compact rows={3}
            className="w-full rounded-md border border-border bg-surface p-2 pr-9 text-sm outline-none focus:border-accent" />
          <div className="flex gap-2">
            <Button size="sm" variant="primary" onClick={() => save.mutate({ text })} loading={save.isPending} disabled={!text.trim()}>Save</Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                forget()
                setEditing(false)
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Markdown className="prose-sm!">{note.text}</Markdown>
      )}
      {failed}
      <NoteCheckLine note={note} editable={editable} />
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
        <span>
          L{note.level} {LEVEL_NAMES[note.level]} · {new Date(note.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
          {note.part && ` · ${note.part}`}
        </span>
        {editable && !editing && (
          <>
            <button
              className="inline-flex items-center gap-1 hover:text-accent"
              onClick={() => {
                save.reset()
                setText(note.text)
                setEditing(true)
              }}
            >
              <Pencil className="h-3 w-3" /> Edit
            </button>
            <Tip text="Hide it: you don't need it any more" focusable={false}>
              <button className="inline-flex items-center gap-1 hover:text-accent" onClick={() => save.mutate({ archived: true })}>
                <Archive className="h-3 w-3" /> Archive
              </button>
            </Tip>
          </>
        )}
      </div>
      {note.question && (
        <Fold name={`question ${note.id}`} className="text-xs text-muted">
          <summary className="cursor-pointer">The question it came from</summary>
          <div className="mt-1"><Markdown className="prose-sm!">{note.question}</Markdown></div>
        </Fold>
      )}
    </div>
  )
}

/** Notes grouped by level, lowest first (your L1 notes next to your L2 ones). */
export function NotesByLevel({ notes, topic, editable = true }: { notes: LearnerNote[]; topic?: { id: string; track_id: string }; editable?: boolean }) {
  const levels = [...new Set(notes.map((n) => n.level))].sort()
  return (
    <div className="space-y-4">
      {levels.map((lvl) => (
        <section key={lvl}>
          <h4 className="mb-2 text-xs font-medium tracking-wide text-muted uppercase">L{lvl} {LEVEL_NAMES[lvl]}</h4>
          <div className="space-y-2">
            {notes.filter((n) => n.level === lvl).map((n) => <NoteCard key={n.id} note={n} topic={topic} editable={editable} />)}
          </div>
        </section>
      ))}
    </div>
  )
}

/** Write a note: prompted by what you missed, a few bullets in your own words. */
export function NoteComposer({
  topic,
  level,
  attemptId,
  part = '',
  prompts = [],
  title = 'Note it in your own words',
  tip = 'Write what you missed in your own words, to look back on',
  showSaved = true,
  onSaved,
}: {
  topic: { id: string; track_id: string }
  level: number
  attemptId?: number
  part?: string
  prompts?: string[]
  title?: string
  tip?: string
  /** Show the saved note here (false where a list of notes shows it already). */
  showSaved?: boolean
  onSaved?: (note: LearnerNote) => void
}) {
  const qc = useQueryClient()
  const draft = `new-note:${topic.id}:${level}:${attemptId ?? part}`
  const [open, setOpen] = useState(() => (readDraft(draft) === undefined ? false : 'left')) // one you began is as you left it
  const [text, setText, forget] = useDraft(draft, () => '')
  const [saved, setSaved] = useState<LearnerNote | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const n = words(text)

  if (saved)
    return (
      <div className="space-y-1">
        <p className="inline-flex items-center gap-1.5 text-sm font-medium">
          <NotebookPen className="h-4 w-4 text-accent" /> Saved to your notes for this topic
        </p>
        <NoteCard note={saved} topic={topic} />
      </div>
    )
  if (!open)
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen('now')} tip={tip}>
        <NotebookPen className="h-4 w-4" /> {title}
      </Button>
    )
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const note = await api.post<LearnerNote>('/notes', { topic_id: topic.id, level, text, attempt_id: attemptId, part })
      forget()
      if (showSaved) setSaved(note)
      else {
        setText('')
        setOpen(false)
      }
      qc.invalidateQueries({ queryKey: ['notes', topic.id] })
      island('Note saved: it goes into Obsidian too', 'saved')
      onSaved?.(note)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 rounded-lg border border-accent/30 bg-accent-soft/40 p-3">
      <p className="text-sm font-medium">{title}</p>
      {prompts.length > 0 && (
        <div className="text-sm text-muted">
          <p className="mb-1">In your words, what you missed:</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {prompts.map((p) => <li key={p}><Markdown className={INLINE}>{p}</Markdown></li>)}
          </ul>
        </div>
      )}
      <MathTextarea value={text} onChange={setText} topic={topic} compact rows={3} autoFocus={open === 'now'}
        placeholder="- One point per line, the way you'd explain it to yourself"
        className="w-full rounded-md border border-border bg-surface p-2 pr-9 text-sm outline-none focus:border-accent" />
      <div className="flex items-center gap-3">
        <Button size="sm" variant="primary" onClick={save} loading={busy} disabled={!text.trim()}>Save note</Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Not now</Button>
        <span className={clsx('ml-auto text-xs', n > SOFT_LIMIT ? 'text-warn' : 'text-muted')}>
          {n} words{n > SOFT_LIMIT && ': shorter is easier to remember'}
        </span>
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
    </div>
  )
}
