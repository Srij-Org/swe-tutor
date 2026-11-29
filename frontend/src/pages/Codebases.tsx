// Codebases you study: point the tutor at a repo, read its reasoning, and learn it like anything else.
// Each one's files are written by a Claude Code run and imported here with no API calls
// (docs/CODEBASES.md); its page (pages/Codebase.tsx) holds the breakdown and starts sessions.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Copy, FolderGit2, FolderInput, Lock } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { plural } from '../text'
import { api, type CodebasesList, type CodebaseSummary, type ReadingPath } from '../api'
import { Badge, Button, Card, Empty, ErrorBox, Loading, PAGE, PageError, PageHeader, ProgressBar, SectionHeader } from '../components/ui'

export type ImportReport = {
  slug: string
  created: boolean
  updated: boolean
  unchanged: boolean
  topics: number
  questions_added: number
  questions_retired: number
  stale: string[]
  lessons_added: number
  errors: string[]
  warnings: string[]
}

export function CodebasesPage() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['codebases'], queryFn: () => api.get<CodebasesList>('/codebases') })
  const importer = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ reports: ImportReport[]; folder: string }>('/codebases/import'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['codebases'] }),
  })
  if (list.isLoading) return <Loading />
  if (list.error) return <PageError error={list.error} onRetry={() => list.refetch()} />
  const { codebases, commands, folder } = list.data!
  const active = codebases.filter((c) => c.status === 'active')
  const archived = codebases.filter((c) => c.status === 'archived')
  return (
    <div className={PAGE}>
      <PageHeader
        icon={FolderGit2}
        title="Codebases"
        subtitle="Point the tutor at a repo: read why it's built the way it is, learn the ideas it uses, then the code itself, deep enough to review a change to it."
        actions={
          <Button onClick={() => importer.mutate()} loading={importer.isPending} title={`Import the folders in ${folder}`}>
            <FolderInput className="h-4 w-4" /> Import
          </Button>
        }
      />
      {importer.error && <ErrorBox error={importer.error} />}
      {importer.data && <ImportReports reports={importer.data.reports} folder={importer.data.folder} />}
      <div className="grid gap-6 lg:grid-cols-3">
        <section aria-label="Your codebases" className="space-y-3 lg:col-span-2">
          {active.length === 0 ? (
            <Empty icon={FolderGit2} title="No codebases yet">
              Have Claude Code read a repository (the steps are under "Add a codebase"), then press Import.
            </Empty>
          ) : (
            active.map((c) => <CodebaseRow key={c.slug} c={c} />)
          )}
          {archived.length > 0 && (
            <details className="pt-2">
              <summary className="cursor-pointer text-sm text-muted">Archived ({archived.length})</summary>
              <div className="mt-3 space-y-3">
                {archived.map((c) => (
                  <CodebaseRow key={c.slug} c={c} />
                ))}
              </div>
            </details>
          )}
        </section>
        <AddCodebase command={commands.add} folder={folder} />
      </div>
      {list.data!.reading_path && <ReadingPathSection path={list.data!.reading_path} />}
    </div>
  )
}

const READING_STATUS: Record<ReadingPath['chapters'][number]['status'], { label: string; tone: 'accent' | 'good' | 'neutral' }> = {
  next: { label: 'Next', tone: 'accent' },
  reading: { label: 'In progress', tone: 'accent' },
  done: { label: 'Done', tone: 'good' },
  waiting: { label: 'Queued', tone: 'neutral' },
  later: { label: 'Chosen later', tone: 'neutral' },
}

/** Eight chapters of 500 Lines or Less, then one real repository. Each command is for Claude Code.
 * The chapter you're on (next, or in progress) shows; the rest fold away until you want the map. */
function ReadingPathSection({ path }: { path: ReadingPath }) {
  const numbered = path.chapters.map((ch, i) => ({ ch, n: ch.status === 'later' ? null : i + 1 }))
  const now = numbered.filter(({ ch }) => ch.status === 'next' || ch.status === 'reading')
  const done = path.chapters.filter((ch) => ch.status === 'done').length
  return (
    <section aria-label="Reading path" className="mt-10">
      <SectionHeader
        icon={BookOpen}
        title="Reading path"
        subtitle={`${path.book}, one chapter at a time, then one real repository. Copy a chapter's command into Claude Code. The code is from 2015, so each chapter stays on reading it, finding your way through it, and defending the design.`}
        action={<span className="font-mono text-xs text-muted tabular-nums">{done} of {path.chapters.length} done</span>}
      />
      {now.length > 0 && (
        <ol className="mt-4 space-y-3">
          {now.map(({ ch, n }) => (
            <ChapterCard key={ch.id} ch={ch} n={n} />
          ))}
        </ol>
      )}
      <details className="mt-3">
        <summary className="cursor-pointer text-sm text-muted">The other chapters ({path.chapters.length - now.length})</summary>
        <ol className="mt-3 space-y-3">
          {numbered.filter((x) => !now.includes(x)).map(({ ch, n }) => (
            <ChapterCard key={ch.id} ch={ch} n={n} />
          ))}
        </ol>
      </details>
    </section>
  )
}

