import { useMutation, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { useEffect, useState } from 'react'
import { ArrowRight, ArrowUpRight, Code2, Crosshair, FastForward, FolderKanban, Puzzle, Radar, Target, TrendingUp } from 'lucide-react'
import { Link, Navigate, useNavigate } from 'react-router'
import { api, type BrainData, type CatchupPlan, type GraphData, type ProgressData, type Today } from '../api'
import { BrainRoom } from '../brain/BrainRoom'
import { Markdown } from '../components/Markdown'
import { useFeatures } from '../components/nav'
import { SessionReadiness, usePrepStatus, useWriteAhead } from '../components/Preparation'
import { soYouCan } from '../components/session/Catchup'
import { CodebaseCard } from '../components/today/CodebaseCard'
import { DrillCard } from '../components/today/DrillCard'
import { PaceLine } from '../components/today/PaceLine'
import { ParkedLine } from '../components/today/ParkedLine'
import { duration, goalText } from '../customSession'
import { about, LENGTH_KEY, savedLength } from '../sessionLength'
import { plural } from '../text'
import { ARMED, Badge, Button, Card, DecodeTitle, ErrorBox, Frame, HEAT_RAMP, HERO_TITLE, LevelDots, LinkButton, Loading, PageError, ProgressBar, ROW, ROW_ABOVE, ROW_LINK, SectionHeader, StreakFlame, Tip, useTwoStep } from '../components/ui'

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

function todayLabel() {
  return new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
}

// Session lengths (engine/session.py SESSION_LENGTHS); null is the full session.
// `coding`: the hint in a subject whose sessions have a coding block and build tasks (one with projects).
const LENGTHS: { minutes: number | null; label: string; hint: string; coding: string }[] = [
  {
    minutes: 15, label: '15 min',
    hint: "Minimum day: only what's due. New lessons need 30 minutes.",
    coding: "Minimum day: only what's due, and one coding question. New lessons need 30 minutes.",
  },
  {
    minutes: 30, label: '30 min',
    hint: 'One lesson with its practice, and your most urgent reviews.',
    coding: 'One lesson with its practice, your most urgent reviews and the start of the coding block.',
  },
  {
    minutes: 45, label: '45 min',
    hint: 'One lesson with its practice, and more of your reviews.',
    coding: 'One lesson with its practice, more of your reviews and more of the coding block.',
  },
  {
    minutes: null, label: 'Full',
    hint: 'Everything due: all reviews, and one or more lessons.',
    coding: 'Everything due: all reviews, one or more lessons, the coding block and any build task.',
  },
]
/** `quick`: something is due, which is all a 15-minute session is for. */
function LengthPicker({ minutes, quick, onChoose }: { minutes: number | null; quick: boolean; onChoose: (m: number | null) => void }) {
  return (
    <div role="radiogroup" aria-label="Session length" className="flex gap-1.5">
      {LENGTHS.filter((l) => quick || l.minutes !== 15).map((l) => (
        <button
          key={l.label}
          role="radio"
          aria-checked={minutes === l.minutes}
          onClick={() => onChoose(l.minutes)}
          className={clsx(
            'border px-3 py-1.5 font-mono text-xs transition-colors duration-150',
            minutes === l.minutes ? 'border-accent bg-accent-soft text-text' : 'border-border-strong text-muted hover:border-muted hover:text-text',
          )}
        >
          {l.minutes ? `${l.minutes} min` : 'Full'}
        </button>
      ))}
    </div>
  )
}

function isoDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** The week strip in words, up to today: "Monday 30 min, Tuesday no study, ...". */
function weekWords(monday: Date, now: Date, byDay: Map<string, number>, minutesToday: number): string {
  const days: string[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)
    const iso = isoDay(d)
    const isToday = iso === isoDay(now)
    if (d > now && !isToday) break
    const minutes = isToday ? Math.max(minutesToday, byDay.get(iso) ?? 0) : (byDay.get(iso) ?? 0)
    days.push(`${WEEKDAYS[i]} ${minutes ? `${minutes} min` : 'no study'}`)
  }
  return days.join(', ')
}

