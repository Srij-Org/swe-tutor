// Interview prep, as three tabs with their own addresses (like Practice and Progress): your
// applications (and past work), practice shared by all of them (the ladder, mock interviews, your own
// questions), and your CV with what today's interviews don't ask.
// Each application's page (pages/Application.tsx) holds its profile and starts drills.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useDraft } from '../drafts'
import { useSave } from '../save'
import { Briefcase, CheckCircle2, CircleDashed, Dumbbell, FileText, FolderInput, History, Plus, Trash2, TrendingUp, X } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { plural } from '../text'
import { api, ROUND_NAMES, type ApplicationSummary, type Exclusion, type GraphData, type InterviewsList, type LadderKind, type LadderSummary } from '../api'
import clsx from 'clsx'
import { Fold } from '../components/Fold'
import { PageTabs } from '../components/PageTabs'
import { MockInterview } from '../components/interviews/MockInterview'
import { MyQuestions } from '../components/interviews/MyQuestions'
import { ARMED, AS_TYPED, Badge, Button, Card, Dialog, Empty, ErrorBox, Loading, PAGE, PageError, PageHeader, SectionHeader, Tip, useTwoStep } from '../components/ui'

const SOURCE: Record<ApplicationSummary['source'], string> = {
  imported: 'Imported profile',
  researched: 'Researched in the app',
  manual: 'Added here',
}

export type InterviewsTab = 'applications' | 'practice' | 'cv'

const TABS = [
  { to: '/interviews', label: 'Applications', end: true },
  { to: '/interviews/practice', label: 'Practice' },
  { to: '/interviews/cv', label: 'CV and scope' },
]

export function InterviewsPage({ tab = 'applications' }: { tab?: InterviewsTab }) {
  const list = useQuery({ queryKey: ['interviews'], queryFn: () => api.get<InterviewsList>('/interviews') })
  let page
  if (list.isLoading) page = <Loading />
  else if (list.error) page = <PageError error={list.error} onRetry={() => list.refetch()} />
  else if (tab === 'practice') page = <PracticeTab applications={list.data!.applications} />
  else if (tab === 'cv') page = <CvTab hasCv={list.data!.has_cv} exclusions={list.data!.exclusions} />
  else page = <ApplicationsTab applications={list.data!.applications} />
  return (
    <>
      <PageTabs label="Interviews" tabs={TABS} />
      {page}
    </>
  )
}

