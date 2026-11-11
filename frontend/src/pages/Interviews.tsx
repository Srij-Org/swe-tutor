// Interview prep: the jobs you're applying for, your CV, and what today's interviews don't ask.
// Each application's page (pages/Application.tsx) holds its profile and starts drills.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Briefcase, FileText, FolderInput, History, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { plural } from '../text'
import { api, ROUND_NAMES, type ApplicationSummary, type Exclusion, type InterviewsList } from '../api'
import clsx from 'clsx'
import { ARMED, AS_TYPED, Badge, Button, Card, Empty, ErrorBox, Loading, PAGE, PageError, PageHeader, SectionHeader, useTwoStep } from '../components/ui'

const SOURCE: Record<ApplicationSummary['source'], string> = {
  imported: 'Imported profile',
  researched: 'Researched in the app',
  manual: 'Added here',
}

export function InterviewsPage() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['interviews'], queryFn: () => api.get<InterviewsList>('/interviews') })
  // The profile files in data/interviews/profiles/, written outside the app: no API calls.
  const importer = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<ImportResult>('/interviews/import'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['interviews'], exact: true }),
  })
  if (list.isLoading) return <Loading />
  if (list.error) return <PageError error={list.error} onRetry={() => list.refetch()} />
  const { applications, has_cv, exclusions } = list.data!
  const active = applications.filter((a) => a.status === 'active' && !a.experience)
  const pastWork = applications.filter((a) => a.status === 'active' && a.experience)
  const archived = applications.filter((a) => a.status === 'archived')
  return (
    <div className={PAGE}>
      <PageHeader
        icon={Briefcase}
        title="Interviews"
        subtitle="Practise for the jobs you're applying to: questions in each company's current style, marked and taught like the rest of your learning, counting toward the same topics."
        actions={
          <Button onClick={() => importer.mutate()} loading={importer.isPending} title="Import the profile files in data/interviews/profiles/">
            <FolderInput className="h-4 w-4" /> Import profiles
          </Button>
        }
      />
      {importer.error && <ErrorBox error={importer.error} />}
      {importer.data && <ImportReport result={importer.data} />}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <section aria-label="Applications" className="space-y-3">
            {active.length === 0 ? (
              <Empty icon={Briefcase} title="No applications yet">
                Add one below. To add several at once, put their job descriptions in the app's interviews inbox folder,
                have their profiles written, then press Import.
              </Empty>
            ) : (
              active.map((a) => <ApplicationRow key={a.id} a={a} />)
            )}
            {archived.length > 0 && (
              <details className="pt-2">
                <summary className="cursor-pointer text-sm text-muted">Archived ({archived.length})</summary>
                <div className="mt-3 space-y-3">
                  {archived.map((a) => (
                    <ApplicationRow key={a.id} a={a} />
                  ))}
                </div>
              </details>
            )}
          </section>
          {pastWork.length > 0 && (
            <section aria-label="Your past work" className="space-y-3">
              <SectionHeader
                icon={History}
                title="Your past work"
                subtitle="Deep dives on what you built. They come up in your applications' drills too, about one question in five."
              />
              {pastWork.map((a) => (
                <ApplicationRow key={a.id} a={a} />
              ))}
            </section>
          )}
          <NewApplication />
        </div>
        <div className="space-y-6">
          <CV hasCv={has_cv} />
          <Exclusions exclusions={exclusions} />
        </div>
      </div>
    </div>
  )
}

function ApplicationRow({ a }: { a: ApplicationSummary }) {
  return (
    <Link to={`/interviews/${a.id}`} className="block">
      <Card interactive className="p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-medium">{a.company}</p>
            <p className="text-sm text-muted">{a.role}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {!a.reviewed && <Badge tone="warn">Profile to check</Badge>}
            {a.experience && <Badge>Your experience</Badge>}
            <Badge>{SOURCE[a.source]}</Badge>
          </div>
        </div>
        {a.rounds.length > 0 && (
          <p className="mt-2 font-mono text-xs text-faint">
            {a.rounds.map((r) => ROUND_NAMES[r]).join(' · ')} · {a.focus_count} focus topics
          </p>
        )}
      </Card>
    </Link>
  )
}

function NewApplication() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [company, setCompany] = useState('')
  const [role, setRole] = useState('')
  const [jd, setJd] = useState('')
  const create = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<ApplicationSummary>('/interviews', { company, role, job_description: jd }),
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: ['interviews'] })
      navigate(`/interviews/${a.id}`)
    },
  })
  return (
    <Card className="p-5">
      <SectionHeader icon={Plus} title="Add an application" subtitle="A company and role; paste the job description if you have it." />
      <form
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (company.trim() && role.trim()) create.mutate()
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <input aria-label="Company" placeholder="Company" value={company} onChange={(e) => setCompany(e.target.value)} className="field px-3 py-2 text-sm" />
          <input aria-label="Role" placeholder="Role, e.g. Backend Engineer" value={role} onChange={(e) => setRole(e.target.value)} className="field px-3 py-2 text-sm" />
        </div>
        <textarea
          aria-label="Job description"
          placeholder="Job description (optional)"
          value={jd}
          onChange={(e) => setJd(e.target.value)}
          rows={5}
          className="field w-full px-3 py-2 text-sm"
          {...AS_TYPED}
        />
        {create.error && <ErrorBox error={create.error} />}
        <Button type="submit" variant="primary" disabled={!company.trim() || !role.trim()} loading={create.isPending}>
          Add application
        </Button>
      </form>
    </Card>
  )
}

