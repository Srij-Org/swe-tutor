import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, BarChart3, BookMarked, ChevronRight, LogOut, Target } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { api, type SettingsData, type StatusData } from '../../api'
import { AppearanceToggles } from '../../components/AppearanceToggles'
import { ARMED, Button, ErrorBox, useTwoStep } from '../../components/ui'
import { day, gb } from '../../components/egress'
import { useCurrentSubject } from '../../subject'

function ago(iso: string) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (mins < 2) return 'just now'
  if (mins < 60) return `${mins} minutes ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

/** The phone's More tab: your account, how the Obsidian notes are doing, a few settings. The rest
 * (models, budget, API key, vault) is set on the Mac. */
export function MorePage() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  const [target, setTarget] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const everywhere = useTwoStep()
  const { subject } = useCurrentSubject()

  const signOut = useMutation({
    meta: { inline: true },
    mutationFn: (all: boolean) => api.post(all ? '/logout-all' : '/logout'),
    onSuccess: () => {
      qc.clear()
      navigate('/login', { replace: true })
    },
  })
  const saveTarget = async () => {
    if (target == null) return
    setError(null)
    try {
      await api.put('/settings', { settings: { weekly_target_minutes: target } })
      setSaved(true)
      qc.invalidateQueries({ queryKey: ['settings'] })
      qc.invalidateQueries({ queryKey: ['pocket-today'] })
    } catch (e) {
      setError(e)
    }
  }

  const sync = status.data?.vault_sync
  const budget = status.data?.budget
  const egress = status.data?.egress
  const weekly = target ?? settings.data?.settings.weekly_target_minutes ?? 420
  return (
    <div className="space-y-5 py-4">
      <h1 className="font-display text-2xl font-medium">More</h1>

      <Link to="/stats" className="flex min-h-14 items-center gap-3 border border-border bg-bg/85 px-4">
        <BarChart3 className="h-5 w-5 text-muted" />
        <span className="flex-1 font-medium">Stats</span>
        <ChevronRight className="h-4 w-4 text-muted" />
      </Link>

      <section className="space-y-2 border border-border bg-bg/85 p-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <BookMarked className="h-4 w-4 text-accent" /> Obsidian notes
        </h2>
        <p className="text-sm text-muted">
          Your computer writes the notes; changes made here reach them the next time Personal Tutor runs on it.
        </p>
        {sync && (
          <p className="text-sm">
            {sync.last_synced_at ? `Last written by your computer ${ago(sync.last_synced_at)}.` : 'Your computer hasn’t written them yet.'}
            {sync.answers_waiting > 0 && ` ${sync.answers_waiting} answer${sync.answers_waiting === 1 ? '' : 's'} waiting.`}
          </p>
        )}
        {!!sync?.conflicts.length && (
          <div className="rounded-lg bg-warn-soft p-3 text-sm text-warn">
            <p className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-4 w-4" /> Your sync app kept two copies of {sync.conflicts.length === 1 ? 'a note' : 'some notes'}
            </p>
            <p className="mt-1">Copy anything you wrote into the real note, then delete the copy:</p>
            <ul className="mt-1 list-disc pl-5">
              {sync.conflicts.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="space-y-3 border border-border bg-bg/85 p-4">
        <h2 className="flex items-center gap-2 font-semibold">
          <Target className="h-4 w-4 text-accent" /> Weekly target{subject && ` for ${subject.name}`}
        </h2>
        <div className="flex items-center gap-3">
          <input
            type="range"
            min={60}
            max={1260}
            step={30}
            value={weekly}
            onChange={(e) => {
              setTarget(Number(e.target.value))
              setSaved(false)
            }}
            className="flex-1 accent-[var(--accent)]"
            aria-label="Minutes a week"
          />
          <span className="w-20 text-right text-sm tabular-nums">{weekly} min</span>
        </div>
        <Button size="md" onClick={saveTarget} disabled={target == null || saved}>
          {saved ? 'Saved' : 'Save'}
        </Button>
        {error != null && <ErrorBox error={error} />}
      </section>

      <section className="border border-border bg-bg/85 p-2">
        <AppearanceToggles />
      </section>

      {budget && (
        <p className="border border-border bg-bg/85 p-4 text-sm text-muted">
          ${budget.spent.toFixed(2)} of ${budget.budget.toFixed(0)} spent on Claude this month. The budget is set on your computer.
        </p>
      )}

      {egress && (
        <p className="border border-border bg-bg/85 p-4 text-sm text-muted">
          About {gb(egress.used_bytes)} of the shared database's free {gb(egress.quota_bytes)} used this month. Resets on {day(egress.resets_on)}.
        </p>
      )}

      <section className="space-y-2">
        {signOut.error && <ErrorBox error={signOut.error} />}
        <Button size="lg" className="w-full" onClick={() => signOut.mutate(false)} loading={signOut.isPending && !signOut.variables}>
          <LogOut className="h-4 w-4" /> Sign out of this phone
        </Button>
        <Button
          variant="ghost"
          size="lg"
          className={'w-full ' + (everywhere.armed ? ARMED : '')}
          onClick={() => everywhere.press('all', () => signOut.mutate(true))}
          loading={signOut.isPending && signOut.variables}
        >
          {everywhere.armed ? 'Tap again to sign out everywhere' : 'Sign out everywhere'}
        </Button>
      </section>
    </div>
  )
}
