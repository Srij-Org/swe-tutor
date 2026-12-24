// One codebase: its breakdown (why it's built the way it is, every reason saying where it came
// from), what you want from it (modes), the concepts it uses and its own topics, and sessions.
// Everything here was written by a Claude Code run and checked against the code when imported.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { AlertTriangle, Archive, ArchiveRestore, BookOpen, Boxes, Check, FlaskConical, FolderGit2, GitBranch, GitCommitHorizontal, GitPullRequest, Lightbulb, ListChecks, Lock, Play, Route as RouteIcon, Scale, Stethoscope, X } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useTitle } from '../title'
import { api, type CodebaseCommit, type CodebaseDetail, type CodebasePath, type CodebaseTests, type CodebaseMode, type CodebasePatch, type CodeEvidence, type Provenance } from '../api'
import { useBrainScene } from '../brain/stage'
import { CodeLink } from '../components/codebase/CodeViewer'
import { InterviewPrep, PastWorkLink } from '../components/codebase/InterviewPrep'
import { TopUpButton } from '../components/codebase/TopUp'
import { Fold } from '../components/Fold'
import { Markdown } from '../components/Markdown'
import { MermaidDiagram } from '../components/MermaidDiagram'
import { Badge, Button, Card, Empty, ErrorBox, LevelDots, Loading, PAGE, PageError, PageHeader, SectionHeader, Segmented, SureButton, Tip, Toggle } from '../components/ui'
import { useSave } from '../save'
import { plural } from '../text'
import { CopyLine } from './Codebases'

type Tab = 'overview' | 'architecture' | 'flows' | 'decisions' | 'history' | 'risks' | 'learn' | 'prep'

const TABS: { value: Tab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'architecture', label: 'Architecture' },
  { value: 'flows', label: 'Flows' },
  { value: 'decisions', label: 'Decisions' },
  { value: 'history', label: 'History' },
  { value: 'risks', label: 'Risks' },
  { value: 'learn', label: 'Learn' },
  { value: 'prep', label: 'Interview prep' },
]

const PROVENANCE: Record<Provenance, { label: string; tone: 'good' | 'accent' | 'warn'; title: string }> = {
  documented: { label: 'Documented', tone: 'good', title: 'Written down in the repo: a doc, an ADR or a comment.' },
  history: { label: 'From history', tone: 'accent', title: 'From a commit message or a PR discussion.' },
  inferred: { label: 'Inferred', tone: 'warn', title: "No one wrote it down: Claude's reading of the code. Asked as a likely reason, never marked as the one answer." },
}

