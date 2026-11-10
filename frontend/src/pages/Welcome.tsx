import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Compass, Hammer, KeyRound, Radar, Repeat, Sparkles, Waypoints } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { api, type SettingsData, type StatusData } from '../api'
import { ApiKeyForm, ApiKeySteps } from '../components/ApiKeyForm'
import { Button, Card, ErrorBox, IconTile, PageHeader, SectionHeader, Segmented, type Tone } from '../components/ui'
import { AboutYouCard } from './Settings'

const METHOD_LOOK: { icon: typeof Radar; tone: Tone }[] = [
  { icon: Radar, tone: 'violet' },
  { icon: Compass, tone: 'teal' },
  { icon: Repeat, tone: 'emerald' },
  { icon: Waypoints, tone: 'amber' },
  { icon: Hammer, tone: 'rose' },
]

const METHOD = [
  ['Find your edge', 'Short adaptive diagnostics map what you already know, topic by topic and depth by depth.'],
  ['Learn at the frontier', 'You only get topics whose prerequisites you have: worked examples first, then practice.'],
  ['Retrieve, don\'t reread', 'Almost everything is a question. Reviews come back on a spaced schedule (FSRS), mixed across topics.'],
  ['Struggle productively', 'The tutor gives hints step by step, never the answer up front. Rating your confidence shows where you\'re overconfident.'],
  ['Build real things', 'Projects matched to your frontier, with scale-up challenges and code reviews.'],
]

const STARTS: { id: string; name: string; recommended: 'diagnose' | 'scratch'; note: string }[] = [
  { id: 'maths', name: 'Maths for ML', recommended: 'diagnose', note: 'Studied maths before? A short diagnostic finds your level. New to it? Start from scratch.' },
  { id: 'python', name: 'Programming foundations (Python)', recommended: 'scratch', note: 'New to programming? Start from the beginning; it moves fast when things are easy.' },
  { id: 'tooling', name: 'Developer tooling', recommended: 'scratch', note: 'Terminal, Git, testing. Learned alongside Python.' },
]

export function WelcomePage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  const [choices, setChoices] = useState<Record<string, 'diagnose' | 'scratch'>>(
    Object.fromEntries(STARTS.map((s) => [s.id, s.recommended])),
  )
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
      for (const s of STARTS) {
        const scratch = choices[s.id] === 'scratch'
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
  return (
    <div className="mx-auto max-w-3xl px-6 py-10">
      <PageHeader
        icon={Sparkles}
        tone="indigo"
        title="Welcome to your SWE tutor"
        subtitle="A personal tutor that finds the edge of your understanding and moves it forward, toward being a better software engineer. Here's how it works:"
      />
      <ol className="stagger grid gap-3 sm:grid-cols-2">
        {METHOD.map(([title, body], i) => (
          <li
            key={title}
            style={{ '--i': i } as React.CSSProperties}
            className="flex gap-3 surface rounded-xl border border-border p-4 shadow-card last:sm:col-span-2"
          >
            <IconTile icon={METHOD_LOOK[i].icon} tone={METHOD_LOOK[i].tone} />
            <p className="text-sm">
              <strong className="block">{title}</strong> <span className="text-muted">{body}</span>
            </p>
          </li>
        ))}
      </ol>

      <Card className="mt-8">
        <SectionHeader icon={KeyRound} tone="indigo" title="1. Connect Claude" />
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

      {settings.data && (
        <div className="mt-6">
          <AboutYouCard
            title="2. About you"
            profile={settings.data.settings.learner_profile}
            strong={settings.data.settings.strong_tracks}
          />
        </div>
      )}

      <Card className="mt-6">
        <SectionHeader
          icon={Compass}
          tone="indigo"
          title="3. Where to start"
          subtitle="Choose per track. Later tracks get their own diagnostic from the Today page once you can reach them."
        />
        <div className="mt-4 space-y-4">
          {STARTS.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-muted/50" aria-hidden />
                <div className="min-w-0">
                  <p className="font-medium">{s.name}</p>
                  <p className="text-xs text-muted">{s.note}</p>
                </div>
              </div>
              <Segmented
                size="sm"
                label={`How to start ${s.name}`}
                value={choices[s.id]}
                onChange={(c) => setChoices({ ...choices, [s.id]: c })}
                options={[
                  { value: 'diagnose', label: 'Take diagnostic' },
                  { value: 'scratch', label: 'Start from scratch' },
                ]}
              />
            </div>
          ))}
        </div>
        <Button variant="primary" size="lg" className="mt-6" onClick={() => begin.mutate()} loading={begin.isPending} disabled={!hasKey}>
          Begin
        </Button>
        {!hasKey && <p className="mt-2 text-xs text-muted">Connect Claude first: questions are generated for you.</p>}
        {begin.error && <div className="mt-3"><ErrorBox error={begin.error} /></div>}
      </Card>
    </div>
  )
}
