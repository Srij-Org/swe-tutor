// One job application: its interview profile (rounds, format, focus topics, reported questions,
// the bar), skills the curriculum lacks, and drills. Profiles mostly come from imported files
// (docs/INTERVIEWS.md); edits here are kept when the file changes.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Archive, ArchiveRestore, Briefcase, Check, ExternalLink, Gauge, Globe, History, Lightbulb, ListChecks, MessageSquarePlus, Play, Plus, RotateCcw, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useAnchor } from '../anchor'
import { useTitle } from '../title'
import { api, CORRECT_SCORE, PARTLY_SCORE, ROUND_NAMES, type ApplicationDetail, type InterviewProfile, type InterviewRound } from '../api'
import { readDraft, useDraft } from '../drafts'
import { useBrainScene } from '../brain/stage'
import { Fold } from '../components/Fold'
import { JobNote } from '../components/JobNote'
import { INLINE, Markdown } from '../components/Markdown'
import { useStartDrill } from '../components/today/DrillCard'
import { AS_TYPED, Badge, Button, Card, ErrorBox, LevelDots, Loading, PAGE, PageError, PageHeader, ProgressBar, SectionHeader, SureButton, Toggle } from '../components/ui'
import { useJob } from '../jobs'
import { localDay, oneLine, plural } from '../text'

const PROVENANCE_SOURCE: Record<ApplicationDetail['source'], string> = {
  imported: 'Profile imported from a file',
  researched: 'Profile researched in the app',
  manual: 'Added here',
}

