import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookPlus, Check, CheckCircle2, Compass, Hammer, KeyRound, Library, Radar, Repeat, Sparkles, Waypoints } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, type SettingsData, type StatusData, type SubjectsData } from '../api'
import { ApiKeyForm, ApiKeySteps } from '../components/ApiKeyForm'
import { Button, Card, ErrorBox, IconTile, PAGE_NARROW, PageHeader, SectionHeader, Segmented } from '../components/ui'
import { plural } from '../text'
import { AboutYouCard } from './Plan'

const METHOD_ICON = [Radar, Compass, Repeat, Waypoints, Hammer]

const METHOD = [
  ['Find your edge', 'Short adaptive diagnostics map what you already know, topic by topic and depth by depth.'],
  ['Learn at the frontier', 'You only get topics whose prerequisites you have: worked examples first, then practice.'],
  ['Retrieve, don\'t reread', 'Almost everything is a question. Reviews come back on a spaced schedule (FSRS), mixed across topics.'],
  ['Struggle productively', 'The tutor gives hints step by step, never the answer up front. Rating your confidence shows where you\'re overconfident.'],
  ['Build real things', 'Projects matched to your frontier, with scale-up challenges and code reviews.'],
]

/** What to say beside a starting track, and which way in suits most people. Software engineering's
 * three have their own advice; any other subject's starts say the general thing. */
const START_NOTES: Record<string, { recommended: Start; note: string }> = {
  maths: { recommended: 'diagnose', note: 'Studied maths before? A short diagnostic finds your level. New to it? Start from scratch.' },
  python: { recommended: 'scratch', note: 'New to programming? Start from the beginning; it moves fast when things are easy.' },
  tooling: { recommended: 'scratch', note: 'Terminal, Git, testing. Learned alongside Python.' },
}
const GENERAL_NOTE = 'Know some of it already? A short diagnostic finds your level. New to it? Start from the beginning.'

type Start = 'diagnose' | 'scratch'

/** Hours a week you mean to study, saved as `weekly_target_minutes`. */
const HOURS = [2, 4, 7, 10]