export function CodebasePage() {
  const { slug } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  // The tab is in the address, so Back from a topic returns to the one you left.
  const [params, setParams] = useSearchParams()
  const tab = TABS.find((t) => t.value === params.get('tab'))?.value ?? 'overview'
  const setTab = (t: Tab) => setParams(t === 'overview' ? {} : { tab: t }, { replace: true })
  const repo = useQuery({ queryKey: ['codebase', slug], queryFn: () => api.get<CodebaseDetail>(`/codebases/${slug}`) })
  useTitle(repo.data?.name)
  const patch = useSave({
    key: ['codebase', slug],
    send: (change: CodebasePatch) => api.patch<CodebaseDetail>(`/codebases/${slug}`, change),
    shown: (d: CodebaseDetail, { prep_tasks: tasks = d.prep.tasks, skeptical = d.prep.skeptical, ...change }) => ({
      ...d, ...change, prep: { ...d.prep, tasks, skeptical },
    }),
    saved: (_, answer) => answer,
    affects: [['codebases']],
  })
  const study = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>(`/codebases/${slug}/session`),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const diagnose = useMutation({
    mutationFn: () => api.post<{ session_id: number; ended: boolean }>(`/codebases/${slug}/diagnostic`),
    onSuccess: (r) => (r.ended ? qc.invalidateQueries({ queryKey: ['codebase', slug] }) : navigate(`/session/${r.session_id}`)),
  })
  useLightTopics(repo.data ? [...repo.data.topics.map((t) => t.id), ...repo.data.concepts.map((c) => c.id)] : [])
  if (repo.isLoading) return <Loading />
  if (repo.error) return <PageError error={repo.error} onRetry={() => repo.refetch()} />
  const r = repo.data!
  const archived = r.status === 'archived'
  return (
    <div className={PAGE}>
      <PageHeader
        icon={FolderGit2}
        title={r.name}
        subtitle={r.headline}
        telemetry={
          <>
            {r.folded_into && `the ${r.folded_into} track · `}
            {r.location} · {r.commit.slice(0, 10)}
            {r.scope && ` · ${r.scope}`}
          </>
        }
        actions={
          <>
            {!archived && (
              <Button variant="primary" onClick={() => study.mutate()} loading={study.isPending}>
                <Play className="h-4 w-4" /> Study
              </Button>
            )}
            <Button variant="ghost" onClick={() => patch.mutate({ status: archived ? 'active' : 'archived' })}>
              {archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
              {archived ? 'Make active' : 'Archive'}
            </Button>
          </>
        }
      />
      {study.error && <ErrorBox error={study.error} />}
      {patch.error && <ErrorBox error={patch.error} />}
      <div className="mb-6 flex flex-wrap items-center gap-3">
        <div className="max-w-full overflow-x-auto">
          <Segmented label="Section" options={TABS} value={tab} onChange={setTab} size="sm" />
        </div>
        {r.private && (
          <Badge>
            <Lock className="h-3 w-3" /> Private: its code stays on this computer
          </Badge>
        )}
      </div>
      {tab === 'overview' && <Overview r={r} />}
      {tab === 'architecture' && <Architecture r={r} />}
      {tab === 'flows' && <Flows r={r} />}
      {tab === 'decisions' && <Decisions r={r} />}
      {tab === 'history' && <History r={r} />}
      {tab === 'risks' && <Risks r={r} />}
      {tab === 'learn' && (
        <Learn
          r={r}
          onModes={(modes) => patch.mutate({ modes })}
          onPrivate={(p) => patch.mutate({ private: p })}
          onLink={(id) => patch.mutate({ application_id: id })}
          onDiagnose={() => diagnose.mutate()}
          diagnosing={diagnose.isPending}
        />
      )}
      {tab === 'prep' && <InterviewPrep r={r} onPatch={(body) => patch.mutate(body)} onLink={(id) => patch.mutate({ application_id: id })} />}
    </div>
  )
}

function useLightTopics(ids: string[]) {
  const scene = useBrainScene()
  const key = ids.join(',')
  const topics = useMemo(() => new Set(key ? key.split(',') : []), [key])
  useEffect(() => {
    if (!scene || topics.size === 0) return
    scene.focus(topics)
    return () => scene.focus(null)
  }, [scene, topics])
}

function Evidence({ repo, items }: { repo: string; items: CodeEvidence[] }) {
  if (items.length === 0) return null
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {items.map((e, i) =>
        e.file ? (
          <CodeLink key={i} repo={repo} r={{ file: e.file, start: e.start, end: e.end, symbol: e.symbol }} />
        ) : e.commit ? (
          <Tip key={i} className="items-center gap-1 font-mono text-xs text-muted" text={e.note}>
            <GitCommitHorizontal className="h-3 w-3" aria-hidden /> {e.commit.slice(0, 10)}
          </Tip>
        ) : (
          <a key={i} href={e.pr ?? e.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
            <GitPullRequest className="h-3 w-3" /> {e.note || (e.pr ?? e.url)}
          </a>
        ),
      )}
    </span>
  )
}

function Overview({ r }: { r: CodebaseDetail }) {
  const ov = r.breakdown.overview
  if (!ov) return <Empty title="No overview in its profile" />
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <Card className="p-5 lg:col-span-2">
        <SectionHeader icon={BookOpen} title="What it does" />
        <div className="mt-3">
          <Markdown>{ov.what_it_does || ov.one_line}</Markdown>
        </div>
      </Card>
      <div className="space-y-6">
        {ov.stack.length > 0 && (
          <Card className="p-5">
            <SectionHeader icon={Boxes} title="What it's built with" />
            <ul className="mt-3 space-y-3 text-sm">
              {ov.stack.map((s) => (
                <li key={s.name}>
                  <p className="font-medium">{s.name}</p>
                  {s.why && <p className="text-muted">{s.why}</p>}
                  <Evidence repo={r.slug} items={s.evidence} />
                </li>
              ))}
            </ul>
          </Card>
        )}
        {ov.glossary.length > 0 && (
          <Card className="p-5">
            <SectionHeader icon={Lightbulb} title="Its words" />
            <dl className="mt-3 space-y-2 text-sm">
              {ov.glossary.map((g) => (
                <div key={g.term}>
                  <dt className="font-medium">{g.term}</dt>
                  <dd className="text-muted">{g.meaning}</dd>
                </div>
              ))}
            </dl>
          </Card>
        )}
      </div>
    </div>
  )
}

