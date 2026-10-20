import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookMarked, Bot, ExternalLink, FastForward, Play, Search } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { api, CORRECT_SCORE, type LearnerNote, type TopicDetail } from '../api'
import { Markdown } from '../components/Markdown'
import { NoteComposer, NotesByLevel } from '../components/notes/Notes'
import { ResourceRow } from '../components/ResourceRow'
import { TutorPanel, useTutor } from '../components/Tutor'
import { Badge, Button, Card, ErrorBox, LEVEL_NAMES, Loading, ProgressBar } from '../components/ui'

function when(iso: string) {
  const d = new Date(iso)
  const days = Math.round((d.getTime() - Date.now()) / 86_400_000)
  if (days <= 0) return 'due now'
  if (days === 1) return 'tomorrow'
  return `in ${days} days`
}

export function TopicPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const topic = useQuery({ queryKey: ['topic', id], queryFn: () => api.get<TopicDetail>(`/topics/${id}`) })
  const [askOpen, setAskOpen] = useState(false)
  const tutor = useTutor(id ? `topic:${id}` : null)
  const study = useMutation({
    mutationFn: () => api.post<{ session_id: number }>('/sessions/focus', { topic_id: id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const testOut = useMutation({
    mutationFn: () => api.post<{ session_id: number }>('/sessions/testout', { topic_id: id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const find = useMutation({
    mutationFn: () => api.post(`/topics/${id}/resources/find`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['topic', id] }),
  })

  if (topic.isLoading) return <Loading />
  if (topic.error) return <div className="p-8"><ErrorBox error={topic.error} /></div>
  const t = topic.data!
  const blocked = t.prereqs.filter((p) => p.edge < p.required)
  const complete = t.edge >= t.target

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-6 py-8">
          <Link to="/map" className="text-sm text-muted hover:text-text">
            ← Map
          </Link>
          <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{t.track}</p>
              <h1 className="text-2xl font-semibold tracking-tight">{t.name}</h1>
              <p className="mt-1 max-w-2xl text-muted">{t.summary}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => study.mutate()} loading={study.isPending} disabled={blocked.length > 0 || complete}>
                <Play className="h-4 w-4" /> {complete ? 'At target depth' : t.edge ? `Study L${t.edge + 1}` : 'Start learning'}
              </Button>
              {!complete && blocked.length === 0 && (
                <Button
                  onClick={() => testOut.mutate()}
                  loading={testOut.isPending}
                  title="Already know it? Two harder questions at its target depth: get both right to skip its lessons"
                >
                  <FastForward className="h-4 w-4" /> Test out
                </Button>
              )}
              <Button onClick={() => setAskOpen(!askOpen)}>
                <Bot className="h-4 w-4" /> Ask
              </Button>
              <a href={t.obsidian_uri}>
                <Button>
                  <BookMarked className="h-4 w-4" /> Obsidian
                </Button>
              </a>
            </div>
          </div>
          {blocked.length > 0 && (
            <p className="mt-4 rounded-lg bg-surface-2 p-3 text-sm">
              Unlocks after:{' '}
              {blocked.map((p, i) => (
                <span key={p.id}>
                  {i > 0 && ', '}
                  <Link to={`/topic/${p.id}`} className="text-accent">
                    {p.name}
                  </Link>{' '}
                  (L{p.required})
                </span>
              ))}
            </p>
          )}
          {study.error && <div className="mt-3"><ErrorBox error={study.error} /></div>}

          <Card className="mt-6">
            <h2 className="font-semibold">Depth ladder</h2>
            <div className="mt-4 space-y-3">
              {t.levels.map((l) => (
                <div key={l.level} className="grid grid-cols-[88px_1fr_120px] items-center gap-4">
                  <div>
                    <p className={clsx('text-sm font-medium', l.level === t.target && 'text-accent')}>
                      L{l.level} {LEVEL_NAMES[l.level]}
                    </p>
                    {l.level === t.target && <p className="text-xs text-accent">target</p>}
                  </div>
                  <p className="text-sm text-muted">{l.description}</p>
                  <div className="text-right">
                    {l.p !== null ? (
                      <>
                        <ProgressBar value={l.p} tone={l.status === 'mastered' ? 'good' : 'accent'} />
                        <p className="mt-1 text-xs text-muted">
                          {l.status !== 'mastered'
                            ? l.status
                            : l.confirmed
                              ? 'mastered ✓'
                              : l.inferred
                                ? 'inferred: first review confirms it'
                                : 'learned: first review confirms it'}
                          {l.next_review && ` · review ${when(l.next_review)}`}
                        </p>
                      </>
                    ) : (
                      <span className="text-xs text-muted">not started</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {t.key_concepts.length > 0 && (
              <div className="mt-5 flex flex-wrap gap-1.5">
                {t.key_concepts.map((c) => (
                  <Badge key={c}>{c}</Badge>
                ))}
              </div>
            )}
          </Card>

          <div className="mt-6 grid gap-6 md:grid-cols-2">
            <Card>
              <h3 className="font-semibold">Prerequisites</h3>
              <ul className="mt-2 space-y-1 text-sm">
                {t.prereqs.map((p) => (
                  <li key={p.id} className="flex justify-between">
                    <Link to={`/topic/${p.id}`} className="hover:text-accent">
                      {p.name}
                    </Link>
                    <span className={p.edge >= p.required ? 'text-good' : 'text-muted'}>
                      L{p.edge}/{p.required}
                    </span>
                  </li>
                ))}
                {t.prereqs.length === 0 && <li className="text-muted">None: a starting point.</li>}
              </ul>
            </Card>
            <Card>
              <h3 className="font-semibold">Unlocks</h3>
              <ul className="mt-2 space-y-1 text-sm">
                {t.unlocks.map((u) => (
                  <li key={u.id}>
                    <Link to={`/topic/${u.id}`} className="hover:text-accent">
                      {u.name}
                    </Link>
                  </li>
                ))}
                {t.unlocks.length === 0 && <li className="text-muted">Nothing depends on this directly.</li>}
              </ul>
            </Card>
          </div>

          <MyNotesCard topic={{ id: t.id, track_id: t.track_id }} level={Math.min(t.target, t.edge + 1)} />

          {t.explanation && (
            <Card className="mt-6">
              <h3 className="font-semibold">Your explanation</h3>
              <div className="mt-2">
                <Markdown>{t.explanation.text}</Markdown>
              </div>
              {t.explanation.feedback && <p className="mt-3 text-sm text-muted">Tutor: {t.explanation.feedback}</p>}
            </Card>
          )}

          <Card className="mt-6">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">Resources</h3>
              <Button size="sm" onClick={() => find.mutate()} loading={find.isPending}>
                <Search className="h-4 w-4" /> {t.resources.length ? 'Find more' : 'Find resources'}
              </Button>
            </div>
            {find.isPending && <p className="mt-2 text-sm text-muted">Searching the web and checking links (about 30 seconds)…</p>}
            {find.error && <div className="mt-2"><ErrorBox error={find.error} /></div>}
            <div className="mt-3 space-y-2">
              {t.resources.map((r) => (
                <ResourceRow key={r.id} r={r} onChange={() => qc.invalidateQueries({ queryKey: ['topic', id] })} />
              ))}
              {t.resources.length === 0 && !find.isPending && (
                <p className="text-sm text-muted">No resources yet. Videos, articles and docs picked for your level.</p>
              )}
            </div>
          </Card>

          {t.leetcode.length > 0 && (
            <Card className="mt-6">
              <h3 className="font-semibold">LeetCode practice</h3>
              <ul className="mt-2 space-y-1 text-sm">
                {t.leetcode.map((p) => (
                  <li key={p.slug} className="flex items-center justify-between">
                    <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-accent">
                      {p.title} <ExternalLink className="h-3 w-3" />
                    </a>
                    <span className="text-xs text-muted">
                      {p.difficulty}
                      {p.premium && ' · premium'}
                      {p.status === 'solved' && ' · ✓'}
                    </span>
                  </li>
                ))}
              </ul>
              <Link to="/library?tab=leetcode" className="mt-3 inline-block text-sm text-accent">
                Submit solutions in the Library →
              </Link>
            </Card>
          )}

          {t.attempts.length > 0 && (
            <Card className="mt-6">
              <h3 className="font-semibold">History</h3>
              <ul className="mt-2 divide-y divide-border text-sm">
                {t.attempts.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-4 py-2">
                    <span className="truncate text-muted">{a.prompt.replace(/[`#*]/g, '')}</span>
                    <span className="shrink-0 text-xs">
                      L{a.level} {a.kind} ·{' '}
                      <span className={a.score >= CORRECT_SCORE ? 'text-good' : a.score >= 0.4 ? 'text-warn' : 'text-bad'}>
                        {Math.round(a.score * 100)}%
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      {askOpen && (
        <aside className="w-96 shrink-0 border-l border-border bg-surface">
          <TutorPanel tutor={tutor} placeholder={`Ask about ${t.name}…`} onClose={() => setAskOpen(false)} />
        </aside>
      )}
    </div>
  )
}

/** Your notes on this topic, lower levels first, with a way to add one. */
function MyNotesCard({ topic, level }: { topic: { id: string; track_id: string }; level: number }) {
  const notes = useQuery({ queryKey: ['notes', topic.id], queryFn: () => api.get<LearnerNote[]>(`/topics/${topic.id}/notes`) })
  const [noteLevel, setNoteLevel] = useState(level)
  const list = notes.data ?? []
  return (
    <Card className="mt-6">
      <div className="flex items-center gap-2">
        <h3 className="font-semibold">My notes</h3>
        <span className="text-xs text-muted">In your own words, checked for accuracy. Lower levels first.</span>
      </div>
      <div className="mt-3 space-y-4">
        {list.length > 0 ? (
          <NotesByLevel notes={list} topic={topic} />
        ) : (
          <p className="text-sm text-muted">
            None yet. After you miss a question, the tutor offers to note what you missed in your own words; they show
            up here and in this topic's lessons.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={noteLevel}
            onChange={(e) => setNoteLevel(Number(e.target.value))}
            className="rounded-md border border-border bg-surface px-2 py-1 text-xs"
            aria-label="Level for a new note"
          >
            {[1, 2, 3, 4, 5].map((l) => (
              <option key={l} value={l}>L{l} {LEVEL_NAMES[l]}</option>
            ))}
          </select>
          <NoteComposer key={noteLevel} topic={topic} level={noteLevel} title="Add a note" showSaved={false} />
        </div>
      </div>
    </Card>
  )
}