/** The jobs you're applying for, and your past work: each opens its own page. */
function ApplicationsTab({ applications }: { applications: ApplicationSummary[] }) {
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  // The profile files in data/interviews/profiles/, written outside the app: no API calls.
  const importer = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<ImportResult>('/interviews/import'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['interviews'], exact: true })
      qc.invalidateQueries({ queryKey: ['interviews', 'own'] }) // (Claude Code's my-questions file)
    },
  })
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
          <>
            <Button onClick={() => importer.mutate()} loading={importer.isPending} tip="Import the profile files in data/interviews/profiles/">
              <FolderInput className="h-4 w-4" /> Import profiles
            </Button>
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" /> Add application
            </Button>
          </>
        }
      />
      {importer.error && <ErrorBox error={importer.error} />}
      {importer.data && <ImportReport result={importer.data} />}
      <div className="space-y-6">
        <section aria-label="Applications" className="space-y-3">
          {active.length === 0 ? (
            <Empty icon={Briefcase} title="No applications yet">
              Press Add application. To add several at once, put their job descriptions in{' '}
              <code className="font-mono text-xs">data/interviews/inbox/</code> (in the app's folder), have their profiles written
              in Claude Code, then press Import profiles.
            </Empty>
          ) : (
            active.map((a) => <ApplicationRow key={a.id} a={a} />)
          )}
          {archived.length > 0 && (
            <Fold name="archived" className="pt-2">
              <summary className="cursor-pointer text-sm text-muted">Archived ({archived.length})</summary>
              <div className="mt-3 space-y-3">
                {archived.map((a) => (
                  <ApplicationRow key={a.id} a={a} />
                ))}
              </div>
            </Fold>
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
      </div>
      {adding && <NewApplication onClose={() => setAdding(false)} />}
    </div>
  )
}

/** Practice shared by every application: where you are on the ladder, a timed mock interview, and
 * questions you collected yourself. */
function PracticeTab({ applications }: { applications: ApplicationSummary[] }) {
  return (
    <div className={PAGE}>
      <PageHeader icon={Dumbbell} title="Interview practice" subtitle="Shared by all your applications: the ladder every drill asks at, timed mock interviews, and questions you've collected yourself." />
      <div className="space-y-6">
        <Ladder />
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2">
            <MyQuestions />
          </div>
          <MockInterview applications={applications} />
        </div>
      </div>
    </div>
  )
}

/** What the interview questions work from: your CV, and what today's interviews leave out. */
function CvTab({ hasCv, exclusions }: { hasCv: boolean; exclusions: Exclusion[] }) {
  return (
    <div className={PAGE}>
      <PageHeader icon={FileText} title="CV and scope" subtitle="What interview questions work from: your CV, and the topics today's interviews don't ask." />
      <div className="grid gap-6 lg:grid-cols-2">
        <CV hasCv={hasCv} />
        <Exclusions exclusions={exclusions} />
      </div>
    </div>
  )
}

const LADDER_NAMES: Record<LadderKind, string> = { design: 'System design', coding: 'Coding' }

/** Where you are on the interview ladders (engine/ladder.py): each kind's rung, what moves you on,
 * design's five sections, and a rung chosen by hand. Shared by every application. */
function Ladder() {
  const qc = useQueryClient()
  const ladder = useQuery({ queryKey: ['interviews', 'ladder'], queryFn: () => api.get<{ ladder: LadderSummary }>('/interviews/ladder') })
  const jump = useMutation({
    meta: { inline: true },
    mutationFn: ({ kind, rung }: { kind: LadderKind; rung: number }) => api.put<{ ladder: LadderSummary }>(`/interviews/ladder/${kind}`, { rung }),
    onSuccess: (r) => qc.setQueryData(['interviews', 'ladder'], r),
  })
  if (ladder.isLoading) return null
  // Said, not hidden: the rest of the page still works.
  if (ladder.error) return <ErrorBox error={ladder.error} onRetry={() => ladder.refetch()} />
  const l = ladder.data!.ladder
  return (
    <section aria-label="Interview ladder" className="space-y-3">
      <SectionHeader
        icon={TrendingUp}
        title="Your interview ladder"
        subtitle="Long questions are built up to: one section at a time with a guide, then a few together, then whole ones, and last whole ones timed with no help. Drills ask at your rung, for every application."
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {(['design', 'coding'] as const).map((kind) => {
          const k = l[kind]
          const toGo = k.rung === 1 && kind === 'design' ? null : k.up_after - k.good
          return (
            <Card key={kind} className="space-y-3 p-4">
              <div className="flex items-baseline justify-between gap-2">
                <p className="font-medium">{LADDER_NAMES[kind]}</p>
                <span className="font-mono text-xs text-muted">rung {k.rung} of 4</span>
              </div>
              <p className="text-sm">{k.name}</p>
              {kind === 'design' && k.rung === 1 && k.sections ? (
                <ul className="space-y-1 text-sm" aria-label="Sections">
                  {k.sections.map((s) => (
                    <li key={s.name} className={clsx('flex items-center gap-2', !s.good && 'text-muted')}>
                      {s.good ? <CheckCircle2 className="h-3.5 w-3.5 text-good" aria-label="done" /> : <CircleDashed className="h-3.5 w-3.5" aria-label="to do" />}
                      {s.name}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted">
                  {k.rung < 4 && toGo !== null
                    ? `${plural(Math.max(1, toGo), 'more good result')} in a row to move up; ${k.down_after} poor in a row moves you back.`
                    : 'The top rung: whole questions, timed, as in the interview.'}
                </p>
              )}
              {k.marks.length > 0 && (
                <p className="font-mono text-xs text-faint">
                  <span className="sr-only">Your latest results here, oldest first: </span>
                  {k.marks.map((m) => `${Math.round(m * 100)}%`).join(' · ')}
                </p>
              )}
              <Fold name={`rungs ${kind}`} className="text-sm">
                <summary className="cursor-pointer text-muted">Choose a rung</summary>
                <div className="mt-2 space-y-1">
                  {k.rungs.map((r) => (
                    <button
                      key={r.rung}
                      type="button"
                      disabled={r.rung === k.rung || jump.isPending}
                      onClick={() => jump.mutate({ kind, rung: r.rung })}
                      className={clsx('block w-full px-2 py-1 text-left hover:bg-surface-2 disabled:cursor-default', r.rung === k.rung && 'text-accent')}
                      aria-current={r.rung === k.rung ? 'step' : undefined}
                    >
                      {r.rung}. {r.name}
                    </button>
                  ))}
                </div>
              </Fold>
            </Card>
          )
        })}
      </div>
      {jump.error && <ErrorBox error={jump.error} />}
    </section>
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

/** A company and role (and the job description, if you have it), in a dialog: it opens its page once added. */
function NewApplication({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [typed, set, forget] = useDraft('new-application', () => ({ company: '', role: '', jd: '' }))
  const { company, role, jd } = typed
  const create = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<ApplicationSummary>('/interviews', { company, role, job_description: jd }),
    onSuccess: (a) => {
      forget()
      qc.invalidateQueries({ queryKey: ['interviews'] })
      navigate(`/interviews/${a.id}`)
    },
  })
  return (
    <Dialog label="Add an application" onClose={onClose} className="max-w-2xl p-6">
      <SectionHeader icon={Plus} title="Add an application" subtitle="A company and role; paste the job description if you have it." />
      <form
        className="mt-4 space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (company.trim() && role.trim()) create.mutate()
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <input aria-label="Company" placeholder="Company" value={company} onChange={(e) => set({ ...typed, company: e.target.value })} className="field px-3 py-2 text-sm" />
          <input aria-label="Role" placeholder="Role, e.g. Backend Engineer" value={role} onChange={(e) => set({ ...typed, role: e.target.value })} className="field px-3 py-2 text-sm" />
        </div>
        <textarea
          aria-label="Job description"
          placeholder="Job description (optional)"
          value={jd}
          onChange={(e) => set({ ...typed, jd: e.target.value })}
          rows={5}
          className="field w-full px-3 py-2 text-sm"
          {...AS_TYPED}
        />
        {create.error && <ErrorBox error={create.error} />}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              forget()
              onClose()
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!company.trim() || !role.trim()} loading={create.isPending}>
            Add application
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function CV({ hasCv }: { hasCv: boolean }) {
  const qc = useQueryClient()
  const cv = useQuery({ queryKey: ['interviews', 'cv'], queryFn: () => api.get<{ text: string; updated_at: string | null }>('/interviews/cv') })
  const [text, setText] = useDraft<string | null>('cv', () => null) // changed, not saved yet
  const value = text ?? cv.data?.text ?? ''
  const save = useMutation({
    mutationFn: () => api.put<{ text: string; updated_at: string | null }>('/interviews/cv', { text: value }),
    onSuccess: (saved) => {
      qc.setQueryData(['interviews', 'cv'], saved)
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
      {/* Not an empty box: saving it would replace the CV that's there. */}
      {cv.error ? (
        <div className="mt-4"><ErrorBox error={cv.error} onRetry={() => cv.refetch()} /></div>
      ) : (
      <>
      <textarea
        aria-label="CV"
        // Until the saved CV is here, or while this one is going: what you typed meanwhile would be replaced.
        disabled={cv.isLoading || save.isPending}
        value={value}
        onChange={(e) => setText(e.target.value)}
        rows={8}
        className="field mt-4 w-full px-3 py-2 text-sm"
        placeholder="Your CV as text"
        {...AS_TYPED}
      />
      <div className="mt-3 flex items-center gap-3">
        <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={() => save.mutate()} disabled={text === null} loading={save.isPending}>
          Save CV
        </Button>
        {text !== null && <span className="shrink-0 text-xs text-muted">Not saved yet</span>}
        <span className="text-xs text-faint">Kept on your computer's side of the app, never shown on the phone.</span>
      </div>
      </>
      )}
    </Card>
  )
}

function Exclusions({ exclusions }: { exclusions: Exclusion[] }) {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const name = (id: string) => graph.data?.topics.find((t) => t.id === id)?.name
  const [label, setLabel] = useState('')
  const confirm = useTwoStep()
  const save = useSave({
    key: ['interviews'],
    send: (next: Exclusion[]) => api.put<{ exclusions: Exclusion[] }>('/interviews/exclusions', { exclusions: next }),
    shown: (d: InterviewsList, next) => ({ ...d, exclusions: next }),
    saved: (d, answer) => ({ ...d, ...answer }),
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
              {e.topic_ids.some(name) && <p className="text-xs text-faint">{e.topic_ids.map(name).filter(Boolean).join(', ')}</p>}
            </div>
            <Tip text={confirm.armed === e.label ? 'Click again to remove' : 'Remove (two clicks)'} focusable={false}>
              <button
                type="button"
                aria-label={confirm.armed === e.label ? `Click again to remove ${e.label}` : `Remove ${e.label}`}
                aria-pressed={confirm.armed === e.label}
                className={clsx('p-1', confirm.armed === e.label ? clsx('text-bad', ARMED) : 'text-faint hover:text-text')}
                onClick={() => confirm.press(e.label, () => save.mutate(exclusions.filter((_, j) => j !== i)))}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </Tip>
          </li>
        ))}
      </ul>
      <form
        className="mt-4 flex gap-2"
        onSubmit={(ev) => {
          ev.preventDefault()
          if (!label.trim()) return
          // Cleared once it's saved: a failed save leaves what you typed.
          save.mutate([...exclusions, { label: label.trim(), topic_ids: [], unless: '' }], { onSuccess: () => setLabel('') })
        }}
      >
        <input aria-label="New exclusion" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Add, e.g. Regex syntax" className="field flex-1 px-3 py-2 text-sm" />
        <Button size="sm" type="submit" disabled={!label.trim()}>
          Add
        </Button>
      </form>
      {save.error && <ErrorBox error={save.error} />}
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