function Architecture({ r }: { r: CodebaseDetail }) {
  const a = r.breakdown.architecture
  if (!a) return <Empty title="No architecture in its profile" />
  const names = Object.fromEntries(a.modules.map((m) => [m.id, m.name]))
  return (
    <div className="space-y-6">
      <Card className="p-5">
        <Markdown>{a.summary}</Markdown>
        {a.diagram && (
          <div className="mt-4">
            <MermaidDiagram code={a.diagram} />
          </div>
        )}
      </Card>
      {a.reading_order.length > 0 && (
        <Card className="p-5">
          <SectionHeader icon={ListChecks} title="Where to start reading" />
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-sm">
            {a.reading_order.map((o, i) => (
              <li key={i}>
                {o.module ? <span className="font-medium">{names[o.module]}</span> : o.file && <CodeLink repo={r.slug} r={{ file: o.file, start: o.start, end: o.end }} />}
                {o.why && <span className="text-muted"> · {o.why}</span>}
              </li>
            ))}
          </ol>
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {a.modules.map((m) => (
          <Card key={m.id} className="p-5">
            <p className="font-medium">{m.name}</p>
            <p className="mt-1 font-mono text-xs text-faint">{m.paths.join(' · ')}</p>
            <div className="mt-2 text-sm">
              <Markdown>{m.role}</Markdown>
            </div>
            {m.depends_on.length > 0 && <p className="mt-2 text-xs text-muted">Uses {m.depends_on.map((d) => names[d] ?? d).join(', ')}</p>}
            {m.key_files.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs">
                {m.key_files.map((k, i) => (
                  <li key={i}>
                    <CodeLink repo={r.slug} r={{ file: k.file!, start: k.start, end: k.end, symbol: k.symbol }} />
                    {k.why && <span className="text-muted"> {k.why}</span>}
                  </li>
                ))}
              </ul>
            )}
            {(m.deep_dive || m.snippets.length > 0) && (
              <Fold name={`inside ${m.name}`} className="mt-3 text-sm">
                <summary className="cursor-pointer text-muted">Inside it</summary>
                <div className="mt-2 space-y-3">
                  {m.deep_dive && <Markdown>{m.deep_dive}</Markdown>}
                  {m.snippets.map((s) => (
                    <div key={`${s.file}:${s.start}`}>
                      <CodeLink repo={r.slug} r={s} />
                      <Markdown>{'```' + s.lang + '\n' + s.text + '\n```'}</Markdown>
                    </div>
                  ))}
                </div>
              </Fold>
            )}
          </Card>
        ))}
      </div>
    </div>
  )
}

function Flows({ r }: { r: CodebaseDetail }) {
  const flows = r.breakdown.flows ?? []
  if (flows.length === 0) return <Empty title="No flows traced in its profile" />
  return (
    <div className="space-y-6">
      {flows.map((f) => (
        <Card key={f.id} className="p-5">
          <SectionHeader icon={RouteIcon} title={f.name} subtitle={f.trigger} />
          <ol className="mt-4 space-y-2 border-l border-border pl-4 text-sm">
            {f.steps.map((s, i) => (
              <li key={i}>
                <span className="mr-2 font-mono text-xs text-faint">{i + 1}</span>
                {s.what && <span>{s.what} </span>}
                <CodeLink repo={r.slug} r={{ file: s.file!, start: s.start, end: s.end, symbol: s.symbol }} />
              </li>
            ))}
          </ol>
          {f.diagram && (
            <div className="mt-4">
              <MermaidDiagram code={f.diagram} />
            </div>
          )}
        </Card>
      ))}
    </div>
  )
}

function Decisions({ r }: { r: CodebaseDetail }) {
  const decisions = r.breakdown.decisions ?? []
  if (decisions.length === 0) return <Empty title="No decisions in its profile" />
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Every reason says where it came from. An inferred one is Claude's reading of the code: questions ask it as a likely reason, never as the one answer.
      </p>
      {decisions.map((d) => (
        <Card key={d.id} className="p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <p className="font-medium">{d.title}</p>
            <Tip text={PROVENANCE[d.provenance].title}>
              <Badge tone={PROVENANCE[d.provenance].tone}>{PROVENANCE[d.provenance].label}</Badge>
            </Tip>
          </div>
          <div className="mt-2 space-y-2 text-sm">
            <Markdown>{d.decision}</Markdown>
            <p>
              <span className="eyebrow mr-2 text-muted">why</span>
              {d.why}
            </p>
            {d.alternatives.length > 0 && (
              <p className="text-muted">
                <span className="eyebrow mr-2">instead of</span>
                {d.alternatives.join(' · ')}
              </p>
            )}
            {d.tradeoffs.length > 0 && (
              <ul className="list-disc pl-5 text-muted">
                {d.tradeoffs.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            )}
            <Evidence repo={r.slug} items={d.evidence} />
          </div>
        </Card>
      ))}
    </div>
  )
}

/** A commit on GitHub, when the repo is there. */
function commitUrl(r: CodebaseDetail, sha: string): string | null {
  const m = r.location.match(/^https:\/\/github\.com\/[^/]+\/[^/]+?(?=\.git$|\/?$)/)
  return m ? `${m[0]}/commit/${sha}` : null
}

function History({ r }: { r: CodebaseDetail }) {
  const h = r.breakdown.history
  if (!h || h.eras.length === 0)
    return (
      <Empty title="No history in its profile">
        <p className="mt-2 text-sm text-muted">Ask for one in Claude Code:</p>
        <CopyLine text={r.commands.update} />
      </Empty>
    )
  const titles = Object.fromEntries((r.breakdown.decisions ?? []).map((d) => [d.id, d.title]))
  return (
    <div className="space-y-6">
      <div className="text-sm text-muted">
        {h.summary && <Markdown>{h.summary}</Markdown>}
        <p className="mt-1 font-mono text-xs text-faint">
          {h.covered} of {plural(h.total, 'commit')} up to {r.commit.slice(0, 10)}, oldest first
        </p>
      </div>
      {h.eras.map((era) => (
        <Card key={era.id} className="p-5">
          <SectionHeader icon={GitBranch} title={era.name} subtitle={era.summary} />
          {era.decisions.length > 0 && (
            <p className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="eyebrow text-muted">shaped</span>
              {era.decisions.map((d) => (
                <Badge key={d}>{titles[d] ?? d}</Badge>
              ))}
            </p>
          )}
          <ol className="mt-4 space-y-3 border-l border-border pl-4">
            {era.commits.map((c) => (
              <Commit key={c.sha} c={c} url={commitUrl(r, c.sha)} />
            ))}
          </ol>
        </Card>
      ))}
    </div>
  )
}

function Commit({ c, url }: { c: CodebaseCommit; url: string | null }) {
  const sha = c.sha.slice(0, 7)
  return (
    <li className="text-sm">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="font-mono text-xs text-accent hover:underline">
            {sha}
          </a>
        ) : (
          <span className="font-mono text-xs text-muted">{sha}</span>
        )}
        <span className="font-mono text-xs text-faint">{c.date.slice(0, 10)}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted" title={c.subject}>
          {c.subject}
        </span>
      </p>
      {c.what && <p className="mt-1">{c.what}</p>}
      {c.why && (
        <p className="mt-1 flex flex-wrap items-baseline gap-2 text-muted">
          <span className="eyebrow">why</span>
          <span className="min-w-0 flex-1">{c.why}</span>
          <Tip text={PROVENANCE[c.provenance].title}>
            <Badge tone={PROVENANCE[c.provenance].tone}>{PROVENANCE[c.provenance].label}</Badge>
          </Tip>
        </p>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs">
        {c.pr && (
          <a href={c.pr} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
            <GitPullRequest className="h-3 w-3" /> pull request
          </a>
        )}
        {c.files.length > 0 && (
          <Fold name={`files ${c.sha}`} className="text-faint">
            <summary className="cursor-pointer">{plural(c.files.length, 'file')}</summary>
            <ul className="mt-1 font-mono">
              {c.files.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </Fold>
        )}
      </div>
    </li>
  )
}

/** Change tasks run the repo's own tests on your change. Prepared here once (a checkout at its
 * commit and its setup, which may download dependencies); every run after is offline and sandboxed. */
function TestEnv({ r }: { r: CodebaseDetail }) {
  const qc = useQueryClient()
  const prepare = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ ok: boolean; output: string; tests: CodebaseTests }>(`/codebases/${r.slug}/prepare`),
    onSuccess: (res) => qc.setQueryData<CodebaseDetail>(['codebase', r.slug], (d) => d && { ...d, tests: res.tests }),
  })
  const t = r.tests
  return (
    <Card className="p-5">
      <SectionHeader icon={FlaskConical} title="Running its tests" subtitle="Change tasks run the repo's own tests on your change, offline and sandboxed." />
      {!t.configured ? (
        <>
          <p className="mt-3 text-sm text-muted">Its profile doesn't say how to run its tests yet, so change tasks are marked on the change alone. Add them in Claude Code:</p>
          <CopyLine text={r.commands.update} />
        </>
      ) : (
        <>
          <div className="mt-3 space-y-1 font-mono text-xs text-muted">
            <p>setup: {t.setup || '(none)'}</p>
            <p>tests: {t.command}</p>
          </div>
          <p className="mt-3 text-sm">
            {t.prepared
              ? `Ready${t.prepared_at ? `, prepared ${t.prepared_at.slice(0, 10)}` : ''}.`
              : t.stale
                ? 'Prepared for an older commit or command: prepare it again.'
                : 'Not prepared yet: change tasks are marked on the change alone until it is.'}
          </p>
          <Button size="sm" className="mt-3" loading={prepare.isPending} onClick={() => prepare.mutate()}>
            {t.prepared ? 'Prepare again' : 'Prepare test env'}
          </Button>
          <p className="mt-2 text-xs text-muted">Runs the setup once, with network, inside this codebase's folder. It can take a few minutes.</p>
          {prepare.data && !prepare.data.ok && (
            <pre className="mt-3 max-h-48 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{prepare.data.output}</pre>
          )}
          {prepare.error && <ErrorBox error={prepare.error} />}
        </>
      )}
    </Card>
  )
}

