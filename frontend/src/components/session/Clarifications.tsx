// Tutor answers kept in a lesson ("Add to the lesson"): something in a lesson part wasn't obvious,
// you asked the tutor, and kept a tidied question and answer. It shows folded under that part
// from then on (matched by the part's skill, so a rewritten lesson keeps it).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, MessageCircleQuestion, Pencil, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api, errorText, type Clarification } from '../../api'
import { timed } from '../../waits'
import { Markdown } from '../Markdown'
import { ARMED, ArmedNote, Button, useTwoStep } from '../ui'
import { Waiting } from '../Waiting'

/** Where a reply can be kept: the lesson on screen. `partIndex` is the part being read; null
 * means choose (a lesson reopened above a question shows every part), or, with no `parts`, a
 * lesson written before lessons came in parts. */
export type KeepTarget = { topicId: string; level: number; lessonId: number; partIndex: number | null; parts: string[] }

const keyOf = (topicId: string, level: number) => ['clarifications', topicId, level]

export function useClarifications(topicId: string, level: number) {
  return useQuery({
    queryKey: keyOf(topicId, level),
    queryFn: () => api.get<Clarification[]>(`/topics/${encodeURIComponent(topicId)}/clarifications?level=${level}`),
    staleTime: Infinity,
  })
}

/** Which kept answers go under which part: by skill; ones whose part isn't in this version of
 * the lesson are `leftover` (shown at its end). */
export function byPart(items: Clarification[], skills: string[]) {
  const known = new Set(skills)
  return {
    of: (skill: string) => items.filter((c) => c.part === skill),
    leftover: items.filter((c) => !known.has(c.part) && (skills.length > 0 || c.part !== '')),
    whole: skills.length ? [] : items.filter((c) => c.part === ''),
  }
}

/** The kept answers under a part, each a dropdown you can edit or delete. */
export function PartClarifications({ items, heading }: { items: Clarification[]; heading?: string }) {
  if (!items.length) return null
  return (
    <div className="space-y-2">
      {heading && <p className="text-label text-muted">{heading}</p>}
      {items.map((c) => (
        <ClarificationItem key={c.id} c={c} />
      ))}
    </div>
  )
}

function ClarificationItem({ c }: { c: Clarification }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [question, setQuestion] = useState(c.question)
  const [answer, setAnswer] = useState(c.answer)
  const removal = useTwoStep() // nothing brings a deleted one back
  const edit = () => {
    setQuestion(c.question) // as it's kept now, not what you last typed and cancelled
    setAnswer(c.answer)
    setEditing(true)
  }
  const save = useMutation({
    meta: { inline: true },
    mutationFn: (body: { question?: string; answer?: string; archived?: boolean }) =>
      api.patch<Clarification>(`/clarifications/${c.id}`, body),
    onSuccess: () => {
      setEditing(false)
      qc.invalidateQueries({ queryKey: keyOf(c.topic_id, c.level) })
    },
  })
  return (
    <details className="rounded-lg border border-accent/30 bg-accent-soft/30 px-3 py-2 text-sm" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">
        <MessageCircleQuestion className="mr-1.5 inline h-4 w-4 text-accent" />
        {c.question}
        <span className="ml-2 text-xs font-normal text-muted">Kept from the tutor</span>
      </summary>
      <div className="mt-2 space-y-2">
        {editing ? (
          <>
            <input
              aria-label="Question"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              className="w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm outline-none focus:border-accent"
            />
            <textarea
              aria-label="Answer"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              rows={5}
              className="w-full rounded-md border border-border bg-surface p-2 text-sm outline-none focus:border-accent"
            />
            <div className="flex gap-2">
              <Button size="sm" variant="primary" loading={save.isPending} disabled={!question.trim() || !answer.trim()}
                onClick={() => save.mutate({ question, answer })}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <Markdown className="prose-sm!">{c.answer}</Markdown>
        )}
        {!editing && (
          <div className="flex gap-3 text-xs text-muted">
            <button type="button" className="inline-flex items-center gap-1 hover:text-accent" onClick={edit}>
              <Pencil className="h-3 w-3" /> Edit
            </button>
            <button type="button" className={clsx('inline-flex items-center gap-1 rounded-sm hover:text-accent', removal.armed && ARMED)}
              onClick={() => removal.press('delete', () => save.mutate({ archived: true }))}>
              <Trash2 className="h-3 w-3" /> {removal.armed ? 'Press again to delete it' : 'Delete'}
            </button>
            <ArmedNote armed={removal.armed} />
          </div>
        )}
        {save.error != null && <p className="text-xs text-bad">{errorText(save.error)}</p>}
      </div>
    </details>
  )
}

