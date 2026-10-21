import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookMarked, CheckCircle2, Circle, Lock, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { api, type Milestone, type PathProject, type Project } from '../api'
import { Markdown } from '../components/Markdown'
import { ARMED, Badge, Button, Card, ErrorBox, Loading, PageHeader, useTwoStep } from '../components/ui'

export function ProjectsPage() {
  const qc = useQueryClient()
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<Project[]>('/projects') })
  const propose = useMutation({
    mutationFn: () => api.post<Project[]>('/projects/propose'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects'] }),
  })
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: number; status: string }) => api.post(`/projects/${id}/status`, { status }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] })
      qc.invalidateQueries({ queryKey: ['today'] })
    },
  })
  if (projects.isLoading) return <Loading />
  if (projects.error) return <div className="p-8"><ErrorBox error={projects.error} /></div>
  const all = projects.data!
  const active = all.filter((p) => p.status === 'active')
  const proposed = all.filter((p) => p.status === 'proposed')
  const past = all.filter((p) => p.status === 'done' || p.status === 'dropped')

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <PageHeader
        title="Projects"
        subtitle="Build real things with what you're learning. Proposals are matched to your frontier and grow with you."
        actions={
          <Button variant="primary" onClick={() => propose.mutate()} loading={propose.isPending}>
            <Sparkles className="h-4 w-4" /> {proposed.length ? 'New proposals' : 'Propose projects'}
          </Button>
        }
      />
      {propose.isPending && <p className="mb-4 text-sm text-muted">Designing projects around your frontier (about a minute)…</p>}
      {propose.error && <div className="mb-4"><ErrorBox error={propose.error} /></div>}

      {active.map((p) => (
        <ActiveProject key={p.id} p={p} onStatus={(status) => setStatus.mutate({ id: p.id, status })} />
      ))}

      <PathSection hasActive={active.length > 0} />

      {proposed.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 font-semibold">Proposals</h2>
          <div className="grid gap-4 lg:grid-cols-3">
            {proposed.map((p) => (
              <Card key={p.id} className="flex flex-col">
                <h3 className="font-semibold">{p.title}</h3>
                <p className="mt-1 text-xs text-muted">
                  ~{p.est_hours}h · {p.stack.join(', ')}
                </p>
                <div className="mt-3 flex-1 text-sm">
                  <Markdown className="prose-sm!">{p.pitch}</Markdown>
                </div>
                <p className="mt-3 text-xs text-muted">{p.milestones.length} milestones · {p.scale_challenges.length} scale challenges</p>
                <Button
                  className="mt-4"
                  variant="primary"
                  size="sm"
                  onClick={() => setStatus.mutate({ id: p.id, status: 'active' })}
                  disabled={active.length > 0}
                  title={active.length ? 'Finish or drop your active project first' : undefined}
                >
                  Start this project
                </Button>
              </Card>
            ))}
          </div>
        </section>
      )}

      {proposed.length === 0 && (
        <p className="mt-8 text-sm text-muted">
          Want something different from the path? <strong>Propose projects</strong> designs three around your current
          frontier, each with milestones and "now make it 100x bigger" challenges.
        </p>
      )}

      {past.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-3 font-semibold">Past projects</h2>
          <ul className="space-y-2 text-sm">
            {past.map((p) => (
              <li key={p.id} className="flex items-center gap-2">
                <Badge tone={p.status === 'done' ? 'good' : 'neutral'}>{p.status}</Badge> {p.title}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

/** The fixed path (curriculum/projects.yaml): each project opens as its topics are learned. */
function PathSection({ hasActive }: { hasActive: boolean }) {
  const qc = useQueryClient()
  const path = useQuery({ queryKey: ['projects', 'path'], queryFn: () => api.get<PathProject[]>('/projects/path') })
  const start = useMutation({
    mutationFn: (key: string) => api.post(`/projects/path/${key}/start`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] })
      qc.invalidateQueries({ queryKey: ['today'] })
    },
  })
  if (!path.data?.length) return null
  return (
    <section className="mt-8">
      <h2 className="font-semibold">The project path</h2>
      <p className="mb-3 text-sm text-muted">Builds toward an AI product, plus a lab for your own AI-native workflow. Each opens when you've learned what it needs.</p>
      {start.error && <div className="mb-3"><ErrorBox error={start.error} /></div>}
      <ol className="grid gap-4 lg:grid-cols-2">
        {path.data.map((p, i) => (
          <li key={p.key}>
            <Card className={clsx('flex h-full flex-col', p.state === 'locked' && 'opacity-70')}>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted">{i + 1}.</span>
                <h3 className="font-semibold">{p.title}</h3>
                {p.state === 'done' && <Badge tone="good">Done</Badge>}
                {p.state === 'active' && <Badge tone="accent">Active</Badge>}
                {p.state === 'locked' && <Lock className="h-3.5 w-3.5 text-muted" aria-label="Locked" />}
              </div>
              <p className="mt-1 text-xs text-muted">
                ~{p.est_hours}h · {p.milestones} milestones · {p.stack.join(', ')}
              </p>
              <div className="mt-2 flex-1 text-sm">
                <Markdown className="prose-sm! [&_p]:my-0">{p.pitch}</Markdown>
              </div>
              {p.state === 'locked' && (
                <p className="mt-3 text-xs text-muted">
                  Opens after{' '}
                  {[
                    ...(p.after_previous ? [p.after || 'the project before it'] : []),
                    ...p.missing.map((m) => `${m.name} to L${m.level}`),
                  ].join(', ')}
                  .
                </p>
              )}
              {p.state === 'available' && (
                <Button
                  className="mt-3 self-start"
                  variant="primary"
                  size="sm"
                  onClick={() => start.mutate(p.key)}
                  loading={start.isPending && start.variables === p.key}
                  disabled={hasActive}
                  title={hasActive ? 'Finish or drop your active project first' : undefined}
                >
                  Start this project
                </Button>
              )}
            </Card>
          </li>
        ))}
      </ol>
    </section>
  )
}

function ActiveProject({ p, onStatus }: { p: Project; onStatus: (s: string) => void }) {
  const done = p.milestones.filter((m) => m.status === 'done').length
  const drop = useTwoStep()
  return (
    <Card className="mb-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Badge tone="accent">Active</Badge>
          <h2 className="mt-2 text-xl font-semibold">{p.title}</h2>
          <p className="text-sm text-muted">
            {done}/{p.milestones.length} milestones · ~{p.est_hours}h · {p.stack.join(', ')}
          </p>
        </div>
        <div className="flex gap-2">
          <a href={p.obsidian_uri}>
            <Button size="sm">
              <BookMarked className="h-4 w-4" /> Build log
            </Button>
          </a>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => drop.press('drop', () => onStatus('dropped'))}
            className={drop.armed ? ARMED : undefined}
            aria-pressed={drop.armed === 'drop'}
          >
            {drop.armed ? 'Click again to drop it' : 'Drop'}
          </Button>
        </div>
      </div>
      <div className="mt-3 text-sm">
        <Markdown className="prose-sm!">{p.pitch}</Markdown>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {p.topics.map((t) => (
          <Link key={t.id} to={`/topic/${t.id}`}>
            <Badge>{t.name}</Badge>
          </Link>
        ))}
      </div>
      <div className="mt-6 space-y-3">
        {p.milestones.map((m, i) => (
          <MilestoneCard key={m.id} m={m} index={i} defaultRepo={p.repo_path} />
        ))}
      </div>
      {p.scale_challenges.length > 0 && (
        <div className="mt-6">
          <h3 className="font-semibold">Scale challenges</h3>
          <p className="text-sm text-muted">Once it works: what breaks at 100x, and what would you change?</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            {p.scale_challenges.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  )
}

function MilestoneCard({ m, index, defaultRepo }: { m: Milestone; index: number; defaultRepo: string }) {
  const qc = useQueryClient()
  const [open, setOpen] = useState(m.status !== 'done' && !m.review.summary)
  const [repo, setRepo] = useState(defaultRepo || '~/code/')
  const [notes, setNotes] = useState('')
  const review = useMutation({
    mutationFn: () => api.post(`/milestones/${m.id}/review`, { repo_path: repo, notes }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects'] }),
  })
  const status = useMutation({
    mutationFn: (s: string) => api.post(`/milestones/${m.id}/status`, { status: s }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects'] }),
  })
  const r = m.review
  return (
    <div className={clsx('rounded-lg border p-4', m.status === 'done' ? 'border-good/40' : 'border-border')}>
      <button className="flex w-full items-start gap-3 text-left" onClick={() => setOpen(!open)}>
        {m.status === 'done' ? <CheckCircle2 className="mt-0.5 h-5 w-5 text-good" /> : <Circle className="mt-0.5 h-5 w-5 text-muted" />}
        <div className="flex-1">
          <p className="font-medium">
            {index + 1}. {m.title}
          </p>
          <p className="text-sm text-muted">{m.description}</p>
        </div>
      </button>
      {open && (
        <div className="mt-4 space-y-4 pl-8">
          <div>
            <p className="text-sm font-medium">Acceptance criteria</p>
            <ul className="mt-1 space-y-1 text-sm">
              {m.acceptance.map((a, i) => (
                <li key={a} className="flex gap-2">
                  <span className={r.acceptance_met?.[i] ? 'text-good' : 'text-muted'}>{r.acceptance_met?.[i] ? '✓' : '○'}</span> {a}
                </li>
              ))}
            </ul>
          </div>
          {r.summary && (
            <div className="rounded-lg bg-surface-2 p-3 text-sm">
              <p className="font-medium">Review {r.passed ? '(passed)' : '(not yet)'}</p>
              <p className="mt-1">{r.summary}</p>
              {!!r.issues?.length && (
                <ul className="mt-2 space-y-2">
                  {r.issues.map((iss, i) => (
                    <li key={i}>
                      <Badge tone={iss.severity === 'blocker' ? 'bad' : iss.severity === 'important' ? 'warn' : 'neutral'}>
                        {iss.severity}
                      </Badge>{' '}
                      <code className="text-xs">{iss.location}</code>: {iss.explanation}
                      <p className="text-muted">Hint: {iss.hint}</p>
                    </li>
                  ))}
                </ul>
              )}
              {!!r.design_questions?.length && (
                <>
                  <p className="mt-3 font-medium">Think about (and note your answers in the build log):</p>
                  <ul className="list-disc pl-5">
                    {r.design_questions.map((q) => (
                      <li key={q}>{q}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {m.status !== 'done' && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Submit for review</p>
              <input
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="Path to your project folder, e.g. ~/code/my-project"
                className="w-full rounded-lg border border-border bg-surface px-3 py-2 font-mono text-sm"
              />
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                placeholder="What did you build? Any decisions or problems worth mentioning?"
                className="w-full rounded-lg border border-border bg-surface p-3 text-sm"
              />
              {review.error && <ErrorBox error={review.error} />}
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={() => review.mutate()} loading={review.isPending}>
                  Review my code
                </Button>
                <Button size="sm" variant="ghost" onClick={() => status.mutate('done')}>
                  Mark done without review
                </Button>
              </div>
              {review.isPending && <p className="text-xs text-muted">Reading your code and reviewing it (a minute or two)…</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
