import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookPlus, Check, CheckCircle2, Compass, Hammer, KeyRound, Library, Radar, Repeat, Sparkles, Waypoints } from 'lucide-react'
import { useCallback, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, type SettingsData, type StatusData, type SubjectsData } from '../api'
import { ApiKeyForm, ApiKeySteps } from '../components/ApiKeyForm'
import { Button, Card, ErrorBox, IconTile, PAGE_NARROW, PageHeader, SectionHeader, Segmented } from '../components/ui'
import { clearDraft, inSubject } from '../drafts'
import { useCurrentSubject, useSubjectSwitch } from '../subject'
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
  'mth-proof': { recommended: 'scratch', note: 'Rarely taught before university, and everything else leans on it. Start here if you want to follow why as well as how.' },
  'mth-calculus': { recommended: 'diagnose', note: 'You’ll know some of this from A-level. A short diagnostic skips what you already have.' },
  'mth-linear': { recommended: 'scratch', note: 'New to vectors and matrices as more than arithmetic? Start from the beginning.' },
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
  // Each subject is its own space with its own welcome: the first one also connects Claude and
  // chooses subjects; any later one (the first visit after switching to it) is just about you for
  // it, your time for it and where to start.
  const { subject } = useCurrentSubject()
  const firstRun = !chosen.some((x) => x.onboarded)
  // The ready-made subjects as equals, by name: none is the default.
  const offered = [...(subjects.data?.subjects ?? [])].sort((a, b) => a.name.localeCompare(b.name))
  const starts = (subject?.starts ?? []).map((t) => ({ ...t, ...(START_NOTES[t.id] ?? { recommended: 'scratch' as Start, note: GENERAL_NOTE }) }))
  const [picked, setPicked] = useState<Record<string, Start>>({})
  const choice = (id: string) => picked[id] ?? starts.find((t) => t.id === id)?.recommended ?? 'scratch'
  const switches = useSubjectSwitch()
  const about = useRef<string | null>(null) // written, but not saved with its own button
  const onAbout = useCallback((unsaved: string | null) => {
    about.current = unsaved
  }, [])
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
      // First, since the questions written next are written with it in mind.
      if (about.current !== null) {
        await api.put('/settings', { settings: { learner_profile: about.current } })
        clearDraft(inSubject('about-you'))
        await qc.invalidateQueries({ queryKey: ['settings'] })
      }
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
  const showKey = firstRun || !hasKey
  // The steps shown are numbered in order.
  const n = (step: 'key' | 'subjects' | 'about' | 'start') =>
    [showKey && 'key', firstRun && 'subjects', 'about', 'start'].filter(Boolean).indexOf(step) + 1
  return (
    <div className={PAGE_NARROW}>
      <PageHeader
        icon={Sparkles}
        title={firstRun || !subject ? 'Welcome to your tutor' : `Welcome to ${subject.name}`}
        subtitle={
          firstRun || !subject
            ? "A personal tutor that finds the edge of your understanding and moves it forward, in whatever you choose to learn. Here's how it works:"
            : `${subject.name} is a space of its own: its own sessions, map, progress and plan. Tell the tutor about you for it, and where to start.`
        }
      />
      {firstRun && (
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
      )}

      {showKey && (
      <Card className="mt-8">
        <SectionHeader icon={KeyRound} title={`${n('key')}. Connect Claude`} />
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
      )}

      {firstRun && (
      <Card className="mt-6">
        <SectionHeader
          icon={Library}
          title={`${n('subjects')}. What do you want to learn?`}
          subtitle="Choose one or more, or have your own made. Each is a space of its own that you switch between at the top of the page; you start in the first you choose, and each welcomes you when you first open it. Change this any time in Settings: nothing you learn is lost when you switch a subject off."
        />
        <div className="mt-4 grid gap-3 sm:grid-cols-2" role="group" aria-label="Subjects to learn">
          {offered.map((x) => {
            const on = switches.isOn(x)
            return (
              <button
                key={x.id}
                type="button"
                aria-pressed={on}
                onClick={() => switches.set(x.id, !on)}
                className={clsx(
                  'flex items-start gap-3 border p-4 text-left transition-colors',
                  on ? 'border-accent bg-accent-soft' : 'border-border hover:bg-surface-2/60',
                )}
              >
                <span
                  aria-hidden
                  className={clsx('mt-0.5 grid h-5 w-5 shrink-0 place-items-center border', on ? 'border-accent bg-accent text-bg' : 'border-border-strong')}
                >
                  {on && <Check className="h-3.5 w-3.5" />}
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
        {switches.error && <div className="mt-3"><ErrorBox error={switches.error} /></div>}
      </Card>
      )}

      {settings.data && subject && (
        <div className="mt-6">
          <AboutYouCard
            key={subject.id}
            title={`${n('about')}. About you${!firstRun ? ` for ${subject.name}` : ''}`}
            onEdit={onAbout}
          />
        </div>
      )}

      {subject && (
      <Card className="mt-6">
        <SectionHeader
          icon={Compass}
          title={`${n('start')}. Where to start${chosen.length > 1 ? ` in ${subject.name}` : ''}`}
          subtitle="Choose per track: these come first in your sessions. A diagnostic you skip stays on the Today page, and later tracks get theirs there once you can reach them."
        />
        <div className="mt-4 space-y-4">
          {starts.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-muted/50" aria-hidden />
                <div className="min-w-0">
                  <p className="font-medium">{s.name}</p>
                  <p className="text-xs text-muted">{s.note}</p>
                  {!!s.opens_after?.length && (
                    <p className="mt-1 text-xs text-muted">Opens once you've learned {s.opens_after.join(' and ')}: sessions teach that first.</p>
                  )}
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
      )}
    </div>
  )
}