/** Under a tutor reply: the reply tidied into a question and answer, to edit, then keep. */
export function KeepCard({ target, messageId, onDone }: { target: KeepTarget; messageId: number; onDone: () => void }) {
  const qc = useQueryClient()
  const draft = useQuery({
    queryKey: ['clarify-draft', messageId],
    queryFn: () =>
      timed('clarify', () => api.post<{ question: string; answer: string }>('/clarifications/draft', {
        message_id: messageId,
        lesson_id: target.lessonId,
        part: target.partIndex,
      })),
    staleTime: Infinity,
    retry: false,
  })
  const [question, setQuestion] = useState<string | null>(null)
  const [answer, setAnswer] = useState<string | null>(null)
  const [pick, setPick] = useState(target.partIndex ?? 0)
  const part = target.parts.length ? target.parts[target.partIndex ?? pick] ?? '' : ''
  const q = question ?? draft.data?.question ?? ''
  const a = answer ?? draft.data?.answer ?? ''
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.post<Clarification>('/clarifications', { topic_id: target.topicId, level: target.level, part, question: q, answer: a }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keyOf(target.topicId, target.level) }),
  })

  if (save.isSuccess)
    return (
      <p className="mt-2 inline-flex items-center gap-1 text-xs text-good">
        <Check className="h-3.5 w-3.5" /> Added under ‘{part || 'this lesson'}’
      </p>
    )
  return (
    <div className="mt-2 space-y-2 rounded-lg border border-accent/30 bg-surface p-3" aria-label="Keep this in the lesson">
      <p className="text-label text-muted">Keep in the lesson{part && target.partIndex !== null ? `, under ‘${part}’` : ''}</p>
      {draft.isLoading && <div className="shimmer h-20" aria-hidden />}
      {draft.isLoading && <Waiting kind="clarify" say={{ now: 'Tidying the answer' }} className="text-xs text-muted" />}
      {draft.error != null && <p className="text-xs text-bad">{errorText(draft.error)}</p>}
      {draft.data && (
        <>
          {target.partIndex === null && target.parts.length > 0 && (
            <select
              aria-label="Which part"
              value={pick}
              onChange={(e) => setPick(Number(e.target.value))}
              className="w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm"
            >
              {target.parts.map((s, i) => (
                <option key={i} value={i}>
                  Part {i + 1}: {s}
                </option>
              ))}
            </select>
          )}
          <input
            aria-label="Question"
            value={q}
            onChange={(e) => setQuestion(e.target.value)}
            className="w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm outline-none focus:border-accent"
          />
          <textarea
            aria-label="Answer"
            value={a}
            onChange={(e) => setAnswer(e.target.value)}
            rows={6}
            onKeyDown={(e) => e.stopPropagation()}
            className="w-full rounded-md border border-border bg-surface p-2 text-sm outline-none focus:border-accent"
          />
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="primary" loading={save.isPending} disabled={!draft.data || !q.trim() || !a.trim()}
          onClick={() => save.mutate()}>
          Save to the lesson
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {save.error != null && <span className="text-xs text-bad">{errorText(save.error)}</span>}
      </div>
    </div>
  )
}
