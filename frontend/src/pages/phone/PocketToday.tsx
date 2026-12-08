import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowRight, Laptop, Play, Repeat, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { api, type BrainData, type PocketToday } from '../../api'
import { BrainSketch } from '../../brain/BrainSketch'
import { Button, Odometer, ErrorBox, Loading, Ring, StreakFlame } from '../../components/ui'
import { useCurrentSubject, useSwitchSubject } from '../../subject'
import { plural } from '../../text'

function when(iso: string) {
  const d = new Date(iso)
  const today = new Date()
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === today.toDateString()) return `today at ${time}`
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })
}

/** The phone's Today: your brain as it stands (a still sketch), one button to start a review, how
 * long it should be, and what's waiting. */
export function PocketTodayPage() {
  const navigate = useNavigate()
  const today = useQuery({ queryKey: ['pocket-today'], queryFn: () => api.get<PocketToday>('/pocket/today') })
  const brain = useQuery({ queryKey: ['brain'], queryFn: () => api.get<BrainData>('/brain'), staleTime: 60_000 })
  const [minutes, setMinutes] = useState(10)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const { id: here, active } = useCurrentSubject()
  const switchTo = useSwitchSubject()
  // Each subject is its own space: its reviews wait there. Say where others are waiting.
  const elsewhere = active.filter((s) => s.id !== here && s.due > 0)

  const start = async () => {
    setStarting(true)
    setError(null)
    try {
      const r = await api.post<{ session_id: number }>('/sessions/pocket', { minutes })
      navigate(`/session/${r.session_id}`)
    } catch (e) {
      setError(e)
      setStarting(false)
    }
  }

  if (today.isLoading) return <Loading />
  if (today.error) return <ErrorBox error={today.error} onRetry={() => today.refetch()} />
  const t = today.data!
  const weekFrac = t.weekly_target_minutes ? t.minutes_this_week / t.weekly_target_minutes : 0
  const open = t.open_session
  const nothing = t.due === 0 && t.early_available === 0

  return (
    <div className="space-y-5 py-4">
      <header className="flex items-center justify-between gap-3">
        <div>
          <p className="eyebrow text-accent">{new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}</p>
          <h1 className="mt-1 font-display text-3xl font-medium">Today</h1>
        </div>
        <Ring value={weekFrac} size={52} stroke={5} tone={weekFrac >= 1 ? 'good' : 'accent'} label="Weekly target">
          <StreakFlame lit={t.minutes_today > 0} className="h-5 w-5" />
        </Ring>
      </header>

      {brain.data?.topics && (
        <figure className="frame bg-bg/60 p-3">
          <BrainSketch data={brain.data} className="w-full" />
          <figcaption className="mt-1 flex justify-between font-mono text-xs text-muted">
            <span>
              <span className="text-text">{brain.data.summary.lit}</span> of {brain.data.summary.total} topics lit
            </span>
            {brain.data.summary.cooling > 0 && (
              <span>
                <span className="text-text">{brain.data.summary.cooling}</span> cooling
              </span>
            )}
          </figcaption>
        </figure>
      )}

      <section className="frame bg-bg/85 p-5">
        {open ? (
          <>
            <p className="text-sm text-muted">
              You're {open.done} of {open.total} in.
            </p>
            <Button variant="primary" size="lg" className="mt-3 h-14 w-full text-lg" onClick={() => navigate(`/session/${open.id}`)}>
              <Play className="h-5 w-5" /> Carry on
            </Button>
          </>
        ) : nothing ? (
          <div className="space-y-1">
            <p className="flex items-center gap-2 font-semibold">
              <Sparkles className="h-5 w-5 text-good" /> All caught up
            </p>
            <p className="text-sm text-muted">
              {t.next_due_at ? `The next review comes due ${when(t.next_due_at)}.` : 'Nothing to review yet: learn some topics on your computer first.'}
            </p>
          </div>
        ) : (
          <>
            <p className="font-display text-5xl font-medium tabular-nums">
              <Odometer text={String(t.due > 0 ? t.due : t.early_available)} />
              <span className="ml-2 font-sans text-base font-normal text-muted">
                {t.due > 0 ? (t.due === 1 ? 'review due' : 'reviews due') : 'to review early'}
              </span>
            </p>
            {t.due === 0 && (
              <p className="mt-1 text-sm text-muted">Nothing is due, but these come due soon: reviewing them now still helps.</p>
            )}
            <div className="mt-4 grid grid-cols-3 gap-2" role="radiogroup" aria-label="How long">
              {t.lengths.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={minutes === m}
                  onClick={() => setMinutes(m)}
                  className={clsx(
                    'h-12 rounded-xl border text-base font-medium transition-[color,background-color,border-color,transform] duration-150 ease-settle active:scale-[0.97]',
                    minutes === m
                      ? 'border-accent/70 bg-accent-soft text-accent'
                      : 'border-border bg-bg/60 text-muted',
                  )}
                >
                  {m} min
                </button>
              ))}
            </div>
            <Button variant="primary" size="lg" className="mt-3 h-14 w-full text-lg" onClick={start} loading={starting}>
              <Play className="h-5 w-5" /> Start review
            </Button>
          </>
        )}
        {error != null && (
          <div className="mt-3">
            <ErrorBox error={error} />
          </div>
        )}
      </section>

      {elsewhere.length > 0 && (
        <section aria-labelledby="elsewhere" className="border border-border bg-bg/85 p-4">
          <h2 id="elsewhere" className="text-sm text-muted">Waiting in your other subjects</h2>
          <ul className="mt-2 space-y-1">
            {elsewhere.map((s) => (
              <li key={s.id}>
                <button type="button" onClick={() => switchTo(s.id)} aria-label={`Switch to ${s.name}: ${plural(s.due, 'review')} due`}
                  className="flex min-h-11 w-full items-center gap-2.5 text-left">
                  <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: `var(--subject-${s.accent})` }} />
                  <span className="flex-1 font-medium">{s.name}</span>
                  <span className="font-mono text-label text-muted">{plural(s.due, 'review')} due</span>
                  <ArrowRight className="h-4 w-4 text-muted" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {t.due_on_mac > 0 && (
        <p className="flex items-start gap-2 border border-border bg-bg/85 p-4 text-sm text-muted">
          <Laptop className="mt-0.5 h-4 w-4 shrink-0" />
          {t.due_on_mac === 1 ? '1 more review is' : `${t.due_on_mac} more reviews are`} due on your computer: they need code or working
          out, which the phone leaves for there.
        </p>
      )}

      <section className="grid grid-cols-2 gap-3">
        <div className="frame bg-bg/85 p-4">
          <p className="eyebrow text-muted">Streak</p>
          <p className="mt-1 font-display text-2xl font-medium tabular-nums">
            <Odometer text={`${t.streak} ${t.streak === 1 ? 'day' : 'days'}`} />
          </p>
        </div>
        <div className="frame bg-bg/85 p-4">
          <p className="eyebrow text-muted">This week</p>
          <p className="mt-1 font-display text-2xl font-medium tabular-nums">
            <Odometer text={String(t.minutes_this_week)} />
            <span className="font-sans text-sm font-normal text-muted"> / {t.weekly_target_minutes} min</span>
          </p>
        </div>
      </section>
      <p className="flex items-center gap-2 text-xs text-muted">
        <Repeat className="h-3.5 w-3.5" /> Multiple choice and one-or-two-sentence answers. Code and maths working stay on your computer.
      </p>
    </div>
  )
}