export function ApplicationPage() {
  const { id } = useParams()
  const qc = useQueryClient()
  const app = useQuery({ queryKey: ['interview', id], queryFn: () => api.get<ApplicationDetail>(`/interviews/${id}`) })
  useTitle(app.data?.company)
  const patch = useMutation({
    meta: { inline: true },
    mutationFn: (body: Record<string, unknown>) => api.patch<ApplicationDetail>(`/interviews/${id}`, body),
    onSuccess: (a) => {
      qc.setQueryData(['interview', id], a)
      qc.invalidateQueries({ queryKey: ['interviews'] })
    },
  })
  const drill = useStartDrill()
  const navigate = useNavigate()
  useLightTopics(app.data?.focus.map((f) => f.topic_id) ?? [])
  if (app.isLoading) return <Loading />
  if (app.error) return <PageError error={app.error} onRetry={() => app.refetch()} />
  const a = app.data!
  const archived = a.status === 'archived'
  return (
    <div className={PAGE}>
      <PageHeader
        icon={Briefcase}
        title={a.company}
        subtitle={`${a.role} · ${PROVENANCE_SOURCE[a.source]}`}
        actions={
          <>
          {a.open_session_id ? (
            <Button variant="primary" onClick={() => navigate(`/session/${a.open_session_id}`)}>
              <Play className="h-4 w-4" /> Resume drill
            </Button>
          ) : (
            a.reviewed &&
            !archived && (
              <Button variant="primary" onClick={() => drill.mutate(a.id)} loading={drill.isPending}>
                <Play className="h-4 w-4" /> Start drill
              </Button>
            )
          )}
          <Button
            variant="ghost"
            onClick={() => patch.mutate({ status: archived ? 'active' : 'archived' })}
            loading={patch.isPending && patch.variables?.status !== undefined}
          >
            {archived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
            {archived ? 'Make active' : 'Archive'}
          </Button>
          </>
        }
      />
      {patch.error && <ErrorBox error={patch.error} />}
      {drill.error && <ErrorBox error={drill.error} />}
      {(patch.data?.warnings ?? []).length > 0 && (
        <Card className="mb-6 p-4 text-sm">
          <p className="font-medium">Left out of the profile</p>
          <ul className="mt-1 list-disc pl-5 text-muted">
            {patch.data!.warnings!.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Card>
      )}
      {!a.reviewed && !archived && (
        <Card className="mb-6 flex flex-wrap items-center justify-between gap-3 p-4">
          <p className="text-sm">
            Check the profile below. Once it looks right, drills can start and your daily learning leans toward it.
          </p>
          <Button variant="primary" onClick={() => patch.mutate({ reviewed: true })}>
            <Check className="h-4 w-4" /> Looks right
          </Button>
        </Card>
      )}
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {a.reviewed && <Readiness a={a} />}
          <ProfileEditor a={a} onSave={(profile, saved) => patch.mutate({ profile }, { onSuccess: saved })} saving={patch.isPending} />
          <Recent a={a} />
          <Reported a={a} />
          <Debrief a={a} />
        </div>
        <div className="space-y-6">
          <Focus a={a} />
          <Proposals a={a} />
          <Research a={a} />
          {a.job_description.trim() && (
            <Card className="p-5">
              <Fold name="posting">
                <summary className="cursor-pointer font-medium">Job description</summary>
                <p className="mt-3 whitespace-pre-wrap text-sm text-muted">{a.job_description}</p>
              </Fold>
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}

function ProfileEditor({ a, onSave, saving }: { a: ApplicationDetail; onSave: (p: InterviewProfile, saved: () => void) => void; saving: boolean }) {
  // Edits are kept if you leave before saving (drafts.ts), and until the save has gone through.
  const [draft, setDraft] = useDraft<InterviewProfile | null>(`profile:${a.id}`, () => null)
  const p = draft ?? a.profile
  const rounds = p.rounds ?? []
  const set = (next: InterviewProfile) => setDraft(next)
  const setRound = (i: number, change: Partial<(typeof rounds)[number]>) =>
    set({ ...p, rounds: rounds.map((r, j) => (j === i ? { ...r, ...change } : r)) })
  return (
    <Card className="p-5">
      <SectionHeader
        icon={ListChecks}
        title="Interview profile"
        subtitle={a.edited_in_app ? 'Edited here: a changed import file won\'t overwrite it.' : 'What these interviews look like now.'}
        action={
          draft && (
            <div className="flex gap-2">
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={saving}
                onClick={() => onSave(draft, () => setDraft(null))}
              >
                Save profile
              </Button>
            </div>
          )
        }
      />
      <textarea
        aria-label="Summary"
        className="field mt-4 w-full px-3 py-2 text-sm"
        rows={3}
        value={p.summary ?? ''}
        placeholder="A line or two on the process"
        onChange={(e) => set({ ...p, summary: e.target.value })}
      />
      <label className="mt-3 flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={!!p.experience}
          onChange={(e) => set({ ...p, experience: e.target.checked })}
        />
        <span>
          This is my own past work, not an application
          <span className="block text-muted">Its questions also come up in your applications' drills, about one in five.</span>
        </span>
      </label>
      {rounds.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No rounds yet: import a profile file, or research it.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {rounds.map((r, i) => (
            <li key={`${r.type}-${i}`} className="border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {ROUND_NAMES[r.type]} {r.count > 1 && <span className="text-muted">× {r.count}</span>}
                  {r.ml && <Badge className="ml-2">ML/AI</Badge>}
                </p>
                <label className="flex items-center gap-2 text-sm text-muted">
                  <input
                    aria-label={`${ROUND_NAMES[r.type]} minutes`}
                    type="number"
                    min={5}
                    max={120}
                    value={r.minutes}
                    onChange={(e) => setRound(i, { minutes: Number(e.target.value) })}
                    className="field w-16 px-2 py-1 text-sm"
                  />
                  min
                </label>
              </div>
              {r.notes && <p className="mt-1 text-sm text-muted">{r.notes}</p>}
              {r.type === 'coding' && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Toggle
                    checked={r.format.can_run_code}
                    onChange={(v) => setRound(i, { format: { ...r.format, can_run_code: v } })}
                    label="Code can be run"
                    description={r.format.editor || undefined}
                  />
                  <Toggle
                    checked={r.format.ai_allowed}
                    onChange={(v) => setRound(i, { format: { ...r.format, ai_allowed: v } })}
                    label="AI assistant allowed"
                  />
                </div>
              )}
              <textarea
                aria-label={`${ROUND_NAMES[r.type]} bar`}
                className="field mt-2 w-full px-3 py-2 text-sm"
                rows={2}
                placeholder="The bar: what a strong answer shows"
                value={p.bar?.[r.type] ?? ''}
                onChange={(e) => set({ ...p, bar: { ...p.bar, [r.type]: e.target.value } })}
              />
            </li>
          ))}
        </ul>
      )}
      {(p.sources ?? []).length > 0 && (
        <Fold name="sources" className="mt-4 text-sm">
          <summary className="cursor-pointer text-muted">Sources ({p.sources!.length})</summary>
          <ul className="mt-2 space-y-1">
            {p.sources!.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent">
                  {s.title || s.url} <ExternalLink className="h-3 w-3" />
                </a>
                {s.accessed && <span className="ml-2 text-faint">{s.accessed}</span>}
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </Card>
  )
}

function Reported({ a }: { a: ApplicationDetail }) {
  const reported = a.profile.reported ?? []
  if (reported.length === 0) return null
  return (
    <Card className="p-5">
      <SectionHeader title="Reported questions" subtitle="What people who sat these interviews say they were asked." />
      <ul className="mt-4 space-y-2 text-sm">
        {reported.map((q) => (
          <li key={`${q.round}-${q.title}`} className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-xs text-faint">{ROUND_NAMES[q.round as InterviewRound]}</span>
            {q.url ? (
              <a href={q.url} target="_blank" rel="noreferrer" className="text-accent">
                {q.title}
              </a>
            ) : (
              <span>{q.title}</span>
            )}
            {(q.source_title || q.reported_on) && (
              <span className="text-faint">
                {q.source_url ? (
                  <a href={q.source_url} target="_blank" rel="noreferrer">
                    {q.source_title || 'source'}
                  </a>
                ) : (
                  q.source_title
                )}
                {q.reported_on && `, ${q.reported_on}`}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Focus({ a }: { a: ApplicationDetail }) {
  return (
    <Card className="p-5">
      <SectionHeader title="Focus topics" subtitle="While this is active, daily sessions take the way to these first." />
      {a.focus.length === 0 ? (
        <p className="mt-4 text-sm text-muted">None yet.</p>
      ) : (
        <ul className="mt-4 space-y-2">
          {a.focus.map((f) => (
            <li key={f.topic_id} className="text-sm">
              <div className="flex items-center justify-between gap-2">
                <Link to={`/topic/${f.topic_id}`} className="hover:text-accent">
                  {f.name}
                </Link>
                <LevelDots edge={f.edge} target={f.target} />
              </div>
              {f.why && <p className="text-xs text-faint">{f.why}</p>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function Proposals({ a }: { a: ApplicationDetail }) {
  const qc = useQueryClient()
  const open = (a.profile.proposals ?? []).filter((p) => !p.status || p.status === 'proposed')
  const decide = useMutation({
    meta: { inline: true },
    mutationFn: (body: { approve?: string[]; dismiss?: string[] }) =>
      api.post<ApplicationDetail & { added: string[] }>(`/interviews/${a.id}/proposals`, body),
    onSuccess: (next) => {
      qc.setQueryData(['interview', String(a.id)], next)
      qc.invalidateQueries({ queryKey: ['graph'] })
    },
  })
  if (open.length === 0) return null
  return (
    <Card className="p-5">
      <SectionHeader icon={Lightbulb} title="Missing from your curriculum" subtitle="Skills these interviews ask that no topic teaches yet." />
      <ul className="mt-4 space-y-3">
        {open.map((p) => (
          <li key={p.id} className="text-sm">
            <p className="font-medium">{p.name}</p>
            <p className="text-muted">{p.summary}</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" onClick={() => decide.mutate({ approve: [p.id] })} loading={decide.isPending}>
                <Check className="h-3.5 w-3.5" /> Add topic
              </Button>
              <SureButton size="sm" variant="ghost" aria-label={`Dismiss ${p.name}`} again="Dismiss for good?" onSure={() => decide.mutate({ dismiss: [p.id] })}>
                <X className="h-3.5 w-3.5" />
              </SureButton>
            </div>
          </li>
        ))}
      </ul>
      {decide.error && <ErrorBox error={decide.error} />}
    </Card>
  )
}

/** The application's topics lit on the brain behind the page (the rest dims) while it's open. */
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

function Readiness({ a }: { a: ApplicationDetail }) {
  const rounds = Object.entries(a.readiness) as [InterviewRound, NonNullable<ApplicationDetail['readiness'][InterviewRound]>][]
  if (rounds.length === 0) return null
  return (
    <Card className="p-5">
      <SectionHeader icon={Gauge} title="How ready you are" subtitle="Half your recent marks, half how deep the round's topics go. Compared with your own past, not a prediction." />
      <ul className="mt-4 space-y-3">
        {rounds.map(([rnd, r]) => (
          <li key={rnd} className="text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-medium">{ROUND_NAMES[rnd]}</span>
              <span className="font-mono">{r.score === null ? '–' : `${Math.round(r.score * 100)}%`}</span>
            </div>
            <ProgressBar className="mt-1.5" value={r.score ?? 0} />
            <p className="mt-1 text-xs text-faint">
              {r.answers ? plural(r.answers, 'recent answer') : 'Not drilled yet'} · marking {['', 'gentle', 'firmer', "at the role's bar"][r.stage]}
              {r.depth !== null && ` · topics ${Math.round(r.depth * 100)}% of the depth asked`}
            </p>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function Recent({ a }: { a: ApplicationDetail }) {
  if (a.history.length === 0 && a.due.length === 0) return null
  return (
    <Card className="p-5">
      <SectionHeader icon={History} title="Your drills" subtitle="Recent answers, and problems back to re-solve from scratch." />
      {a.due.length > 0 && (
        <div className="mt-4">
          <p className="eyebrow mb-2 flex items-center gap-1 text-muted">
            <RotateCcw className="h-3 w-3" /> {a.due.length} due to re-solve
          </p>
          <ul className="space-y-1 text-sm">
            {a.due.map((d) => (
              <li key={d.item_id} className="truncate text-muted">
                <Markdown className={clsx(INLINE, 'text-current! [&_strong]:text-current!')}>{oneLine(d.prompt)}</Markdown>
              </li>
            ))}
          </ul>
        </div>
      )}
      {a.history.length > 0 && (
        <ul className="mt-4 space-y-1.5 text-sm">
          {a.history.map((h) => (
            <li key={h.attempt_id} className="flex items-baseline gap-3">
              <span className="w-28 shrink-0 font-mono text-xs text-faint">{ROUND_NAMES[h.round]}</span>
              <span className="min-w-0 flex-1 truncate">
                <Markdown className={INLINE}>{oneLine(h.prompt)}</Markdown>
              </span>
              <Badge tone={h.score >= CORRECT_SCORE ? 'good' : h.score >= PARTLY_SCORE ? 'warn' : 'bad'}>{Math.round(h.score * 100)}%</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** After a real interview: what you were asked. It joins the reported questions and comes up first in drills. */
function Debrief({ a }: { a: ApplicationDetail }) {
  const qc = useQueryClient()
  const draft = `debrief:${a.id}`
  const blank = (): { heldOn: string; rows: { round: InterviewRound; text: string }[] } => ({ heldOn: localDay(), rows: [{ round: 'coding', text: '' }] })
  const [open, setOpen] = useState(() => readDraft(draft) !== undefined) // one you began is as you left it
  const [{ heldOn, rows }, set] = useDraft(draft, blank)
  const setRows = (next: typeof rows) => set({ heldOn, rows: next })
  const close = () => {
    set(blank())
    setOpen(false)
  }
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<ApplicationDetail>(`/interviews/${a.id}/debriefs`, { held_on: heldOn, questions: rows.filter((r) => r.text.trim()) }),
    onSuccess: (next) => {
      qc.setQueryData(['interview', String(a.id)], next)
      close()
    },
  })
  const rounds = (a.profile.rounds ?? []).map((r) => r.type)
  return (
    <Card className="p-5">
      <SectionHeader
        icon={MessageSquarePlus}
        title="Debrief a real interview"
        subtitle={a.debriefs.length ? `${a.debriefs.length} logged. What you're asked comes up first in your next drills.` : 'Had the interview? Log what you were asked: it comes up first in your next drills.'}
        action={
          !open && (
            <Button size="sm" onClick={() => setOpen(true)}>
              Add a debrief
            </Button>
          )
        }
      />
      {open && (
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault()
            if (rows.some((r) => r.text.trim())) save.mutate()
          }}
        >
          <label className="flex items-center gap-2 text-sm text-muted">
            Held on
            <input aria-label="Held on" type="date" value={heldOn} onChange={(e) => set({ heldOn: e.target.value, rows })} className="field px-2 py-1 text-sm" />
          </label>
          {rows.map((r, i) => (
            <div key={i} className="flex gap-2">
              <select
                aria-label={`Round of question ${i + 1}`}
                value={r.round}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, round: e.target.value as InterviewRound } : x)))}
                className="field px-2 py-1 text-sm"
              >
                {(rounds.length ? rounds : (['coding', 'design', 'knowledge'] as InterviewRound[])).map((t) => (
                  <option key={t} value={t}>
                    {ROUND_NAMES[t]}
                  </option>
                ))}
              </select>
              <textarea
                aria-label={`Question ${i + 1} you were asked`}
                value={r.text}
                rows={2}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                className="field flex-1 px-3 py-2 text-sm"
                placeholder="As you remember it"
                {...AS_TYPED}
              />
            </div>
          ))}
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" type="button" onClick={() => setRows([...rows, { round: rows[rows.length - 1].round, text: '' }])}>
              <Plus className="h-3.5 w-3.5" /> Another question
            </Button>
            <Button size="sm" variant="primary" type="submit" disabled={!rows.some((r) => r.text.trim())} loading={save.isPending}>
              Save debrief
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
          </div>
          {save.error && <ErrorBox error={save.error} />}
        </form>
      )}
      {a.debriefs.length > 0 && (
        <ul className="mt-4 space-y-1 text-sm">
          {a.debriefs.map((d, i) => (
            <li key={i}>
              <span className="font-mono text-xs text-faint">{d.held_on}</span>{' '}
              <span className="text-muted">{d.questions.map((q) => q.text).join(' · ')}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/** The optional in-app research: costs API credits, so it asks twice and says so. */
function Research({ a }: { a: ApplicationDetail }) {
  const [armed, setArmed] = useState(false)
  const run = useJob<{ warnings: string[] }>('interview_research', { about: a.id })
  const press = () => {
    setArmed(!armed)
    if (armed) run.start(`/interviews/${a.id}/research`)
  }
  const left = (run.news?.state === 'done' && run.result?.warnings) || [] // what it found and left out
  useAnchor('research')
  return (
    <Card id="research" className="p-5">
      <SectionHeader
        icon={Globe}
        title="Research on the web"
        subtitle={
          a.researched_at
            ? `Last researched ${new Date(a.researched_at).toLocaleDateString()}. Uses API credits.`
            : 'Claude searches for how they interview now and rewrites the profile. Uses API credits; imported profiles cost nothing.'
        }
      />
      <div className="mt-3 flex items-center gap-2">
        <Button size="sm" onClick={press} loading={run.running}>
          {armed ? 'Click again: replaces the profile' : a.researched_at ? 'Research again' : 'Research'}
        </Button>
        {armed && (
          <Button size="sm" variant="ghost" onClick={() => setArmed(false)}>
            Cancel
          </Button>
        )}
      </div>
      <JobNote of={run} className="mt-3" />
      {left.length > 0 && (
        <ul className="mt-3 list-disc pl-5 text-xs text-muted">
          {left.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </Card>
  )
}
