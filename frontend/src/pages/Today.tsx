import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { ArrowRight, Code2, FastForward, Flame, FolderKanban, Play, Puzzle, RotateCcw, Target, TrendingUp } from 'lucide-react'
import { Link, Navigate, useNavigate } from 'react-router'
import { api, type CatchupPlan, type GraphData, type ProgressData, type Today } from '../api'
import { Markdown } from '../components/Markdown'
import { SessionReadiness } from '../components/Preparation'
import { ARMED, Badge, Button, Card, ErrorBox, LevelDots, Loading, PageHeader, ProgressBar, useTwoStep } from '../components/ui'

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

// Session lengths (engine/session.py SESSION_LENGTHS); null is the full session.
const LENGTHS: { minutes: number | null; label: string; hint: string }[] = [
  { minutes: 15, label: '15 min', hint: 'Minimum day: due reviews and one coding question. Keeps the habit on a low-energy day.' },
  { minutes: 30, label: '30 min', hint: 'Some reviews, one new topic and the start of the coding block.' },
  { minutes: 45, label: '45 min', hint: 'Reviews, a new topic and more of the coding block.' },
  { minutes: null, label: 'Full', hint: 'Everything due: all reviews, new topics, the coding block and any build task.' },
]
const LENGTH_KEY = 'tutor.sessionMinutes'

function savedLength(): number | null {
  try {
    const v = localStorage.getItem(LENGTH_KEY)
    return v === null || v === 'full' ? null : Number(v) || null
  } catch {
    return null
  }
}

function LengthPicker({ minutes, onChoose }: { minutes: number | null; onChoose: (m: number | null) => void }) {
  return (
    <div role="radiogroup" aria-label="Session length" className="inline-flex rounded-lg border border-border p-0.5">
      {LENGTHS.map((l) => (
        <button
          key={l.label}
          role="radio"
          aria-checked={minutes === l.minutes}
          onClick={() => onChoose(l.minutes)}
          className={`rounded-md px-3 py-1.5 text-sm ${minutes === l.minutes ? 'bg-accent text-accent-fg' : 'text-muted hover:text-text'}`}
        >
          {l.label}
        </button>
      ))}
    </div>
  )
}

