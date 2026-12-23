import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Archive, BookMarked, Check, ChevronRight, Circle, Code2, FolderKanban, Hammer, Lightbulb, Lock, Route, Sparkles, TrendingUp } from 'lucide-react'
import { Link } from 'react-router'
import { api, type Milestone, type PathProject, type Progression, type Project } from '../api'
import { useDraft } from '../drafts'
import { useKept } from '../kept'
import { Fold } from '../components/Fold'
import { Markdown } from '../components/Markdown'
import { ReviewLessons } from '../components/LessonSuggestions'
import { WriteItDown } from '../components/projects/WriteItDown'
import { ARMED, Badge, Button, Card, ErrorBox, LinkButton, Loading, PAGE, PageError, PageHeader, ProgressBar, Ring, SectionHeader, useTwoStep } from '../components/ui'

export function ProjectsPage() {
  const qc = useQueryClient()
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => api.get<Project[]>('/projects') })
  const propose = useMutation({
    meta: { inline: true },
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
  if (projects.error) return <PageError error={projects.error} onRetry={() => projects.refetch()} />
  const all = projects.data!
  const active = all.filter((p) => p.status === 'active')
  const proposed = all.filter((p) => p.status === 'proposed')
  const past = all.filter((p) => p.status === 'done' || p.status === 'dropped')

  return (
    <div className={PAGE}>
      <PageHeader
        icon={FolderKanban}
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
        <section className="mt-10">
          <SectionHeader className="mb-4" icon={Lightbulb} title="Proposals" subtitle="Designed around your current frontier." />
          <div className="stagger grid gap-4 lg:grid-cols-3">
            {proposed.map((p, i) => (
              <Card key={p.id} className="relative flex flex-col overflow-hidden" style={{ '--i': i } as React.CSSProperties}>
                <div className="absolute inset-x-0 top-0 h-0.5 bg-accent/70" aria-hidden />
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
                  tip={active.length ? 'Finish or drop your active project first' : undefined}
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
        <section className="mt-10">
          <SectionHeader className="mb-3" icon={Archive} title="Past projects" />
          <ul className="flex flex-wrap gap-2 text-sm">
            {past.map((p) => (
              <li key={p.id} className="flex items-center gap-2 border border-border py-1 pr-3 pl-1">
                <Badge tone={p.status === 'done' ? 'good' : 'muted'}>{p.status}</Badge> {p.title}
              </li>
            ))}
          </ul>
        </section>
      )}

      <CodeLadder />
    </div>
  )
}

/** The fixed path (curriculum/projects.yaml): each project opens as its topics are learned. */
function PathSection({ hasActive }: { hasActive: boolean }) {
  const qc = useQueryClient()
  const path = useQuery({ queryKey: ['projects', 'path'], queryFn: () => api.get<PathProject[]>('/projects/path') })
  const start = useMutation({
    meta: { inline: true },
    mutationFn: (key: string) => api.post(`/projects/path/${key}/start`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['projects'] })
      qc.invalidateQueries({ queryKey: ['today'] })
    },
  })
  if (!path.data?.length) return null
  return (
    <section className="mt-10">
      <SectionHeader
        className="mb-4"
        icon={Route}
        title="The project path"
        subtitle="Builds toward an AI product, plus a lab for your own AI-native workflow. Each opens when you've learned what it needs."
      />
      {start.error && <div className="mb-3"><ErrorBox error={start.error} /></div>}
      <ol className="grid gap-4 lg:grid-cols-2">
        {path.data.map((p, i) => (
          <li key={p.key}>
            <Card
              className={clsx('flex h-full flex-col', p.state === 'locked' && 'border-dashed bg-surface/60 shadow-none', p.state === 'active' && 'border-accent/50')}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className={clsx(
                    'grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums',
                    p.state === 'done' && 'bg-good text-bg',
                    p.state === 'active' && 'bg-accent text-accent-fg shadow-accent',
                    p.state === 'available' && 'bg-tone-soft text-tone ring-1 ring-tone/30',
                    p.state === 'locked' && 'bg-surface-2 text-muted',
                  )}
                >
                  {p.state === 'done' ? <Check className="h-3.5 w-3.5" /> : i + 1}
                </span>
                <h3 className={clsx('font-semibold', p.state === 'locked' && 'text-muted')}>{p.title}</h3>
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
                  tip={hasActive ? 'Finish or drop your active project first' : undefined}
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
    <Card className="relative isolate mb-6 overflow-hidden p-0!">
      <div className="border-b border-border px-6 py-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <Ring value={p.milestones.length ? done / p.milestones.length : 0} size={64} stroke={6} tone="good" label={`${done} of ${p.milestones.length} milestones done`}>
              <span className="text-sm font-semibold tabular-nums">
                {done}/{p.milestones.length}
              </span>
            </Ring>
            <div className="min-w-0">
              <p className="eyebrow text-accent">active project</p>
              <h2 className="text-xl font-semibold tracking-tight">{p.title}</h2>
              <p className="text-sm text-muted">
                {done}/{p.milestones.length} milestones · ~{p.est_hours}h · {p.stack.join(', ')}
              </p>
            </div>
          </div>
        <div className="flex gap-2">
          <LinkButton size="sm" href={p.obsidian_uri}>
            <BookMarked className="h-4 w-4" /> Project note
          </LinkButton>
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
      </div>
      <div className="p-6">
      <div className="text-sm">
        <Markdown className="prose-sm!">{p.pitch}</Markdown>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {p.topics.map((t) => (
          <Link key={t.id} to={`/topic/${t.id}`}>
            <Badge>{t.name}</Badge>
          </Link>
        ))}
      </div>
      <ol className="relative mt-6 space-y-3 before:absolute before:top-4 before:bottom-4 before:left-[1.69rem] before:w-px before:bg-border">
        {p.milestones.map((m, i) => (
          <MilestoneCard key={m.id} m={m} index={i} defaultRepo={p.repo_path} asked={p.milestones[i - 1]?.review.design_questions ?? []} />
        ))}
      </ol>
      {p.scale_challenges.length > 0 && (
        <div className="mt-6 rounded-xl border border-border bg-surface-2/50 p-4">
          <SectionHeader
            as="h3"
            icon={TrendingUp}
            title="Scale challenges"
            subtitle="Once it works: what breaks at 100x, and what would you change?"
          />
          <ul className="mt-3 space-y-1.5 pl-12 text-sm">
            {p.scale_challenges.map((c) => (
              <li key={c} className="relative before:absolute before:top-2 before:-left-3 before:h-1.5 before:w-1.5 before:rounded-full before:bg-accent">
                {c}
              </li>
            ))}
          </ul>
        </div>
      )}
      </div>
    </Card>
  )
}

function MilestoneCard({ m, index, defaultRepo, asked }: { m: Milestone; index: number; defaultRepo: string; asked: string[] }) {
  const qc = useQueryClient()
  const [open, setOpen] = useKept(`milestone ${m.id}`, m.status !== 'done' && !m.review.summary)
  const [repo, setRepo, forgetRepo] = useDraft(`milestone:${m.id}:repo`, () => defaultRepo || '~/code/')
  const [notes, setNotes, forgetNotes] = useDraft(`milestone:${m.id}:notes`, () => m.notes)
  const sent = () => {
    forgetRepo()
    forgetNotes()
    return qc.invalidateQueries({ queryKey: ['projects'] })
  }
  const review = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ review: Milestone['review'] }>(`/milestones/${m.id}/review`, { repo_path: repo, notes }),
    onSuccess: sent,
  })
  const status = useMutation({
    mutationFn: (s: string) => api.post(`/milestones/${m.id}/status`, { status: s, notes }),
    onSuccess: sent,
  })
  const done = useTwoStep()
  const r = m.review
  return (
    <li className={clsx('relative rounded-xl border bg-surface p-4 transition-shadow', open && 'shadow-card', m.status === 'done' ? 'border-good/40' : 'border-border')}>
      <button className="flex w-full items-start gap-3 text-left" onClick={() => setOpen(!open)}>
        <span
          className={clsx(
            'relative z-10 grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold tabular-nums ring-4 ring-surface',
            m.status === 'done' ? 'bg-good text-bg' : 'bg-surface-2 text-muted',
          )}
        >
          {m.status === 'done' ? <Check className="h-3.5 w-3.5" /> : index + 1}
        </span>
        <div className="flex-1">
          <p className="font-medium">{m.title}</p>
          <p className="text-sm text-muted">{m.description}</p>
        </div>
      </button>
      {open && (
        <div className="mt-4 animate-rise space-y-4 pl-9">
          <div>
            <p className="text-sm font-medium">Acceptance criteria</p>
            <ul className="mt-1 space-y-1 text-sm">
              {m.acceptance.map((a, i) => (
                <li key={a} className="flex gap-2">
                  {r.acceptance_met?.[i] ? (
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-good" aria-label="Met" />
                  ) : (
                    <Circle className="mt-0.5 h-4 w-4 shrink-0 text-faint" aria-label="Not yet met" />
                  )}{' '}
                  {a}
                </li>
              ))}
            </ul>
          </div>
          {r.summary && (
            <div className={clsx('rounded-lg border-l-[3px] bg-surface-2 p-3 text-sm', r.passed ? 'border-good' : 'border-warn')}>
              <p className="font-medium">Review {r.passed ? '(passed)' : '(not yet)'}</p>
              <p className="mt-1">{r.summary}</p>
              {!!r.issues?.length && (
                <ul className="mt-2 space-y-2">
                  {r.issues.map((iss, i) => (
                    <li key={i}>
                      <Badge tone={iss.severity === 'blocker' ? 'bad' : iss.severity === 'important' ? 'warn' : 'muted'}>
                        {iss.severity}
                      </Badge>{' '}
                      <code className="text-xs">{iss.location}</code>: {iss.explanation}
                      <p className="text-muted">Hint: {iss.hint}</p>
                    </li>
                  ))}
                </ul>
              )}
              {!!r.writing?.length && (
                <>
                  <p className="mt-3 font-medium">Your writing</p>
                  <ul className="list-disc pl-5">
                    {r.writing.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </>
              )}
              {!!r.design_questions?.length && (
                <>
                  <p className="mt-3 font-medium">Think about (and answer in LOG.md):</p>
                  <ul className="list-disc pl-5">
                    {r.design_questions.map((q) => (
                      <li key={q}>{q}</li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {r.summary && (
            <ReviewLessons
              kind="milestone"
              id={m.id}
              checked={r.lessons_checked}
              fresh={!!r.reviewed_at && review.data?.review?.reviewed_at === r.reviewed_at}
              version={r.reviewed_at}
            />
          )}
          {m.notes && (m.status === 'done' || r.summary) && (
            <div className="text-sm">
              <p className="font-medium">Your notes</p>
              <p className="whitespace-pre-wrap text-muted">{m.notes}</p>
            </div>
          )}
          {m.status !== 'done' && <WriteItDown title={m.title} first={index === 0} asked={asked} />}
          {m.status !== 'done' && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Submit for review</p>
              <input
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="Path to your project folder, e.g. ~/code/my-project"
                className="field w-full px-3 py-2 font-mono text-sm"
              />
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                placeholder="What did you build, and what would you tell yourself before starting? (LOG.md has the details.)"
                className="field w-full p-3 text-sm"
              />
              {review.error && <ErrorBox error={review.error} />}
              <div className="flex gap-2">
                <Button size="sm" variant="primary" onClick={() => review.mutate()} loading={review.isPending}>
                  Review my code
                </Button>
                <Button size="sm" variant="ghost" onClick={() => done.press('done', () => status.mutate('done'))} className={done.armed ? ARMED : undefined}>
                  {done.armed ? 'Click again to mark it done' : 'Mark done without review'}
                </Button>
              </div>
              {review.isPending && <p className="text-xs text-muted">Reading your code and reviewing it (a minute or two)…</p>}
            </div>
          )}
        </div>
      )}
    </li>
  )
}

/** How your code gets harder, in three stages, with where you are in each: harder code doesn't
 * wait for you to go looking for it (engine/progression.py). */
function CodeLadder() {
  const q = useQuery({ queryKey: ['progression'], queryFn: () => api.get<Progression>('/progression') })
  if (!q.data) return null
  const { coding, build, path } = q.data
  const active = path.find((p) => p.state === 'active')
  const ready = path.find((p) => p.state === 'available')
  const next = path.find((p) => p.state === 'locked')
  const steps = [
    {
      icon: Code2,
      title: 'Coding block',
      where: 'In every session',
      what: 'Trace code, change working code, and every other day write a function from scratch, on the Python topics you know. It deepens as they do.',
      status: coding.topics
        ? `${coding.topics} Python ${coding.topics === 1 ? 'topic' : 'topics'} in rotation · ${coding.make_due ? 'writing from scratch is due next session' : 'next from-scratch function in a day or so'}`
        : 'Starts with your first Python topic',
      progress: null as number | null,
    },
    {
      icon: Hammer,
      title: 'Build tasks',
      where: 'In sessions, automatically',
      what: `A small program combining your recent topics, checked by tests. One every ${build.every} levels learned, once ${build.gate.name} reaches L${build.gate.level}.`,
      status: build.open
        ? `${build.since_last} of ${build.every} levels towards the next one${build.done ? ` · ${build.done} done` : ''}`
        : `Opens when ${build.gate.name} reaches L${build.gate.level} (you're at L${build.gate.have})`,
      progress: build.open ? build.since_last / build.every : build.gate.have / build.gate.level,
    },
    {
      icon: FolderKanban,
      title: 'Projects',
      where: 'In your own editor and folder',
      what: 'Real tools, about two weeks of evenings each. Each opens when you have what it needs; you choose when to start.',
      status: active
        ? `Building ${active.title}`
        : ready
          ? `${ready.title} is ready to start: below, or from Today`
          : next
            ? `Next: ${next.title}${next.missing.length ? ` (needs ${next.missing.map((m) => `${m.name} L${m.level}`).join(', ')})` : next.after ? ` (after ${next.after})` : ''}`
            : 'Path complete',
      progress: null,
    },
  ]
  return (
    // Background, not something to act on: below your projects, and folded until you want it.
    <Card className="mt-10">
      <Fold name="harder" className="group">
      <summary className="flex cursor-pointer list-none items-start gap-3">
        <SectionHeader
          className="flex-1"
          icon={TrendingUp}
          title="How your code gets harder"
          subtitle="Three stages, from questions in a session to real tools you build. The first two come to you; projects you start when you're ready."
        />
        <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-90" aria-hidden />
      </summary>
      <ol className="mt-5 grid gap-4 md:grid-cols-3">
        {steps.map((s, i) => (
          <li key={s.title} className="flex flex-col rounded-lg border border-border bg-surface-2/40 p-4">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <span className="grid h-6 w-6 place-items-center rounded-full bg-tone-soft text-xs text-tone">{i + 1}</span>
              <s.icon className="h-4 w-4 text-muted" /> {s.title}
            </p>
            <p className="mt-0.5 text-xs font-medium text-muted">{s.where}</p>
            <p className="mt-2 flex-1 text-sm text-muted">{s.what}</p>
            <p className="mt-3 text-xs font-medium">{s.status}</p>
            {s.progress !== null && <ProgressBar className="mt-1.5" value={s.progress} label={`${s.title} progress`} />}
          </li>
        ))}
      </ol>
      <Fold name="how" className="mt-5 text-sm">
        <summary className="cursor-pointer font-medium">How projects work</summary>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-muted">
          <li>
            Projects aren't set inside sessions. The path below opens one at a time: the first is open from the start,
            because building early is how separate skills join up; each later one opens when you've learned what it
            needs and finished the one before.
          </li>
          <li>
            When one is ready, Today shows it with a <strong>Start</strong> button. Starting it is your call, and it
            doesn't stop your sessions: work on it between them.
          </li>
          <li>
            You build it in your own editor, in a folder of your own, with git. The app never writes your code; its
            topics may be ones you're still learning, and the milestones are where you meet them.
          </li>
          <li>
            Each milestone says what done means. When you've met it, <strong>Review</strong> reads your folder, gives
            feedback like a code review and credits the topics your code shows.
          </li>
          <li>One project at a time. Want something off the path? Propose projects designs three around your frontier.</li>
        </ul>
      </Fold>
      </Fold>
    </Card>
  )
}