function ChapterCard({ ch, n }: { ch: ReadingPath['chapters'][number]; n: number | null }) {
  const status = READING_STATUS[ch.status]
  return (
    <li>
      <Card className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">
              <span className="mr-2 font-mono text-xs text-faint">{n ?? '—'}</span>
              {ch.title}
            </p>
            <p className="text-sm text-muted">{ch.why}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {ch.weeks > 0 && <span className="text-xs text-faint">About {plural(ch.weeks, 'week')}</span>}
            <Badge tone={status.tone}>{status.label}</Badge>
            {ch.slug && (
              <Link to={`/codebases/${ch.slug}`} className="text-sm text-accent">
                Open
              </Link>
            )}
          </div>
        </div>
        {ch.topics.length > 0 && <p className="mt-2 text-xs text-faint">{ch.topics.map((t) => t.name).join(' · ')}</p>}
        {ch.command && <CopyLine text={ch.command} />}
      </Card>
    </li>
  )
}

function CodebaseRow({ c }: { c: CodebaseSummary }) {
  return (
    <Link to={`/codebases/${c.slug}`} className="block">
      <Card interactive className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">{c.name}</p>
            {c.headline && <p className="text-sm text-muted">{c.headline}</p>}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {c.private && (
              <Badge>
                <Lock className="h-3 w-3" /> Private
              </Badge>
            )}
            {c.owner === 'me' && <Badge>Yours</Badge>}
          </div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Progress label="Concepts it uses" done={c.progress.concepts.done} total={c.progress.concepts.total} />
          {c.target !== null && (
            <Progress label={`Its own topics, to L${c.target}`} done={c.progress.topics.done} total={c.progress.topics.total} />
          )}
        </div>
        <p className="mt-2 font-mono text-xs text-faint">
          {c.commit.slice(0, 10)}
          {c.scope && ` · ${c.scope}`}
        </p>
      </Card>
    </Link>
  )
}

function Progress({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <div className="text-xs">
      <div className="flex justify-between text-muted">
        <span>{label}</span>
        <span className="font-mono">
          {done}/{total}
        </span>
      </div>
      <ProgressBar className="mt-1" value={total ? done / total : 0} />
    </div>
  )
}

/** How a repo gets here: a Claude Code run in this project writes its files, the app imports them. */
function AddCodebase({ command, folder }: { command: string; folder: string }) {
  return (
    <Card className="h-fit p-5">
      <SectionHeader icon={FolderGit2} title="Add a codebase" subtitle="Claude Code reads it (no API credits from here) and writes its breakdown, topics and questions." />
      <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm text-muted">
        <li>
          In Claude Code, in this project, say:
          <CopyLine text={command} />
        </li>
        <li>It reads the repo, writes the files and checks every reference to the code.</li>
        <li>
          Press <span className="text-text">Import</span>. Its files live in <code className="break-all text-xs">{folder}</code>.
        </li>
      </ol>
      <p className="mt-4 text-xs text-faint">A work repo? Say so: it's marked private, and its code stays on this computer.</p>
    </Card>
  )
}

export function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <span className="mt-1 flex items-center gap-2 border border-border bg-surface px-2 py-1.5">
      <code className="min-w-0 flex-1 truncate font-mono text-xs text-text">{text}</code>
      <button
        type="button"
        aria-label="Copy"
        className="text-faint hover:text-text"
        onClick={() => {
          void navigator.clipboard?.writeText(text)
          setCopied(true)
        }}
      >
        {copied ? <span className="text-xs">Copied</span> : <Copy className="h-3.5 w-3.5" />}
      </button>
    </span>
  )
}

export function ImportReports({ reports, folder }: { reports: ImportReport[]; folder: string }) {
  if (reports.length === 0)
    return (
      <p role="status" className="mb-6 border border-border p-4 text-sm">
        No codebase folders in <code>{folder}</code> yet.
      </p>
    )
  return (
    <div role="status" className="mb-6 space-y-3 border border-border p-4 text-sm">
      {reports.map((r) => (
        <div key={r.slug}>
          <p>
            <span className="font-medium">{r.slug}</span>:{' '}
            {r.unchanged
              ? 'nothing new.'
              : r.errors.length && !r.created && !r.updated
                ? 'not imported.'
                : `${r.created ? 'new' : 'updated'}: ${r.topics} topics, ${r.questions_added} questions and ${r.lessons_added} lessons added${r.questions_retired ? `, ${r.questions_retired} retired` : ''}.`}
          </p>
          {r.stale.length > 0 && (
            <p className="mt-1 text-warn">
              {r.stale.length} question{r.stale.length === 1 ? '' : 's'} quoted code that has changed: retired until rewritten ({r.stale.join(', ')}).
            </p>
          )}
          {r.errors.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-bad">
              {r.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {r.warnings.length > 0 && (
            <details className="mt-2 text-muted">
              <summary className="cursor-pointer">{plural(r.warnings.length, 'thing')} left out</summary>
              <ul className="mt-1 list-disc pl-5">
                {r.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      ))}
    </div>
  )
}