export function TodayPage() {
  const navigate = useNavigate()
  const [minutes, setMinutes] = useState<number | null>(savedLength)
  const chooseLength = (m: number | null) => {
    setMinutes(m)
    try {
      localStorage.setItem(LENGTH_KEY, m === null ? 'full' : String(m))
    } catch {
      // remembered for this visit only
    }
  }
  const today = useQuery({ queryKey: ['today'], queryFn: () => api.get<Today>('/today') })
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const waiting = useQuery({
    queryKey: ['catchups', 'pending'],
    queryFn: () => api.get<(CatchupPlan & { concepts: string[] })[]>('/catchups?status=pending'),
  })
  const progress = useQuery({ queryKey: ['progress'], queryFn: () => api.get<ProgressData>('/progress') })
  const week = progress.data?.hero.this_week
  const startOver = useTwoStep() // a new session ends the open one, so it takes two clicks
  const start = useMutation({
    mutationFn: () => api.post<{ session_id: number }>('/sessions/daily', { minutes }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const endOpen = useMutation({
    mutationFn: (id: number) => api.post(`/sessions/${id}/end`),
    onSuccess: () => today.refetch(),
  })
  const focus = useMutation({
    mutationFn: (topic_id: string) => api.post<{ session_id: number }>('/sessions/focus', { topic_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  // Already know it? Two harder questions at its target depth; both right skips its lessons.
  const testOut = useMutation({
    mutationFn: (topic_id: string) => api.post<{ session_id: number }>('/sessions/testout', { topic_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const startPath = useMutation({
    mutationFn: (key: string) => api.post(`/projects/path/${key}/start`),
    onSuccess: () => today.refetch(),
  })
  const diagnose = useMutation({
    mutationFn: (track_id: string) => api.post<{ session_id: number }>('/sessions/diagnostic', { track_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })

  if (today.isLoading) return <Loading />
  if (today.error) return <div className="p-8"><ErrorBox error={today.error} onRetry={() => today.refetch()} /></div>
  const t = today.data!
  if (!t.onboarded) return <Navigate to="/welcome" replace />

  // A track's diagnostic is worth running once some of its topics are reachable.
  const reachable = new Set(graph.data?.topics.filter((x) => x.state !== 'locked').map((x) => x.track_id))
  const diagnosable = t.tracks.filter((tr) => !t.diagnosed_tracks.includes(tr.id) && reachable.has(tr.id))

  const targetFrac = t.weekly_target_minutes ? t.minutes_this_week / t.weekly_target_minutes : 0
  const lengthHint = LENGTHS.find((l) => l.minutes === minutes)?.hint

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <PageHeader
        title={greeting()}
        subtitle={
          <span className="inline-flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <Flame className="h-4 w-4 text-warn" /> {t.streak}-day streak
            </span>
            {/* This week's levels, not "2 of 213 topics": a number that moves when you study. */}
            {week && (
              <>
                <span>·</span>
                <Link to="/progress" className="inline-flex items-center gap-1 hover:text-accent">
                  <TrendingUp className="h-4 w-4" /> {week.learned} {week.learned === 1 ? 'level' : 'levels'} learned this
                  week
                </Link>
                <span>·</span>
                <span>{week.days} of 7 days studied</span>
              </>
            )}
          </span>
        }
      />

      {!t.api_key && (
        <div className="mb-6 rounded-lg border border-warn/40 bg-warn-soft p-4 text-sm text-warn">
          Add your Anthropic API key to start learning. <Link to="/settings" className="underline">Settings →</Link>
        </div>
      )}

      {!!waiting.data?.length && (
        <div className="mb-6 flex items-start gap-3 rounded-lg border border-accent/30 bg-accent-soft/40 p-4 text-sm">
          <Puzzle className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
          <div>
            <p className="font-medium">
              Catch-up waiting: {waiting.data[0].concepts.join(', ') || 'a few new ideas'}
            </p>
            <p className="text-muted">
              So you can answer “{waiting.data[0].gist}”. It starts your next session (~{waiting.data[0].minutes} min).
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          {t.open_session ? (
            <>
              <h2 className="text-lg font-semibold">Pick up where you left off</h2>
              <p className="mt-1 text-sm text-muted">
                Your {t.open_session.kind} session: step {t.open_session.done + 1} of ~{t.open_session.total}
                {t.open_session.minutes_left > 0 && `, about ${t.open_session.minutes_left} min left`}.
              </p>
              <ProgressBar
                className="mt-3"
                value={t.open_session.total ? t.open_session.done / t.open_session.total : 0}
              />
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <Button variant="primary" size="lg" onClick={() => navigate(`/session/${t.open_session!.id}`)}>
                  <Play className="h-4 w-4" /> Resume
                </Button>
                <LengthPicker minutes={minutes} onChoose={chooseLength} />
                <Button
                  size="lg"
                  onClick={() => startOver.press('new', () => start.mutate())}
                  loading={start.isPending}
                  className={startOver.armed ? ARMED : undefined}
                  aria-pressed={startOver.armed === 'new'}
                  title="Ends the open session (its answers are kept) and plans a new one"
                >
                  {startOver.armed ? 'Click again: ends this one' : 'Start a new session'}
                </Button>
                <Button
                  size="lg"
                  variant="ghost"
                  onClick={() => endOpen.mutate(t.open_session!.id)}
                  loading={endOpen.isPending}
                  title="Finish it as it is: your answers are saved"
                >
                  End it
                </Button>
              </div>
              {lengthHint && <p className="mt-2 text-xs text-muted">{lengthHint}</p>}
              {endOpen.error && <div className="mt-3"><ErrorBox error={endOpen.error} /></div>}
              {start.error && <div className="mt-3"><ErrorBox error={start.error} /></div>}
              <SessionReadiness sessionId={t.open_session.id} />
            </>
          ) : (
            <>
              <h2 className="text-lg font-semibold">Today's session</h2>
              <ul className="mt-3 space-y-2 text-sm">
                <li className="flex items-center gap-2">
                  <RotateCcw className="h-4 w-4 text-muted" />
                  {t.due_reviews > 0 ? (
                    <span>
                      <strong>{t.due_reviews}</strong> reviews due, mixed across topics
                    </span>
                  ) : (
                    <span className="text-muted">No reviews due{t.due_tomorrow ? ` (${t.due_tomorrow} tomorrow)` : ''}</span>
                  )}
                </li>
                <li className="flex items-start gap-2">
                  <Target className="mt-0.5 h-4 w-4 text-muted" />
                  <span>
                    New: {t.frontier.slice(0, 3).map((f) => f.name).join(', ') || 'nothing on your frontier'}
                  </span>
                </li>
              </ul>
              <div className="mt-5 flex flex-wrap items-center gap-3">
                <LengthPicker minutes={minutes} onChoose={chooseLength} />
                <Button variant="primary" size="lg" onClick={() => start.mutate()} loading={start.isPending}>
                  <Play className="h-4 w-4" /> Start today's session
                </Button>
              </div>
              {lengthHint && <p className="mt-2 text-xs text-muted">{lengthHint}</p>}
              <SessionReadiness sessionId={null} />
              {start.error && <div className="mt-3"><ErrorBox error={start.error} /></div>}
            </>
          )}
          <div className="mt-6">
            <div className="mb-1 flex justify-between text-xs text-muted">
              <span>
                {t.minutes_this_week} min this week{t.minutes_today > 0 && ` (${t.minutes_today} today)`}
              </span>
              <span>weekly target {t.weekly_target_minutes} min</span>
            </div>
            <ProgressBar value={targetFrac} tone={targetFrac >= 1 ? 'good' : 'accent'} />
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-semibold">
                <Code2 className="h-4 w-4" /> LeetCode
              </h3>
              <Link to="/library?tab=leetcode" className="text-xs text-accent">All →</Link>
            </div>
            {t.leetcode_due > 0 && (
              <p className="mt-2 text-sm">
                <Badge tone="warn">{t.leetcode_due} to re-solve</Badge>
              </p>
            )}
            {t.leetcode_next.length ? (
              <ul className="mt-3 space-y-2 text-sm">
                {t.leetcode_next.map((p) => (
                  <li key={p.slug}>
                    <a href={p.url} target="_blank" rel="noreferrer" className="hover:text-accent">
                      {p.title}
                    </a>{' '}
                    <span className="text-xs text-muted">{p.difficulty}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-muted">Problems unlock once you can explain a pattern (e.g. hashing).</p>
            )}
          </Card>
          <Card>
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-semibold">
                <FolderKanban className="h-4 w-4" /> Project
              </h3>
              <Link to="/projects" className="text-xs text-accent">Open →</Link>
            </div>
            {t.project ? (
              <div className="mt-2 text-sm">
                <p>
                  <strong>{t.project.title}</strong>{' '}
                  <span className="text-xs text-muted">
                    {t.project.milestones_done} of {t.project.milestones_total} milestones
                  </span>
                </p>
                {t.project.next_milestone ? (
                  <>
                    <p className="mt-2 text-xs font-medium tracking-wide text-muted uppercase">This week's milestone</p>
                    <p className="font-medium">{t.project.next_milestone}</p>
                    {t.project.milestone_description && <p className="text-muted">{t.project.milestone_description}</p>}
                    {t.project.milestone_acceptance.length > 0 && (
                      <ul className="mt-1 list-disc pl-5 text-xs text-muted">
                        {t.project.milestone_acceptance.map((a) => (
                          <li key={a}>{a}</li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <p className="text-muted">All milestones done 🎉 Mark the project done on the Projects page.</p>
                )}
              </div>
            ) : t.path_next ? (
              <div className="mt-2 text-sm">
                <p>
                  <strong>{t.path_next.title}</strong>
                  {t.path_next.est_hours && <span className="text-xs text-muted"> · ~{t.path_next.est_hours}h</span>}
                </p>
                <Markdown className="prose-sm! mt-1 text-muted [&_p]:my-0">{t.path_next.pitch}</Markdown>
                <Button size="sm" className="mt-3" onClick={() => startPath.mutate(t.path_next!.key)} loading={startPath.isPending}>
                  Start it
                </Button>
                {startPath.error && <div className="mt-2"><ErrorBox error={startPath.error} /></div>}
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted">No active project. Get proposals matched to your frontier.</p>
            )}
          </Card>
        </div>
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-2">
        <section>
          <h2 className="mb-3 font-semibold">Your frontier</h2>
          <p className="mb-3 text-sm text-muted">Topics you're ready to learn now: all their prerequisites are in place.</p>
          <div className="space-y-2">
            {t.frontier.map((f) => (
              <div key={f.topic_id} className="flex items-center justify-between rounded-lg border border-border bg-surface px-4 py-3">
                <div className="min-w-0">
                  <Link to={`/topic/${f.topic_id}`} className="font-medium hover:text-accent">
                    {f.name}
                  </Link>
                  <p className="text-xs text-muted">
                    {f.track} · next: L{f.level} {f.in_progress && '· in progress'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <LevelDots edge={f.level - 1} target={f.target} />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => testOut.mutate(f.topic_id)}
                    loading={testOut.isPending && testOut.variables === f.topic_id}
                    className="whitespace-nowrap"
                    title={`Already know it? Two harder L${f.target} questions: get both right to skip ahead`}
                  >
                    <FastForward className="h-4 w-4" /> Test out
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="whitespace-nowrap"
                    onClick={() => focus.mutate(f.topic_id)}
                    loading={focus.isPending && focus.variables === f.topic_id}
                    title="A session on just this topic"
                  >
                    Study <ArrowRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
        <section>
          <h2 className="mb-3 font-semibold">Map what you already know</h2>
          <p className="mb-3 text-sm text-muted">
            A short adaptive diagnostic per track finds your edge, so you don't re-learn what you know. Tracks further
            along appear here once you can reach them.
          </p>
          <div className="flex flex-wrap gap-2">
            {diagnosable.map((tr) => (
              <Button key={tr.id} size="sm" onClick={() => diagnose.mutate(tr.id)} loading={diagnose.isPending && diagnose.variables === tr.id}>
                {tr.name}
              </Button>
            ))}
            {diagnosable.length === 0 && <p className="text-sm text-muted">Nothing to diagnose right now.</p>}
          </div>
        </section>
      </div>
    </div>
  )
}