/** Monday to Sunday of this week: a cell for each day, warmer the longer you studied, today outlined. */
function WeekStrip({ days, minutesToday }: { days: { day: string; minutes: number }[]; minutesToday: number }) {
  const byDay = new Map(days.map((d) => [d.day, d.minutes]))
  const [now] = useState(() => new Date())
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
  return (
    <div className="grid flex-1 grid-cols-7 gap-1.5" role="img" aria-label={`Days studied this week: ${weekWords(monday, now, byDay, minutesToday)}`}>
      {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((letter, i) => {
        const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)
        const iso = isoDay(d)
        const isToday = iso === isoDay(now)
        const future = d > now && !isToday
        const minutes = isToday ? Math.max(minutesToday, byDay.get(iso) ?? 0) : (byDay.get(iso) ?? 0)
        return (
          <div key={i} className="flex flex-col items-center gap-1.5">
            <span
              className={clsx(
                'h-6 w-full border',
                future ? 'border-dashed border-border' : minutes > 0 ? 'border-transparent' : 'border-border',
                isToday && 'outline outline-1 outline-offset-2 outline-accent',
              )}
              style={minutes > 0 ? { background: `var(--heat-${Math.min(5, 2 + Math.floor(minutes / 15))})` } : undefined}
            />
            <span className={clsx('font-mono text-label', isToday ? 'text-accent' : 'text-faint')}>{letter}</span>
          </div>
        )
      })}
    </div>
  )
}