const SEVERITY_TONE = { low: 'muted', medium: 'warn', high: 'bad' } as const

function Risks({ r }: { r: CodebaseDetail }) {
  const risks = r.breakdown.risks ?? []
  const checklist = r.breakdown.review_checklist ?? []
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        {risks.length === 0 && <Empty title="No risks in its profile" />}
        {risks.map((k) => (
          <Card key={k.title} className="p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="flex items-center gap-2 font-medium">
                <AlertTriangle className="h-4 w-4 text-warn" /> {k.title}
              </p>
              <Badge tone={SEVERITY_TONE[k.severity]}>{k.severity}</Badge>
            </div>
            <p className="mt-2 text-sm">{k.why}</p>
            {k.what_to_check && <p className="mt-1 text-sm text-muted">Check: {k.what_to_check}</p>}
            <div className="mt-2">
              <Evidence repo={r.slug} items={k.where} />
            </div>
          </Card>
        ))}
      </div>
      {checklist.length > 0 && (
        <Card className="h-fit p-5">
          <SectionHeader icon={ListChecks} title="Reviewing a change to it" subtitle="What to look for in a PR here." />
          <ul className="mt-3 space-y-2 text-sm">
            {checklist.map((c) => (
              <li key={c} className="flex gap-2">
                <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" /> {c}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  )
}

/** What Study teaches first: the topics between you and its next own topic, so progress made in its
 * sessions shows here even before that topic opens. */
function OnTheWay({ path }: { path: CodebasePath }) {
  return (
    <Card className="p-5">
      <SectionHeader
        icon={RouteIcon}
        title="On the way"
        subtitle={`Before ${path.towards.name} opens, Study teaches these first, most fundamental first: ${plural(path.levels_left, 'level')} to go. They're curriculum topics, so they count everywhere.`}
      />
      <ol className="mt-4 space-y-2.5">
        {path.steps.map((s) => (
          <li key={s.id} className="flex flex-wrap items-baseline gap-3 text-sm">
            <Link to={`/topic/${s.id}`} className="min-w-0 flex-1 font-medium hover:text-accent">
              {s.name}
            </Link>
            <span className="font-mono text-xs text-muted tabular-nums">
              L{s.edge} of L{s.need}
            </span>
            <LevelDots edge={s.edge} target={s.need} />
          </li>
        ))}
      </ol>
    </Card>
  )
}

function Learn({
  r,
  onModes,
  onPrivate,
  onLink,
  onDiagnose,
  diagnosing,
}: {
  r: CodebaseDetail
  onModes: (m: CodebaseMode[]) => void
  onPrivate: (p: boolean) => void
  onLink: (applicationId: number) => void
  onDiagnose: () => void
  diagnosing: boolean
}) {
  const qc = useQueryClient()
  const proposals = useMutation({
    meta: { inline: true },
    mutationFn: (body: { approve?: string[]; dismiss?: string[] }) => api.post<CodebaseDetail>(`/codebases/${r.slug}/proposals`, body),
    onSuccess: (d) => qc.setQueryData(['codebase', r.slug], d),
  })
  const toggle = (m: CodebaseMode) => onModes(r.modes.includes(m) ? r.modes.filter((x) => x !== m) : [...r.modes, m])
  const pending = r.proposals.filter((p) => !p.status || p.status === 'proposed')
  const topups = r.stock.filter((s) => s.needs_topup)
  const names = Object.fromEntries(r.topics.map((t) => [t.id, t.name]))
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card className="p-5">
          <SectionHeader
            icon={Lightbulb}
            title="The ideas it uses"
            subtitle="Curriculum topics this codebase relies on. While it's active they join your goals, so daily sessions cover them too."
            action={
              <Button size="sm" onClick={onDiagnose} loading={diagnosing} tip="A few questions to skip what you already know">
                <Stethoscope className="h-4 w-4" /> Map what I already know
              </Button>
            }
          />
          <ul className="mt-4 space-y-2.5">
            {r.concepts.map((c) => (
              <li key={c.id} className="flex flex-wrap items-baseline gap-3 text-sm">
                <Link to={`/topic/${c.id}`} className="min-w-0 flex-1 hover:text-accent">
                  <span className="font-medium">{c.name}</span>
                  {c.why && <span className="block text-xs text-muted">{c.why}</span>}
                </Link>
                <LevelDots edge={c.edge} target={c.target} />
              </li>
            ))}
            {r.concepts.length === 0 && <li className="text-sm text-muted">None named in its profile.</li>}
          </ul>
          {pending.length > 0 && (
            <div className="mt-5 border-t border-border pt-4">
              <p className="text-sm font-medium">Missing from your curriculum</p>
              <ul className="mt-2 space-y-2">
                {pending.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-start gap-3 text-sm">
                    <div className="min-w-0 flex-1">
                      <p>{p.name}</p>
                      <p className="text-xs text-muted">{p.summary}</p>
                    </div>
                    <Button size="sm" onClick={() => proposals.mutate({ approve: [p.id] })} loading={proposals.isPending}>
                      Add
                    </Button>
                    <SureButton size="sm" variant="ghost" aria-label={`Dismiss ${p.name}`} again="Dismiss for good?" onSure={() => proposals.mutate({ dismiss: [p.id] })}>
                      <X className="h-4 w-4" />
                    </SureButton>
                  </li>
                ))}
              </ul>
              {proposals.error && <ErrorBox error={proposals.error} />}
            </div>
          )}
        </Card>
        {r.on_the_way && <OnTheWay path={r.on_the_way} />}
        <Card className="p-5">
          <SectionHeader
            icon={FolderGit2}
            title="Its own topics"
            subtitle={
              r.studies_topics
                ? `In reading order, each to L${r.target} (or as deep as it goes). Learned in its sessions; their reviews come up in your daily ones too.`
                : 'Switch on Codebase mastery (or a deeper mode) to learn these.'
            }
          />
          <ul className="mt-4 space-y-2.5">
            {r.topics.map((t) => (
              <li key={t.id} className={clsx('flex flex-wrap items-baseline gap-3 text-sm', !r.studies_topics && 'opacity-60')}>
                <Link to={`/topic/${t.id}`} className="min-w-0 flex-1 hover:text-accent">
                  <span className="font-medium">{t.name}</span>
                  {t.kind && <span className="ml-2 font-mono text-xs text-faint">{t.kind}</span>}
                  {t.needs.length > 0 && (
                    <span className="block text-xs text-muted">Needs {t.needs.map((n) => `${n.name} L${n.level}`).join(', ')}</span>
                  )}
                </Link>
                <LevelDots edge={t.edge} target={t.target} />
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <div className="space-y-6">
        <Card className="p-5">
          <SectionHeader icon={Scale} title="What you want from it" subtitle="Any mix. Its topics go as deep as the deepest one asks." />
          <div className="mt-3 space-y-1">
            {r.modes_available.map((m) => (
              <Toggle
                key={m.id}
                checked={r.modes.includes(m.id)}
                onChange={() => toggle(m.id)}
                label={
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    {m.name}
                    {/* With no room beside the name, both go under it. */}
                    <span className="flex gap-2 font-mono text-xs whitespace-nowrap text-faint">
                      {m.target && <span>L{m.target}</span>}
                      {m.id in r.questions_by_mode && <span className="font-normal">{plural(r.questions_by_mode[m.id] ?? 0, 'question')}</span>}
                    </span>
                  </span>
                }
                description={m.blurb}
              />
            ))}
          </div>
          <div className="mt-3 border-t border-border pt-3 empty:hidden">
            <PastWorkLink r={r} onLink={onLink} />
          </div>
          <div className="mt-3 border-t border-border pt-3">
            <Toggle
              checked={r.private}
              onChange={onPrivate}
              label="Private"
              description="Its code, and anything quoting it (questions, your answers, chats), stays on this computer: never in the shared database, the phone or the vault's notes."
            />
          </div>
        </Card>
        <TestEnv r={r} />
        <Card className="p-5">
          <SectionHeader icon={GitCommitHorizontal} title="Keeping it current" />
          <p className="mt-3 text-sm text-muted">The breakdown is of commit {r.commit.slice(0, 10)}. When the code moves on:</p>
          <CopyLine text={r.commands.update} />
          {topups.length > 0 && (
            <>
              <p className="mt-4 text-sm">
                {topups.length} topic level{topups.length === 1 ? ' has' : 's have'} no new questions or lesson left:
              </p>
              <ul className="mt-1 space-y-0.5 text-xs text-muted">
                {topups.slice(0, 6).map((s) => (
                  <li key={`${s.topic_id}:${s.level}`} className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {names[s.topic_id]} L{s.level}
                      {!s.lesson && ' (no lesson)'}
                    </span>
                    {s.unseen === 0 && <TopUpButton slug={r.slug} body={{ topic_id: s.topic_id, level: s.level }} label={`Write more for ${names[s.topic_id]} L${s.level}`} />}
                  </li>
                ))}
                {topups.length > 6 && <li>and {topups.length - 6} more</li>}
              </ul>
              <CopyLine text={r.commands.top_up} />
              <p className="mt-2 text-xs text-muted">Claude Code reads the whole repo and writes lessons too; Write more asks for a few questions here, each checked against the code.</p>
            </>
          )}
        </Card>
      </div>
    </div>
  )
}
