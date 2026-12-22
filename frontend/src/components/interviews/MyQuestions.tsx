// "My questions" (engine/own_questions.py): interview questions you've collected yourself, pasted
// in, checked in a review list, then prepared now (API) or saved for Claude Code (free). They're
// drilled on the same ladder as everything else, and any one can be done in full on its own.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowUpRight, ListPlus, Merge, Play, Plus, RotateCcw, Timer, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { api, ROUND_NAMES, type InterviewRound, type OwnDraft, type OwnList, type OwnPending, type OwnQuestion } from '../../api'
import { useDraft } from '../../drafts'
import { plural } from '../../text'
import { useStartDrill } from '../today/DrillCard'
import { ARMED, AS_TYPED, Badge, Button, Card, Dialog, ErrorBox, SectionHeader, Spinner, Tip, useTwoStep } from '../ui'

const KEY = ['interviews', 'own']
const PASTE_DRAFT = 'own-questions:paste'
const ROWS_DRAFT = 'own-questions:rows'
const SPLIT_DRAFT = 'own-questions:split'

const STATUS: Record<OwnPending['status'], { label: string; tone: 'muted' | 'warn' }> = {
  writing: { label: 'Preparing', tone: 'muted' },
  saved: { label: 'Waiting for Claude Code', tone: 'muted' },
  failed: { label: 'Needs attention', tone: 'warn' },
}