export function TodayPage() {
  const navigate = useNavigate()
  const [chosen, setMinutes] = useState<number | null>(savedLength)
  const chooseLength = (m: number | null) => {
    setMinutes(m)
    try {
      localStorage.setItem(LENGTH_KEY, m === null ? 'full' : String(m))
    } catch {
      // remembered for this visit only
    }
  }
  const shows = useFeatures()
  const today = useQuery({ queryKey: ['today'], queryFn: () => api.get<Today>('/today') })
  useWriteAhead(today)
  const plan = usePrepStatus(null, chosen, !!today.data?.onboarded && !today.data.open_session)
  const quick = !!today.data?.due_reviews || !!plan.data?.quick
  const minutes = chosen === 15 && !quick ? 30 : chosen // nothing due: there'd be nothing to ask
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const waiting = useQuery({
    queryKey: ['catchups', 'pending'],
    queryFn: () => api.get<(CatchupPlan & { concepts: string[] })[]>('/catchups?status=pending'),
  })
  const progress = useQuery({ queryKey: ['progress'], queryFn: () => api.get<ProgressData>('/progress') })
  const brain = useQuery({ queryKey: ['brain'], queryFn: () => api.get<BrainData>('/brain'), staleTime: 60_000 })
  const week = progress.data?.hero.this_week
  const startOver = useTwoStep() // a new session ends the open one, so it takes two clicks
  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>('/sessions/daily', { minutes }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const endOpen = useMutation({
    meta: { inline: true },
    mutationFn: (id: number) => api.post(`/sessions/${id}/end`),
    onSuccess: () => today.refetch(),
  })
  const focus = useMutation({
    meta: { inline: true },
    mutationFn: (topic_id: string) => api.post<{ session_id: number }>('/sessions/focus', { topic_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  // Already know it? Two harder questions at its target depth; both right skips its lessons.
  const testOut = useMutation({
    meta: { inline: true },
    mutationFn: (topic_id: string) => api.post<{ session_id: number }>('/sessions/testout', { topic_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const startPath = useMutation({
    meta: { inline: true },
    mutationFn: (key: string) => api.post(`/projects/path/${key}/start`),
    onSuccess: () => today.refetch(),
  })
  const diagnose = useMutation({
    meta: { inline: true },
    mutationFn: (track_id: string) => api.post<{ session_id: number }>('/sessions/diagnostic', { track_id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const open = today.data?.open_session
  // One session starts at a time: while one is on its way, the other ways to start one wait.
  const starting = start.isPending || focus.isPending || testOut.isPending || diagnose.isPending
  const topicError = focus.error ?? testOut.error
  const resume = () => open && navigate(`/session/${open.id}`)

  // Enter starts today's session (or resumes the open one) when nothing else has the keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      if (document.activeElement && document.activeElement !== document.body) return
      if (!today.data?.onboarded || starting) return
      e.preventDefault()
      if (open) navigate(`/session/${open.id}`)
      else if (today.data.api_key) start.mutate() // without a key there's nothing to start (the page says so)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, today.data?.onboarded, start, starting, navigate])

  if (today.isLoading) return <Loading shape="split" />
  if (today.error) return <PageError error={today.error} onRetry={() => today.refetch()} />
  const t = today.data!
  if (!t.onboarded) return <Navigate to="/welcome" replace />

  // A track's diagnostic is worth running once some of its topics are reachable.
  const reachable = new Set(graph.data?.topics.filter((x) => x.state !== 'locked').map((x) => x.track_id))
  const diagnosable = t.tracks.filter((tr) => !t.diagnosed_tracks.includes(tr.id) && reachable.has(tr.id))

  const [leetcode, projects] = [shows({ feature: 'leetcode' }), shows({ feature: 'projects' })]
  const lengthHint = LENGTHS.find((l) => l.minutes === minutes)?.[projects ? 'coding' : 'hint']
  const takes = !open && !plan.isPlaceholderData && plan.data?.minutes ? about(plan.data.minutes) : null
  const lengthNote = (
    <p className="mt-2 text-xs text-muted">
      {takes && <span className="text-text">{takes[0].toUpperCase() + takes.slice(1)}. </span>}
      {lengthHint}
      {!quick && (open || plan.data) && ' A 15-minute session is for reviews: it appears here when some are due.'}
    </p>
  )

  return (
    <div>
      {/* The first screen: the brain forward on the left (BrainStage draws it behind the page), the
          plan on the right. */}
      <section className="grid min-h-[calc(100dvh-3.5rem)] gap-8 px-6 py-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,31rem)] lg:px-10">
        <BrainRoom brain={brain.data} today={t}>
          <BrainCounter b={brain.data} ready={t.frontier.length} />
        </BrainRoom>
        <div className="flex flex-col justify-center gap-6">
          <header>
            <p className="eyebrow text-muted">{todayLabel()}</p>
            <h1 className={clsx('mt-2', HERO_TITLE)}>
              <DecodeTitle text={greeting()} />
            </h1>
            {week && (
              // One headline number: this week's levels, a number that moves when you study. The streak,
              // the week's minutes and its days are in the second layer.
              <Link to="/progress" className="mt-2 inline-flex items-center gap-1.5 text-sm text-muted hover:text-accent">
                <TrendingUp className="h-4 w-4" /> {plural(week.learned, 'level')} learned this week
              </Link>
            )}
          </header>

          {!t.api_key && (
            <div className="border border-warn/40 px-4 py-3 text-sm text-warn">
              Add your Anthropic API key to start learning. <Link to="/settings/claude" className="underline">Settings</Link>
            </div>
          )}

          {!!waiting.data?.length && (
            <div className="flex items-start gap-3 border border-accent/40 px-4 py-3 text-sm">
              <Puzzle className="mt-0.5 h-5 w-5 shrink-0 text-accent" />
              <div>
                <p className="font-medium">Catch-up waiting: {waiting.data[0].concepts.join(', ') || 'a few new ideas'}</p>
                <p className="text-muted">
                  {soYouCan(waiting.data[0])}. It starts your next session (~{waiting.data[0].minutes} min).
                </p>
              </div>
            </div>
          )}

          <Frame bracket="accent" className="heat-fill p-6">
            {t.open_session ? (
              <>
                <button type="button" onClick={resume} className="group flex w-full items-center justify-between gap-4 text-left">
                  <span className="font-display text-2xl font-medium">Resume session</span>
                  <ArrowUpRight className="h-7 w-7 shrink-0 text-accent transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </button>
                <p className="mt-2 text-sm text-muted">
                  Your {t.open_session.kind} session:{' '}
                  {t.open_session.goal ? goalText(t.open_session.goal) : `step ${t.open_session.done + 1} of ~${t.open_session.total}`}
                  {t.open_session.minutes_left > 0 && `, about ${duration(t.open_session.minutes_left)} left`}.
                </p>
                <ProgressBar className="mt-3" value={t.open_session.goal
                  ? (t.open_session.goal.total - t.open_session.goal.left) / t.open_session.goal.total
                  : t.open_session.total ? t.open_session.done / t.open_session.total : 0} label="Open session progress" />
                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <LengthPicker minutes={minutes} quick={quick} onChoose={chooseLength} />
                  <Button
                    size="sm"
                    onClick={() => startOver.press('new', () => start.mutate())}
                    loading={start.isPending}
                    className={startOver.armed ? ARMED : undefined}
                    aria-pressed={startOver.armed === 'new'}
                    tip="Ends the open session (its answers are kept) and plans a new one"
                  >
                    {startOver.armed ? 'Click again: ends this one' : 'Start a new one'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => endOpen.mutate(t.open_session!.id)}
                    loading={endOpen.isPending}
                    tip="Finish it as it is: your answers are saved"
                  >
                    End it
                  </Button>
                  <kbd className="ml-auto keys-only">enter</kbd>
                </div>
                {lengthNote}
                {endOpen.error && <div className="mt-3"><ErrorBox error={endOpen.error} /></div>}
                {start.error && <div className="mt-3"><ErrorBox error={start.error} /></div>}
                <SessionReadiness sessionId={t.open_session.id} />
              </>
            ) : (
              <>
                <Tip text={t.api_key ? undefined : 'Add your Anthropic API key in Settings first'} focusable={false} className="w-full">
                  <button
                    type="button"
                    onClick={() => start.mutate()}
                    disabled={start.isPending || !t.api_key}
                    className="group flex w-full items-center justify-between gap-4 text-left disabled:opacity-60"
                  >
                    <span className="font-display text-2xl font-medium">{start.isPending ? 'Planning…' : 'Start session'}</span>
                    <ArrowUpRight className="h-7 w-7 shrink-0 text-accent transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </button>
                </Tip>
                <p className="mt-2 text-sm text-muted">
                  {t.due_reviews > 0
                    ? `${plural(t.due_reviews, 'review')} due, mixed across topics.`
                    : `No reviews due${t.due_tomorrow ? ` (${t.due_tomorrow} tomorrow)` : ''}.`}{' '}
                  Next: {t.frontier.slice(0, 3).map((f) => f.name).join(', ') || 'nothing on your frontier'}.
                </p>
                <div className="mt-5 flex items-center gap-2">
                  <LengthPicker minutes={minutes} quick={quick} onChoose={chooseLength} />
                  <kbd className="ml-auto keys-only">enter</kbd>
                </div>
                {lengthNote}
                <SessionReadiness sessionId={null} minutes={chosen} />
                {start.error && <div className="mt-3"><ErrorBox error={start.error} /></div>}
              </>
            )}
          </Frame>
          {/* More on one area: its prerequisites first, then as deep as it goes (pages/Study.tsx). */}
          <Link to="/study" className="-mt-3 inline-flex items-center gap-1.5 self-start text-sm text-muted hover:text-accent">
            <Crosshair className="h-4 w-4" /> Study something specific
          </Link>

          <DrillCard cards={t.interviews ?? []} />
          <CodebaseCard codebases={t.codebases ?? []} />

          <section>
            <div className="mb-3 flex items-baseline justify-between gap-4">
              <h2 className="font-medium">Your frontier</h2>
              <span className="eyebrow text-muted">ready to learn now</span>
            </div>
            {t.pace && <PaceLine pace={t.pace} resting={t.resting ?? []} wip={t.wip} />}
            <ParkedLine parked={t.parked ?? []} />
            {topicError && <div className="mb-3"><ErrorBox error={topicError} /></div>}
            {t.frontier.length ? (
              <Frame className="!p-0">
                <ul>
                  {t.frontier.map((f) => (
                    <li key={f.topic_id} className={clsx(ROW, 'flex items-center justify-between gap-3 border-t border-border px-4 py-3 first:border-t-0')}>
                      <div className="min-w-0">
                        <Link to={`/topic/${f.topic_id}`} className={ROW_LINK}>
                          {f.name}
                        </Link>
                        <p className="font-mono text-xs text-muted">
                          {f.track.toLowerCase()} · level {f.level}
                          {f.in_progress && ' · in progress'}{' '}
                          {f.toward_goal && (
                            <Badge tone="accent" className="px-1.5 py-0 align-middle">
                              <Target className="h-3 w-3" /> goal
                            </Badge>
                          )}
                        </p>
                      </div>
                      <div className={clsx(ROW_ABOVE, 'flex shrink-0 items-center gap-1.5')}>
                        <LevelDots edge={f.level - 1} target={f.target} />
                        {f.testout_level && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => testOut.mutate(f.topic_id)}
                            disabled={starting}
                            loading={testOut.isPending && testOut.variables === f.topic_id}
                            className="whitespace-nowrap"
                            tip={`Already know it? Two harder level ${f.testout_level} questions: get both right to skip ahead`}
                          >
                            <FastForward className="h-4 w-4" /> Test out
                          </Button>
                        )}
                        <Button
                          size="sm"
                          className="whitespace-nowrap"
                          onClick={() => focus.mutate(f.topic_id)}
                          disabled={starting}
                          loading={focus.isPending && focus.variables === f.topic_id}
                          tip="A session on just this topic"
                        >
                          Study <ArrowRight className="h-4 w-4" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </Frame>
            ) : (
              <p className="text-sm text-muted">
                Nothing new is ready to learn right now: reviews keep what you know.{' '}
                <Link to="/map" className="text-accent underline">
                  See what's next on the map
                </Link>
              </p>
            )}
          </section>
        </div>
      </section>

      {/* The second layer: the rest of the day, as the brain draws back. */}
      <section className="mx-auto grid max-w-6xl gap-6 px-6 pb-16 lg:grid-cols-3 lg:px-10">
        <Card className="lg:col-span-3">
          <div className="flex flex-wrap items-end justify-between gap-6">
            <WeekStrip days={progress.data?.daily_minutes ?? []} minutesToday={t.minutes_today} />
            <div className="text-right">
              {/* The streak only once there is one: "0 days" reads as a scolding, not a fact. */}
              {t.streak > 0 && (
                <p className="mb-2 flex items-center justify-end gap-1.5 font-mono text-xs text-muted">
                  <StreakFlame lit={t.minutes_today > 0} className="h-4 w-4" />
                  {plural(t.streak, 'day')} in a row
                </p>
              )}
              <p className="eyebrow text-muted">this week</p>
              <p className="font-display text-xl font-medium tabular-nums">
                {t.minutes_this_week} <span className="font-mono text-xs font-normal text-faint">of {t.weekly_target_minutes} min</span>
              </p>
              {t.minutes_today > 0 && <p className="font-mono text-xs text-muted">{t.minutes_today} min today</p>}
            </div>
          </div>
        </Card>

        {leetcode && (
        <Card>
          <SectionHeader
            as="h3"
            icon={Code2}
            title="LeetCode"
            action={<Link to="/practice/leetcode" className="text-xs text-accent hover:underline">All problems</Link>}
          />
          {t.leetcode_due > 0 && (
            <p className="mt-2 text-sm">
              <Badge tone="warn">{t.leetcode_due} to re-solve</Badge>
            </p>
          )}
          {t.leetcode_next.length ? (
            <ul className="mt-3 space-y-1 text-sm">
              {t.leetcode_next.map((p) => (
                <li key={p.slug}>
                  <a
                    href={p.url}
                    target="_blank"
                    rel="noreferrer"
                    className="-mx-2 flex items-center justify-between gap-2 px-2 py-1 transition-colors hover:bg-surface hover:text-accent"
                  >
                    <span className="truncate">{p.title}</span>
                    <Badge>{p.difficulty}</Badge>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">Problems unlock once you can explain a pattern (e.g. hashing).</p>
          )}
        </Card>
        )}

        {projects && (
        <Card>
          <SectionHeader
            as="h3"
            icon={FolderKanban}
            title="Project"
            action={<Link to="/practice/projects" className="text-xs text-accent hover:underline">All projects</Link>}
          />
          {t.project ? (
            <div className="mt-2 text-sm">
              <p>
                <strong>{t.project.title}</strong>{' '}
                <span className="font-mono text-xs text-muted">
                  {t.project.milestones_done} of {t.project.milestones_total} milestones
                </span>
              </p>
              <ProgressBar
                className="mt-2"
                value={t.project.milestones_total ? t.project.milestones_done / t.project.milestones_total : 0}
                tone={t.project.milestones_done >= t.project.milestones_total ? 'good' : 'accent'}
              />
              {t.project.next_milestone ? (
                <>
                  <p className="eyebrow mt-3 text-muted">this week's milestone</p>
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
                <>
                  <p className="mt-3 text-muted">All milestones done.</p>
                  <LinkButton size="sm" className="mt-2" to="/practice/projects">
                    Mark it done in Projects
                  </LinkButton>
                </>
              )}
            </div>
          ) : t.path_next ? (
            <div className="mt-2 text-sm">
              <p className="eyebrow text-good">ready when you are</p>
              <p>
                <strong>{t.path_next.title}</strong>
                {t.path_next.est_hours && <span className="font-mono text-xs text-muted"> ~{t.path_next.est_hours}h</span>}
              </p>
              <Markdown className="prose-sm! mt-1 text-muted [&_p]:my-0">{t.path_next.pitch}</Markdown>
              <Button size="sm" className="mt-3" onClick={() => startPath.mutate(t.path_next!.key)} loading={startPath.isPending}>
                Start it
              </Button>
              <p className="mt-2 text-xs text-muted">
                Built in your own editor, between sessions; each milestone is reviewed from your folder.{' '}
                <Link to="/practice/projects" className="text-accent hover:underline">
                  How it works
                </Link>
              </p>
              {startPath.error && <div className="mt-2"><ErrorBox error={startPath.error} /></div>}
            </div>
          ) : (
            <div className="mt-2 text-sm">
              <p className="text-muted">No active project yet.</p>
              <LinkButton size="sm" className="mt-2" to="/practice/projects">
                Get proposals matched to your frontier
              </LinkButton>
            </div>
          )}
        </Card>
        )}

        {/* Fills the row when the subject has neither of the two before it. */}
        <Card className={clsx(!leetcode && !projects && 'lg:col-span-3')}>
          <SectionHeader
            as="h3"
            icon={Radar}
            title="Map what you already know"
            subtitle="A short adaptive diagnostic per track finds your edge, so you don't re-learn what you know."
          />
          <div className="mt-3 flex flex-wrap gap-2">
            {diagnosable.map((tr) => (
              <Button key={tr.id} size="sm" onClick={() => diagnose.mutate(tr.id)} disabled={starting} loading={diagnose.isPending && diagnose.variables === tr.id}>
                {tr.name}
              </Button>
            ))}
            {/* Only once the map says what's reachable: before that, "nothing" would be a guess. */}
            {graph.data && diagnosable.length === 0 && <p className="text-sm text-muted">Nothing to diagnose right now.</p>}
          </div>
          {diagnose.error && <div className="mt-3"><ErrorBox error={diagnose.error} /></div>}
        </Card>
      </section>
    </div>
  )
}

/** Under the brain: how much of it is lit, what's cooling and what's ready, and what heat means. */
function BrainCounter({ b, ready }: { b?: BrainData; ready: number }) {
  if (!b) return null
  // How warm the brain is overall: the mean heat of every topic, marked on the heat bar.
  const mean = b.topics.reduce((a, t) => a + t.heat, 0) / Math.max(1, b.topics.length)
  return (
    <div>
      <Tip text="Each ember is a topic: the deeper you've learned it and the better you remember it, the hotter it glows.">
        <p className="font-display text-7xl leading-none font-medium tracking-tight tabular-nums">
          {b.summary.lit}
          <span className="ml-2 text-lg text-faint">/ {b.summary.total}</span>
        </p>
      </Tip>
      <p className="eyebrow mt-1.5 text-muted">topics lit</p>
      <div className="mt-3 flex gap-5 font-mono text-xs text-muted">
        <span>
          <span className="text-text">{b.summary.cooling}</span> cooling
        </span>
        <span>
          <span className="text-text">{ready}</span> ready
        </span>
      </div>
      <div className="relative mt-3 h-[3px] w-56" style={{ backgroundImage: HEAT_RAMP }}>
        <span
          role="img"
          aria-label={`Mean heat ${Math.round(mean * 100)}%`}
          className="absolute -top-1.5 h-3 w-px bg-text"
          style={{ left: `${Math.min(100, mean * 100)}%` }}
        />
      </div>
      <div className="mt-1 flex w-56 justify-between font-mono text-label text-faint">
        <span>cold</span>
        <span>remembered</span>
      </div>
    </div>
  )
}