export function WelcomePage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  const subjects = useQuery({ queryKey: ['subjects'], queryFn: () => api.get<SubjectsData>('/subjects') })
  const chosen = (subjects.data?.subjects ?? []).filter((x) => x.active)
  const starts = chosen.flatMap((x) => x.starts.map((t) => ({ ...t, subject: x.name, ...(START_NOTES[t.id] ?? { recommended: 'scratch' as Start, note: GENERAL_NOTE }) })))
  const [picked, setPicked] = useState<Record<string, Start>>({})
  const choice = (id: string) => picked[id] ?? starts.find((t) => t.id === id)?.recommended ?? 'scratch'
  const pick = useMutation({
    meta: { inline: true },
    mutationFn: ({ id, active }: { id: string; active: boolean }) => api.put(`/subjects/${id}`, { active }),
    onSuccess: () => qc.invalidateQueries(),
  })
  const hours = useMutation({
    meta: { inline: true },
    mutationFn: (h: number) => api.put('/settings', { settings: { weekly_target_minutes: h * 60 } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  })
  const reload = useMutation({
    mutationFn: () => api.post<{ api_key: boolean }>('/settings/reload-key'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['status'] }),
  })
  const begin = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      // "Start from scratch" tracks are recorded now; the first diagnostic starts immediately and
      // any others stay listed on the Today page to take later.
      let firstDiagnostic: number | null = null
      for (const s of starts) {
        const scratch = choice(s.id) === 'scratch'
        if (!scratch && firstDiagnostic !== null) continue
        const r = await api.post<{ session_id: number; ended: boolean }>('/sessions/diagnostic', {
          track_id: s.id,
          from_scratch: scratch,
        })
        if (!scratch) firstDiagnostic = r.session_id
      }
      return firstDiagnostic
    },
    onSuccess: (sid) => {
      qc.invalidateQueries()
      navigate(sid ? `/session/${sid}` : '/')
    },
  })

  const hasKey = status.data?.api_key
  // "Build real things" is for subjects with projects; the rest of the method holds for any subject.
  const method = METHOD.filter((_, i) => i < 4 || chosen.some((x) => x.features.includes('projects')))
  const weekly = settings.data?.settings.weekly_target_minutes
  return (
    <div className={PAGE_NARROW}>
      <PageHeader
        icon={Sparkles}
        title="Welcome to your tutor"
        subtitle="A personal tutor that finds the edge of your understanding and moves it forward, in whatever you choose to learn. Here's how it works:"
      />
      <ol className="stagger grid gap-3 sm:grid-cols-2">
        {method.map(([title, body], i) => (
          <li
            key={title}
            style={{ '--i': i } as React.CSSProperties}
            className="flex gap-3 surface rounded-xl border border-border p-4 shadow-card last:sm:col-span-2"
          >
            <IconTile icon={METHOD_ICON[i]} />
            <p className="text-sm">
              <strong className="block">{title}</strong> <span className="text-muted">{body}</span>
            </p>
          </li>
        ))}
      </ol>

      <Card className="mt-8">
        <SectionHeader icon={KeyRound} title="1. Connect Claude" />
        {hasKey ? (
          <p className="mt-3 flex items-center gap-2 text-sm text-good">
            <CheckCircle2 className="h-4 w-4" /> API key found.
          </p>
        ) : (
          <div className="mt-3 space-y-4 text-sm">
            <p>The tutor writes your questions and lessons with Claude, so it needs an Anthropic API key:</p>
            <ApiKeySteps />
            <ApiKeyForm />
            <p className="text-xs text-muted">
              Added <code>ANTHROPIC_API_KEY</code> to the <code>.env</code> file yourself?{' '}
              <button type="button" className="underline" onClick={() => reload.mutate()}>
                Check again
              </button>
              {reload.data && !reload.data.api_key && <span className="text-bad"> Still not found.</span>}
            </p>
          </div>
        )}
      </Card>

      <Card className="mt-6">
        <SectionHeader
          icon={Library}
          title="2. What do you want to learn?"
          subtitle="Choose one or more. You can change this any time in Settings, and nothing you learn is lost when you switch a subject off."
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2" role="group" aria-label="Subjects to learn">
          {(subjects.data?.subjects ?? []).map((x) => {
            const last = x.active && chosen.length === 1
            return (
              <button
                key={x.id}
                type="button"
                aria-pressed={x.active}
                disabled={last || pick.isPending}
                onClick={() => pick.mutate({ id: x.id, active: !x.active })}
                className={clsx(
                  'flex items-start gap-3 border p-4 text-left transition-colors',
                  x.active ? 'border-accent bg-accent-soft' : 'border-border hover:bg-surface-2/60',
                  last && 'cursor-default',
                )}
              >
                <span
                  aria-hidden
                  className={clsx('mt-0.5 grid h-5 w-5 shrink-0 place-items-center border', x.active ? 'border-accent bg-accent text-bg' : 'border-border-strong')}
                >
                  {x.active && <Check className="h-3.5 w-3.5" />}
                </span>
                <span className="min-w-0">
                  <strong className="block text-sm">{x.name}</strong>
                  <span className="block text-xs text-muted">{x.description}</span>
                  <span className="mt-1 block font-mono text-label text-faint">{plural(x.topics, 'topic')}</span>
                </span>
              </button>
            )
          })}
          <Link
            to="/subjects/new?next=/welcome"
            className="flex items-start gap-3 border border-dashed border-border-strong p-4 text-left transition-colors hover:bg-surface-2/60"
          >
            <BookPlus className="mt-0.5 h-5 w-5 shrink-0 text-accent" aria-hidden />
            <span>
              <strong className="block text-sm">Something else</strong>
              <span className="block text-xs text-muted">Tell Claude what you'd like to learn and it drafts the subject for you to check.</span>
            </span>
          </Link>
        </div>
        {pick.error && <div className="mt-3"><ErrorBox error={pick.error} /></div>}
      </Card>

      {settings.data && (
        <div className="mt-6">
          <AboutYouCard
            title="3. About you"
            profile={settings.data.settings.learner_profile}
            strong={settings.data.settings.strong_tracks}
          />
        </div>
      )}

      <Card className="mt-6">
        <SectionHeader
          icon={Compass}
          title="4. Where to start"
          subtitle="Choose per track. Later tracks get their own diagnostic from the Today page once you can reach them."
        />
        <div className="mt-4 space-y-4">
          {starts.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-muted/50" aria-hidden />
                <div className="min-w-0">
                  <p className="font-medium">{s.name}{chosen.length > 1 && <span className="font-normal text-muted"> · {s.subject}</span>}</p>
                  <p className="text-xs text-muted">{s.note}</p>
                </div>
              </div>
              <Segmented
                size="sm"
                label={`How to start ${s.name}`}
                value={choice(s.id)}
                onChange={(c) => setPicked({ ...picked, [s.id]: c })}
                options={[
                  { value: 'diagnose', label: 'Take diagnostic' },
                  { value: 'scratch', label: 'Start from scratch' },
                ]}
              />
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div>
            <p className="font-medium">Time a week</p>
            <p className="text-xs text-muted">Sets your weekly goal. Studying more is always fine.</p>
          </div>
          <Segmented
            size="sm"
            label="Hours a week"
            value={weekly ?? 420}
            onChange={(m) => hours.mutate(m / 60)}
            options={HOURS.map((h) => ({ value: h * 60, label: `${h}h` }))}
          />
        </div>
        <Button variant="primary" size="lg" className="mt-6" onClick={() => begin.mutate()} loading={begin.isPending} disabled={!hasKey}>
          Start learning
        </Button>
        {!hasKey && <p className="mt-2 text-xs text-muted">Connect Claude first: questions are generated for you.</p>}
        <p className="mt-4 text-sm text-muted">
          Before you start:{' '}
          <Link to="/guide" className="text-accent underline">
            how to use it well
          </Link>
          , a three-minute read on getting the most from each session.
        </p>
        {(begin.error ?? hours.error) && <div className="mt-3"><ErrorBox error={begin.error ?? hours.error} /></div>}
      </Card>
    </div>
  )
}