export function MyQuestions() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const own = useQuery({
    queryKey: KEY,
    queryFn: () => api.get<OwnList>('/interviews/own'),
    // While questions are being prepared, look again now and then (they're written in the background).
    refetchInterval: (q) => (q.state.data?.pending.some((p) => p.status === 'writing') ? 4000 : false),
  })
  const [adding, setAdding] = useState(false)
  const drill = useStartDrill()
  const confirm = useTwoStep()
  const update = (r: OwnList) => qc.setQueryData(KEY, r)
  const full = useMutation({
    meta: { inline: true },
    mutationFn: (id: number) => api.post<{ session_id: number }>(`/interviews/own/${id}/full`),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const remove = useMutation({ meta: { inline: true }, mutationFn: (id: number) => api.delete<OwnList>(`/interviews/own/${id}`), onSuccess: update })
  const retry = useMutation({ meta: { inline: true }, mutationFn: (id: string) => api.post<OwnList>(`/interviews/own/pending/${id}/retry`), onSuccess: update })
  const dismiss = useMutation({ meta: { inline: true }, mutationFn: (id: string) => api.delete<OwnList>(`/interviews/own/pending/${id}`), onSuccess: update })
  if (own.isLoading) return null
  if (!own.data)
    return (
      <section id="my-questions" aria-label="My questions" className="scroll-mt-6 space-y-3">
        <SectionHeader icon={ListPlus} title="My questions" />
        <ErrorBox error={own.error} onRetry={() => own.refetch()} />
      </section>
    )
  const { questions, pending, application_id, open_session_id, due } = own.data
  const error = full.error ?? remove.error ?? retry.error ?? dismiss.error ?? drill.error
  return (
    <section id="my-questions" aria-label="My questions" className="scroll-mt-6 space-y-3">
      <SectionHeader
        icon={ListPlus}
        title="My questions"
        subtitle="Questions you've been asked or want to practise. They climb the same ladder: a design question a section at a time until you're answering whole ones."
        action={
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add questions
          </Button>
        }
      />
      {questions.length === 0 && pending.length === 0 ? (
        <p className="text-sm text-muted">Paste one question, one with a note about where it's from, or a whole list.</p>
      ) : (
        <Card className="divide-y divide-border p-0!">
          {questions.length > 0 && application_id !== null && (
            <div className="flex flex-wrap items-center justify-between gap-3 p-4">
              <p className="text-sm text-muted">
                {plural(questions.length, 'question')} ready{due > 0 && ` · ${plural(due, 're-solve')} due`}
              </p>
              {open_session_id ? (
                <Button size="sm" variant="primary" onClick={() => navigate(`/session/${open_session_id}`)}>
                  Resume drill <ArrowUpRight className="h-3.5 w-3.5" />
                </Button>
              ) : (
                <Button size="sm" variant="primary" onClick={() => drill.mutate(application_id)} loading={drill.isPending}>
                  <Play className="h-4 w-4" /> Start drill
                </Button>
              )}
            </div>
          )}
          {pending.some((p) => p.status === 'saved') && (
            <p className="p-4 text-sm text-muted">
              Saved for Claude Code: run the my-questions skill there, then press Import profiles above.
            </p>
          )}
          {pending.map((p) => (
            <PendingRow
              key={p.id}
              p={p}
              onRetry={() => retry.mutate(p.id)}
              retrying={retry.isPending && retry.variables === p.id}
              armed={confirm.armed === p.id}
              onRemove={() => confirm.press(p.id, () => dismiss.mutate(p.id))}
            />
          ))}
          {questions.map((q) => (
            <QuestionRow
              key={q.item_id}
              q={q}
              onFull={() => full.mutate(q.item_id)}
              starting={full.isPending && full.variables === q.item_id}
              armed={confirm.armed === `q${q.item_id}`}
              onRemove={() => confirm.press(`q${q.item_id}`, () => remove.mutate(q.item_id))}
            />
          ))}
        </Card>
      )}
      {error && <ErrorBox error={error} />}
      {adding && (
        <AddQuestions
          onClose={() => setAdding(false)}
          onAdded={(r) => {
            update(r)
            setAdding(false)
          }}
        />
      )}
    </section>
  )
}

function RemoveButton({ armed, onRemove, what }: { armed: boolean; onRemove: () => void; what: string }) {
  return (
    <Tip text={armed ? 'Click again to remove' : 'Remove (two clicks)'} focusable={false}>
      <button
        type="button"
        aria-label={armed ? `Click again to remove ${what}` : `Remove ${what}`}
        aria-pressed={armed}
        className={clsx('p-1', armed ? clsx('text-bad', ARMED) : 'text-faint hover:text-text')}
        onClick={onRemove}
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </Tip>
  )
}

function QuestionRow({ q, onFull, starting, armed, onRemove }: { q: OwnQuestion; onFull: () => void; starting: boolean; armed: boolean; onRemove: () => void }) {
  const tried = q.answered ? `Answered ${plural(q.answered, 'time')}${q.last_score !== null ? ` · last ${Math.round(q.last_score * 100)}%` : ''}` : 'Not tried yet'
  return (
    <div className="flex flex-wrap items-start gap-3 p-4">
      <div className="min-w-56 flex-1 space-y-1">
        <p className="line-clamp-3 text-sm whitespace-pre-wrap">{q.original}</p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Badge>{ROUND_NAMES[q.round]}</Badge>
          {q.sections && <Badge>In {q.sections} sections</Badge>}
          <span className="text-faint">
            {tried}
            {q.context && ` · ${q.context}`}
          </span>
        </div>
      </div>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" onClick={onFull} loading={starting} tip="The whole question, timed and with no help. It doesn't move your ladder.">
          <Timer className="h-4 w-4" /> Do it in full now
        </Button>
        <RemoveButton armed={armed} onRemove={onRemove} what="this question" />
      </div>
    </div>
  )
}

function PendingRow({ p, onRetry, retrying, armed, onRemove }: { p: OwnPending; onRetry: () => void; retrying: boolean; armed: boolean; onRemove: () => void }) {
  const status = STATUS[p.status]
  return (
    <div className="flex flex-wrap items-start gap-3 p-4">
      <div className="min-w-56 flex-1 space-y-1">
        <p className="line-clamp-3 text-sm whitespace-pre-wrap text-muted">{p.original}</p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Badge>{ROUND_NAMES[p.round]}</Badge>
          <Badge tone={status.tone}>
            {p.status === 'writing' && <Spinner />}
            {status.label}
          </Badge>
          {p.context && <span className="text-faint">{p.context}</span>}
        </div>
        {p.error && <p className="text-xs text-warn">{p.error}</p>}
      </div>
      <div className="flex items-center gap-1">
        {p.status === 'failed' && (
          <Button size="sm" variant="ghost" onClick={onRetry} loading={retrying} tip="Prepare it again (uses credits)">
            <RotateCcw className="h-4 w-4" /> Retry
          </Button>
        )}
        <RemoveButton armed={armed} onRemove={onRemove} what="this waiting question" />
      </div>
    </div>
  )
}

const ROUNDS: InterviewRound[] = ['coding', 'design', 'knowledge']

/** Paste, check the split, then prepare now or save for Claude Code. What you've typed is kept if
 * the dialog closes, until it's added. */
function AddQuestions({ onClose, onAdded }: { onClose: () => void; onAdded: (r: OwnList) => void }) {
  const [text, setText, forgetText] = useDraft<string>(PASTE_DRAFT, () => '')
  const [rows, setRows, forgetRows] = useDraft<OwnDraft[] | null>(ROWS_DRAFT, () => null)
  const [splitFrom, setSplitFrom, forgetSplit] = useDraft<string>(SPLIT_DRAFT, () => '') // the paste the rows came from
  const [looking, setLooking] = useState(false) // back at the paste, with the rows kept
  const split = useMutation({
    meta: { inline: true },
    mutationFn: (from: string) => api.post<{ questions: OwnDraft[] }>('/interviews/own/split', { text: from }),
    onSuccess: (r, from) => {
      setRows(r.questions)
      setSplitFrom(from)
      setLooking(false)
    },
  })
  const add = useMutation({
    meta: { inline: true },
    mutationFn: (mode: 'now' | 'file') => api.post<OwnList>('/interviews/own', { questions: rows, mode }),
    onSuccess: (r) => {
      forgetRows()
      forgetText()
      forgetSplit()
      onAdded(r)
    },
  })
  const edit = (i: number, patch: Partial<OwnDraft>) => rows && setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const join = (i: number) =>
    rows &&
    setRows([
      ...rows.slice(0, i - 1),
      { ...rows[i - 1], original: `${rows[i - 1].original}\n${rows[i].original}`, context: [rows[i - 1].context, rows[i].context].filter(Boolean).join(' ') },
      ...rows.slice(i + 1),
    ])
  const ready = (rows ?? []).filter((r) => r.original.trim())
  const pasting = rows === null || looking
  return (
    <Dialog label="Add your questions" onClose={onClose} className="max-w-3xl p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Add your questions</h2>
          <p className="text-sm text-muted">
            {pasting ? 'One question, one with a note about it, or a list. Nothing is sent anywhere until you choose below.' : 'Check how it was split. Your wording is kept as you wrote it.'}
          </p>
        </div>
        <button type="button" aria-label="Close" className="p-1 text-faint hover:text-text" onClick={onClose}>
          <X className="h-4 w-4" />
        </button>
      </div>
      {pasting ? (
        <div className="mt-4 space-y-3">
          <textarea
            aria-label="Your questions"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={10}
            autoFocus
            placeholder={'1. Design a URL shortener for 100M links a day.\n2. Given an array, return the indices of two numbers that add up to a target.\n3. Why would you pick Postgres over DynamoDB for orders?\n   Asked at a fintech onsite.'}
            className="field w-full px-3 py-2 text-sm"
            {...AS_TYPED}
          />
          {split.error && <ErrorBox error={split.error} />}
          <Button variant="primary" onClick={() => (rows && text === splitFrom ? setLooking(false) : split.mutate(text))} loading={split.isPending} disabled={!text.trim()}>
            Next: check the list
          </Button>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <ol className="space-y-3" aria-label="Review list">
            {rows.map((r, i) => (
              <li key={i} className="space-y-2 border border-border p-3">
                <textarea
                  aria-label={`Question ${i + 1}`}
                  value={r.original}
                  onChange={(e) => edit(i, { original: e.target.value })}
                  rows={Math.min(6, Math.max(2, r.original.split('\n').length))}
                  className="field w-full px-3 py-2 text-sm"
                  {...AS_TYPED}
                />
                {r.behavioural && (
                  <p className="text-xs text-warn">Reads as a behavioural question: interview prep covers technical rounds only, so it won't be prepared.</p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={`Round for question ${i + 1}`}
                    value={r.round}
                    onChange={(e) => edit(i, { round: e.target.value as InterviewRound })}
                    className="field px-2 py-1 text-sm"
                  >
                    {ROUNDS.map((rnd) => (
                      <option key={rnd} value={rnd}>
                        {ROUND_NAMES[rnd]}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={`Note for question ${i + 1}`}
                    value={r.context}
                    onChange={(e) => edit(i, { context: e.target.value })}
                    placeholder="Note (optional): where it's from, what they wanted"
                    className="field min-w-0 flex-1 px-2 py-1 text-sm"
                  />
                  {i > 0 && (
                    <Button size="sm" variant="ghost" onClick={() => join(i)} tip="It's part of the question above">
                      <Merge className="h-4 w-4" /> Join with above
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Remove question ${i + 1}`}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setRows([...rows, { original: '', round: 'knowledge', context: '' }])}>
              <Plus className="h-4 w-4" /> Another question
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setLooking(true)}>
              Back to the paste
            </Button>
          </div>
          <p className="text-xs text-muted">
            <strong className="font-medium text-text">Prepare now</strong> writes each one with the API in the background, about 1-3 cents a question.{' '}
            <strong className="font-medium text-text">Save for Claude Code</strong> puts them in the app's interviews folder for the my-questions skill to write, free.
          </p>
          {add.error && <ErrorBox error={add.error} />}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" onClick={() => add.mutate('now')} loading={add.isPending && add.variables === 'now'} disabled={!ready.length || add.isPending}>
              Prepare now (uses credits)
            </Button>
            <Button onClick={() => add.mutate('file')} loading={add.isPending && add.variables === 'file'} disabled={!ready.length || add.isPending}>
              Save for Claude Code
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