function CV({ hasCv }: { hasCv: boolean }) {
  const qc = useQueryClient()
  const cv = useQuery({ queryKey: ['interviews', 'cv'], queryFn: () => api.get<{ text: string; updated_at: string | null }>('/interviews/cv') })
  const [text, setText] = useState<string | null>(null)
  useEffect(() => setText(null), [cv.data?.updated_at])
  const value = text ?? cv.data?.text ?? ''
  const save = useMutation({
    mutationFn: () => api.put('/interviews/cv', { text: value }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['interviews'] })
      setText(null)
    },
  })
  return (
    <Card className="p-5">
      <SectionHeader
        icon={FileText}
        title="Your CV"
        subtitle={hasCv ? 'Used for questions about your own projects, and your starting level.' : 'Paste it once: every application uses it.'}
      />
      <textarea
        aria-label="CV"
        value={value}
        onChange={(e) => setText(e.target.value)}
        rows={8}
        className="field mt-4 w-full px-3 py-2 text-sm"
        placeholder="Your CV as text"
        {...AS_TYPED}
      />
      <div className="mt-3 flex items-center gap-3">
        <Button size="sm" onClick={() => save.mutate()} disabled={text === null} loading={save.isPending}>
          Save CV
        </Button>
        <span className="text-xs text-faint">Kept on your Mac's side of the app, never shown on the phone.</span>
      </div>
    </Card>
  )
}

function Exclusions({ exclusions }: { exclusions: Exclusion[] }) {
  const qc = useQueryClient()
  const [label, setLabel] = useState('')
  const confirm = useTwoStep()
  const save = useMutation({
    mutationFn: (next: Exclusion[]) => api.put<{ exclusions: Exclusion[] }>('/interviews/exclusions', { exclusions: next }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['interviews'] }),
  })
  return (
    <Card className="p-5">
      <SectionHeader
        icon={X}
        title="Not asked in today's interviews"
        subtitle="Left out of interview questions. While an application is active, these topics aren't started in daily sessions."
      />
      <ul className="mt-4 space-y-2">
        {exclusions.map((e, i) => (
          <li key={e.label} className="flex items-start gap-2 text-sm">
            <div className="min-w-0 flex-1">
              <p>{e.label}</p>
              {e.unless && <p className="text-xs text-faint">Unless {e.unless}</p>}
              {e.topic_ids.length > 0 && <p className="font-mono text-xs text-faint">{e.topic_ids.join(', ')}</p>}
            </div>
            <button
              type="button"
              aria-label={confirm.armed === e.label ? `Click again to remove ${e.label}` : `Remove ${e.label}`}
              title={confirm.armed === e.label ? 'Click again to remove' : 'Remove (two clicks)'}
              aria-pressed={confirm.armed === e.label}
              className={clsx('p-0.5', confirm.armed === e.label ? clsx('text-bad', ARMED) : 'text-faint hover:text-text')}
              onClick={() => confirm.press(e.label, () => save.mutate(exclusions.filter((_, j) => j !== i)))}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-4 flex gap-2"
        onSubmit={(ev) => {
          ev.preventDefault()
          if (!label.trim()) return
          save.mutate([...exclusions, { label: label.trim(), topic_ids: [], unless: '' }])
          setLabel('')
        }}
      >
        <input aria-label="New exclusion" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Add, e.g. Regex syntax" className="field flex-1 px-3 py-2 text-sm" />
        <Button size="sm" type="submit" disabled={!label.trim()}>
          Add
        </Button>
      </form>
    </Card>
  )
}

type ImportResult = {
  created: string[]
  updated: string[]
  unchanged: string[]
  conflicts: string[]
  questions_added: number
  errors: string[]
  warnings: string[]
  folder: string
}

function ImportReport({ result }: { result: ImportResult }) {
  const nothing = !result.created.length && !result.updated.length && !result.questions_added && !result.errors.length
  return (
    <div role="status" className="mb-6 border border-border p-4 text-sm">
      {nothing ? (
        <p>
          Nothing new in <code>{result.folder}/profiles</code>.
        </p>
      ) : (
        <p>
          {result.created.length} new, {result.updated.length} updated, {result.questions_added} questions added.
        </p>
      )}
      {result.conflicts.length > 0 && (
        <p className="mt-1 text-warn">Kept your edits to {result.conflicts.join(', ')}: their files changed since.</p>
      )}
      {result.errors.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-bad">
          {result.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {result.warnings.length > 0 && (
        <details className="mt-2 text-muted">
          <summary className="cursor-pointer">{plural(result.warnings.length, 'thing')} left out</summary>
          <ul className="mt-1 list-disc pl-5">
            {result.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
