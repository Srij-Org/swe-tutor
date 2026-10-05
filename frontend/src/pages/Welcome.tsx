import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, KeyRound } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { api, type StatusData } from '../api'
import { Button, Card, ErrorBox } from '../components/ui'

const METHOD = [
  ['Find your edge', 'Short adaptive diagnostics map what you already know, topic by topic and depth by depth.'],
  ['Learn at the frontier', 'You only get topics whose prerequisites you have: worked examples first, then practice.'],
  ['Retrieve, don\'t reread', 'Almost everything is a question. Reviews come back on a spaced schedule (FSRS), mixed across topics.'],
  ['Struggle productively', 'The tutor gives hints step by step, never the answer up front. Rating your confidence shows where you\'re overconfident.'],
  ['Build real things', 'Projects matched to your frontier, with scale-up challenges and code reviews.'],
]

const STARTS: { id: string; name: string; recommended: 'diagnose' | 'scratch'; note: string }[] = [
  { id: 'maths', name: 'Maths for ML', recommended: 'diagnose', note: 'Your strength: the diagnostic should confirm it quickly.' },
  { id: 'python', name: 'Programming foundations (Python)', recommended: 'scratch', note: 'New to programming? Start from the beginning; it moves fast when things are easy.' },
  { id: 'tooling', name: 'Developer tooling', recommended: 'scratch', note: 'Terminal, Git, testing. Learned alongside Python.' },
]

export function WelcomePage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const [choices, setChoices] = useState<Record<string, 'diagnose' | 'scratch'>>(
    Object.fromEntries(STARTS.map((s) => [s.id, s.recommended])),
  )
  const reload = useMutation({
    mutationFn: () => api.post<{ api_key: boolean }>('/settings/reload-key'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['status'] }),
  })
  const begin = useMutation({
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
      <h1 className="text-3xl font-semibold tracking-tight">Welcome to your SWE tutor</h1>
      <p className="mt-2 text-muted">
        A personal tutor that finds the edge of your understanding and moves it forward, toward being a founding
        engineer at an AI startup. Here's how it works:
      </p>
      <ol className="mt-6 space-y-3">
        {METHOD.map(([title, body], i) => (
          <li key={title} className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent">
              {i + 1}
            </span>
            <p className="text-sm">
              <strong>{title}.</strong> <span className="text-muted">{body}</span>
            </p>
          </li>
        ))}
      </ol>

      <Card className="mt-8">
        <h2 className="flex items-center gap-2 font-semibold">
          <KeyRound className="h-4 w-4" /> 1. Connect Claude
        </h2>
        {hasKey ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-good">
            <CheckCircle2 className="h-4 w-4" /> API key found.
          </p>
        ) : (
          <div className="mt-2 space-y-3 text-sm">
            <p>
              Create an API key at{' '}
              <a className="text-accent underline" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">
                console.anthropic.com
              </a>{' '}
              (also set a monthly spend limit there), then add this line to <code>~/code/swe-tutor/.env</code>:
            </p>
            <pre className="rounded-lg bg-surface-2 p-3 font-mono text-xs">ANTHROPIC_API_KEY=sk-ant-...</pre>
            <Button size="sm" onClick={() => reload.mutate()} loading={reload.isPending}>
              I've added it
            </Button>
            {reload.data && !reload.data.api_key && <p className="text-bad">Still not found. Check the file name and line.</p>}
          </div>
        )}
      </Card>

      <Card className="mt-6">
        <h2 className="font-semibold">2. Where to start</h2>
        <p className="mt-1 text-sm text-muted">
          Choose per track. Later tracks get their own diagnostic from the Today page once you can reach them.
        </p>
        <div className="mt-4 space-y-4">
          {STARTS.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <div className="min-w-0">
                <p className="font-medium">{s.name}</p>
                <p className="text-xs text-muted">{s.note}</p>
              </div>
              <div className="flex rounded-lg border border-border p-0.5 text-sm">
                {(['diagnose', 'scratch'] as const).map((c) => (
                  <button
                    key={c}
                    onClick={() => setChoices({ ...choices, [s.id]: c })}
                    className={`rounded-md px-3 py-1.5 ${choices[s.id] === c ? 'bg-accent text-accent-fg' : 'text-muted'}`}
                  >
                    {c === 'diagnose' ? 'Take diagnostic' : 'Start from scratch'}
                  </button>
                ))}
              </div>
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
