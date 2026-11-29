import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BadgeCheck, CalendarClock, CheckCircle2, ChevronRight, Cpu, FlaskConical, KeyRound, Layers, NotebookPen, Power, RefreshCw, Settings, SlidersHorizontal, UserRound, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, type AddedTopic, type ClaudeCodeStatus, type DepthPlan, type GraphData, type SettingsData, type StatusData } from '../api'
import { isRepoTrack } from '../brain/regions'
import { PURPOSES } from '../labels'
import { ARMED, Badge, Button, Card, Chip, ErrorBox, Loading, PAGE_NARROW, PageError, PageHeader, ProgressBar, SectionHeader, Tip, Toggle, useTwoStep } from '../components/ui'
import { AppearanceToggles } from '../components/AppearanceToggles'
import { island } from '../components/Island'
import { clearDraft, readDraft, writeDraft } from '../drafts'
import { isMac } from '../platform'
import { plural } from '../text'
import { ApiKeyForm, ApiKeySteps } from '../components/ApiKeyForm'
import { GoalsCard } from '../components/GoalsCard'


type Proposal = {
  summary: string
  new_topics: {
    track_id: string
    id: string
    name: string
    summary: string
    prereq_ids: string[]
    required_by: { id: string; level: number }[]
    key_terms: string[]
    levels: string[]
    target_level: number
    core_concepts: string[]
    rationale: string
  }[]
}

/** Settings edits not yet saved are kept under this draft key. */
const UNSAVED = 'settings'
/** The settings Save sends (About you saves itself; appearance is this browser's own). */
const SAVED_KEYS = ['models', 'monthly_budget_usd', 'weekly_target_minutes', 'server_side_fallbacks', 'claude_backend', 'subscription_fallback', 'vault_git_autocommit', 'auto_find_resources', 'overnight_batches', 'generation_concurrency'] as const

/** What differs between the form and what's saved (models count once, however many changed). */
function unsaved(draft: SettingsData['settings'], saved: SettingsData['settings']): Partial<SettingsData['settings']> {
  const out: Record<string, unknown> = {}
  for (const k of SAVED_KEYS) if (JSON.stringify(draft[k]) !== JSON.stringify(saved[k])) out[k] = draft[k]
  return out as Partial<SettingsData['settings']>
}

export function SettingsPage() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const [draft, setDraftState] = useState<SettingsData['settings'] | null>(null)
  const [newKey, setNewKey] = useState(false)
  // Edits you haven't saved are kept if you leave the page (drafts.ts, as answers are): they're here
  // when you come back, with the bar that says so.
  useEffect(() => {
    if (settings.data && !draft) setDraftState({ ...settings.data.settings, ...(readDraft<Partial<SettingsData['settings']>>(UNSAVED) ?? {}) })
  }, [settings.data, draft])
  const saved = settings.data?.settings
  const changes = draft && saved ? unsaved(draft, saved) : {}
  const dirty = Object.keys(changes).length > 0
  const setDraft = (next: SettingsData['settings']) => {
    setDraftState(next)
    if (saved) writeDraft(UNSAVED, unsaved(next, saved))
  }
  const discard = () => {
    clearDraft(UNSAVED)
    if (saved) setDraftState(saved)
  }

  const save = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.put('/settings', {
        settings: {
          models: draft!.models,
          monthly_budget_usd: Number(draft!.monthly_budget_usd),
          weekly_target_minutes: Number(draft!.weekly_target_minutes),
          server_side_fallbacks: draft!.server_side_fallbacks,
          claude_backend: draft!.claude_backend,
          subscription_fallback: draft!.subscription_fallback,
          vault_git_autocommit: draft!.vault_git_autocommit,
          auto_find_resources: draft!.auto_find_resources,
          overnight_batches: draft!.overnight_batches,
          generation_concurrency: Number(draft!.generation_concurrency),
        },
      }),
    onSuccess: () => {
      clearDraft(UNSAVED)
      // What's shown is now what's saved (at once: the refetch only confirms it).
      qc.setQueryData<SettingsData>(['settings'], (d) => (d && draft ? { ...d, settings: { ...d.settings, ...draft } } : d))
      qc.invalidateQueries({ queryKey: ['settings'] })
      qc.invalidateQueries({ queryKey: ['status'] })
      island('Settings saved', 'saved')
    },
  })
  const reload = useMutation({
    mutationFn: () => api.post<{ api_key: boolean }>('/settings/reload-key'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['status'] }),
  })
  const sync = useMutation({ mutationFn: () => api.post<{ topics: number; concepts: number }>('/vault/sync') })
  const open = useMutation({ mutationFn: () => api.post('/vault/open', {}) })

  if (settings.error) return <PageError error={settings.error} onRetry={() => settings.refetch()} />
  if (settings.isLoading || status.isLoading || !draft) return <Loading width={PAGE_NARROW} />
  const s = status.data

  return (
    <div className={PAGE_NARROW}>
      <PageHeader icon={Settings} title="Settings" subtitle="About you, your goals, models, budget, study target, your vault and the curriculum." />

      <AboutYouCard profile={draft.learner_profile} strong={draft.strong_tracks} />

      <GoalsCard />

      {/* Compared with what the server holds, so it shows Saved once the save has landed. */}
      <DepthPlanCard plan={saved?.depth_plan ?? null} />

      <ReminderCard time={saved?.reminder_time ?? '19:00'} />

      <Card className="mt-6">
        <SectionHeader
          icon={KeyRound}
          title="Claude API"
          action={
            s && (s.api_key ? <Badge tone="good">connected</Badge> : <Badge tone="warn">no key</Badge>)
          }
        />
        {s?.api_key && !newKey ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p className="flex items-center gap-2 text-sm text-good">
              <CheckCircle2 className="h-4 w-4" /> API key saved (in <code>.env</code>)
            </p>
            <Button size="sm" variant="ghost" onClick={() => setNewKey(true)}>
              Use a different key
            </Button>
          </div>
        ) : (
          <div className="mt-3 space-y-4">
            {!s?.api_key && <ApiKeySteps />}
            <ApiKeyForm onSaved={() => setNewKey(false)} />
          </div>
        )}
        <Button size="sm" className="mt-3" onClick={() => reload.mutate()} loading={reload.isPending}>
          <RefreshCw className="h-4 w-4" /> Reload key from .env
        </Button>
      </Card>

      {s?.mode !== 'cloud' && (
        <SubscriptionCard
          on={draft.claude_backend === 'subscription'}
          fallback={draft.subscription_fallback}
          onChange={(on, fallback) => setDraft({ ...draft, claude_backend: on ? 'subscription' : 'api', subscription_fallback: fallback })}
        />
      )}

      <Card className="mt-6">
        <SectionHeader icon={Wallet} title="Budget and study target" subtitle="What you'll spend on Claude each month at most, and how much you aim to study each week." />
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <label className="border border-border p-4 text-sm">
            <span className="font-medium">Monthly budget (USD)</span>
            <input
              type="number"
              min={0}
              value={draft.monthly_budget_usd}
              onChange={(e) => setDraft({ ...draft, monthly_budget_usd: Number(e.target.value) })}
              className="field mt-1 w-full px-3 py-2"
            />
            {s && draft.monthly_budget_usd > 0 && (
              <ProgressBar
                className="mt-3"
                value={Math.min(1, s.budget.spent / draft.monthly_budget_usd)}
                tone={s.budget.exceeded ? 'bad' : s.budget.warn ? 'warn' : 'accent'}
                label="Budget used this month"
              />
            )}
            <span className="mt-2 block text-xs text-muted">
              Spent ${s?.budget.spent.toFixed(2)} this month. At the cap, extras (resources, projects, reviews) pause;
              studying keeps working.
            </span>
          </label>
          <label className="border border-border p-4 text-sm">
            <span className="font-medium">Weekly study target (minutes)</span>
            <input
              type="number"
              min={30}
              step={30}
              value={draft.weekly_target_minutes}
              onChange={(e) => setDraft({ ...draft, weekly_target_minutes: Number(e.target.value) })}
              className="field mt-1 w-full px-3 py-2"
            />
            <span className="mt-2 block text-xs text-muted">
              About {Math.round(draft.weekly_target_minutes / 7)} minutes a day. Today's ring fills toward it.
            </span>
          </label>
        </div>

      </Card>

      <Card className="mt-6">
        <SectionHeader icon={SlidersHorizontal} title="How the tutor works" subtitle="Which model does what, and what it does by itself." />
        {s?.shell === false && (
          <p className="mt-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm text-warn">
            Shell questions are off: there's no bash on this computer to run them in. On Windows, install Git for
            Windows (it includes Git Bash), then quit and reopen SWE Tutor.
          </p>
        )}
        {/* Fifteen dropdowns that rarely change: folded away so the settings you do change are easy to find. */}
        <details className="group mt-4 border border-border p-4">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
            <Cpu className="h-4 w-4 text-muted" /> Model per task (advanced)
            <ChevronRight className="ml-auto h-4 w-4 text-muted transition-transform duration-150 group-open:rotate-90" aria-hidden />
          </summary>
          <p className="mt-1 text-xs text-muted">Opus 5.5 is the strongest ($4/$20 per million tokens); Sonnet 5.5 is half the price.</p>
          <div className="mt-3 grid gap-2">
            {PURPOSES.map(([key, label]) => (
              <div key={key} className="flex items-center justify-between gap-4 text-sm">
                <span>{label}</span>
                <select
                  value={draft.models[key]}
                  onChange={(e) => setDraft({ ...draft, models: { ...draft.models, [key]: e.target.value } })}
                  className="field px-2 py-1.5"
                >
                  {settings.data!.models_available.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </details>

        <div className="mt-4 grid gap-1 sm:grid-cols-2">
          <Toggle
            checked={draft.server_side_fallbacks}
            onChange={(v) => setDraft({ ...draft, server_side_fallbacks: v })}
            label="Refusal fallbacks"
            description="If Claude's safety checks decline a request (e.g. a security topic flagged by mistake), retry it automatically on another model."
          />
          <Toggle
            checked={draft.auto_find_resources}
            onChange={(v) => setDraft({ ...draft, auto_find_resources: v })}
            label="Find resources automatically"
            description="When you start a new topic, search the web for videos and articles in the background (roughly $0.05-0.10 per topic). Off: use Find resources on a topic's page when you want them."
          />
          <Toggle
            checked={draft.overnight_batches}
            onChange={(v) => setDraft({ ...draft, overnight_batches: v })}
            label="Overnight stock-up"
            description="When a session ends, write the next session's questions and lessons with the Batch API at half price. They're usually ready within the hour and collected automatically."
          />
          <Toggle
            checked={draft.vault_git_autocommit}
            onChange={(v) => setDraft({ ...draft, vault_git_autocommit: v })}
            label="Commit the vault to Git"
            description="After each session, for a free history and backup of your notes."
          />
          <AppearanceToggles />
        </div>

        <label className="mt-4 block p-2 text-sm">
          <span className="font-medium">Questions written in parallel</span>
          <input
            type="number"
            min={1}
            max={8}
            value={draft.generation_concurrency}
            onChange={(e) => setDraft({ ...draft, generation_concurrency: Number(e.target.value) })}
            className="field ml-3 w-20 px-2 py-1"
          />
          <span className="mt-1 block text-xs text-muted">
            How many questions and lessons are prepared at once, ahead of when you need them. Higher is faster but may hit
            API rate limits. Takes effect after restarting the app.
          </span>
        </label>

      </Card>

      <Card className="mt-6">
        <SectionHeader
          icon={NotebookPen}
          title="Obsidian vault"
          subtitle={<code className="text-xs">{s?.vault_dir}</code>}
          action={s && (s.vault_exists ? <Badge tone="good">exists</Badge> : <Badge tone="warn">not created yet</Badge>)}
        />
        {s?.vault_error && (
          <p className="mt-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm text-warn">{s.vault_error}</p>
        )}
        <p className="mt-2 text-sm text-muted">
          First time: in Obsidian choose <em>Open folder as vault</em> and pick this folder. After that, "Open in
          Obsidian" links work everywhere.
        </p>
        <div className="mt-4 flex gap-2">
          <Button size="sm" onClick={() => sync.mutate()} loading={sync.isPending}>
            Rewrite all notes now
          </Button>
          <Button size="sm" onClick={() => open.mutate()}>
            Open in Obsidian
          </Button>
          {sync.data && (
            <span className="self-center text-sm text-good">
              Updated {plural(sync.data.topics, 'topic note')} and {plural(sync.data.concepts, 'concept note')}
            </span>
          )}
        </div>
      </Card>

      <CurriculumResearch />
      <QuitCard />
      {/* Only when something is different from what's saved: what it will save is everything above. */}
      {(dirty || save.isPending || save.error != null) && (
        <div role="region" aria-label="Unsaved changes" className="sticky bottom-0 z-20 -mx-6 mt-6 border-t border-accent/50 bg-bg/95 px-6 py-3 backdrop-blur-sm">
          <div className="flex flex-wrap items-center gap-3">
            <p className="mr-auto text-sm">
              <span className="font-medium">Unsaved changes</span>
              <span className="text-muted"> to {plural(Object.keys(changes).length || 1, 'setting')}</span>
            </p>
            <Button variant="ghost" onClick={discard} disabled={save.isPending || !dirty}>
              Discard
            </Button>
            <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!dirty}>
              Save settings
            </Button>
          </div>
          {save.error != null && (
            <div className="mt-3">
              <ErrorBox error={save.error} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** Who's learning: in your own words, and the tracks you already know well. Lessons, questions,
 * grading and the tutor all read the first; the second has those tracks' lessons start with a try. */
export function AboutYouCard({ profile, strong, title = 'About you' }: { profile: string; strong: string[]; title?: string }) {
  const qc = useQueryClient()
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const [text, setText] = useState(profile)
  const [tracks, setTracks] = useState<string[]>(strong)
  const changed = text !== profile || tracks.join() !== strong.join()
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { learner_profile: text.trim(), strong_tracks: tracks } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  })
  const toggle = (id: string) => setTracks((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]))
  return (
    <Card>
      <SectionHeader
        icon={UserRound}
        title={title}
        subtitle="Your background and what you want from this, in your own words. Every lesson, question, grade and tutor reply is written with it in mind."
      />
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        maxLength={2000}
        aria-label="About you"
        placeholder="e.g. what you've studied or worked on, what you want to get better at, and how many hours a week you have."
        className="field mt-4 w-full p-3 text-sm"
      />
      <p className="mt-1 text-xs text-muted">Left empty, the tutor assumes no particular background.</p>
      <p className="mt-4 text-sm font-medium">Tracks you already know well</p>
      <p className="text-xs text-muted">Their lessons have you try first, before the worked example, from level 2 up.</p>
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Tracks you already know well">
        {(graph.data?.tracks ?? []).map((t) => (
          <Chip key={t.id} active={tracks.includes(t.id)} onClick={() => toggle(t.id)}>
            {t.name}
          </Chip>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!changed}>
          Save about you
        </Button>
        {save.isSuccess && !changed && <span className="text-sm text-good">Saved</span>}
        {save.error && <ErrorBox error={save.error} />}
      </div>
    </Card>
  )
}

/** A daily study reminder in your calendar: it goes off with the app closed, and reaches your phone if your calendar syncs. */
export function ReminderCard({ time }: { time: string }) {
  const qc = useQueryClient()
  const [at, setAt] = useState(time)
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { reminder_time: at } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  })
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={CalendarClock}
        title="Daily reminder"
        subtitle="An event in your calendar each day, with an alert. It reminds you even when the tutor isn't open, and your phone gets it if your calendar syncs."
      />
      <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          Remind me at
          <input type="time" className="field px-2 py-1" value={at} onChange={(e) => setAt(e.target.value)} />
        </label>
        <Button size="sm" onClick={() => save.mutate()} loading={save.isPending} disabled={at === time}>
          Save time
        </Button>
        <a className="text-accent underline-offset-4 hover:underline" href="/api/reminder.ics" download="swe-tutor-reminder.ics">
          Add to Calendar
        </a>
      </div>
      <p className="mt-2 text-xs text-muted">Changed the time? Add it again, and delete the old event from your calendar.</p>
      {save.error && <ErrorBox error={save.error} />}
    </Card>
  )
}

const PLAN_DEFAULTS: DepthPlan = { deep_tracks: [], deep_level: 4, breadth_level: 3, deep_weight: 1.5, wip_limit: 8 }

/** The T-shape: which tracks go deep, and how many topics may be open before new ones wait. */
export function DepthPlanCard({ plan }: { plan: DepthPlan | null }) {
  const qc = useQueryClient()
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const [on, setOn] = useState(plan !== null)
  const [draft, setDraft] = useState<DepthPlan>(plan ?? PLAN_DEFAULTS)
  const value = on ? draft : null
  const changed = JSON.stringify(value) !== JSON.stringify(plan)
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { depth_plan: value } }),
    // Every topic's target follows the plan: the map, Today and progress all change.
    onSuccess: () => qc.invalidateQueries(),
  })
  const toggle = (id: string) =>
    setDraft((d) => ({ ...d, deep_tracks: d.deep_tracks.includes(id) ? d.deep_tracks.filter((x) => x !== id) : [...d.deep_tracks, id] }))
  const tracks = (graph.data?.tracks ?? []).filter((t) => !isRepoTrack(t.id) && t.id !== 'interviewing')
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Layers}
        title="Depth plan"
        subtitle="A T-shape: a few areas taken deep, every other one to applying it. Started topics are finished before many new ones open."
      />
      <div className="mt-3">
        <Toggle checked={on} onChange={setOn} label="Use a depth plan" description="Off: each topic aims at the depth the curriculum gives it." />
      </div>
      {on && (
        <>
          <p className="mt-4 text-sm font-medium">Deep areas</p>
          <p className="text-xs text-muted">Taken to level {draft.deep_level} (analyse{draft.deep_level === 5 ? ', then design' : ''}) and put first. The rest stop at level {draft.breadth_level}, or deeper where a topic built on them needs it.</p>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Deep areas">
            {tracks.map((t) => (
              <Chip key={t.id} active={draft.deep_tracks.includes(t.id)} onClick={() => toggle(t.id)}>
                {t.name}
              </Chip>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2">
              Deep to level
              <select className="field px-2 py-1" value={draft.deep_level} onChange={(e) => setDraft({ ...draft, deep_level: Number(e.target.value) })}>
                <option value={4}>4: analyse</option>
                <option value={5}>5: design</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              Open topics at most
              <input type="number" min={1} max={30} className="field w-16 px-2 py-1" value={draft.wip_limit}
                onChange={(e) => setDraft({ ...draft, wip_limit: Math.max(1, Number(e.target.value) || 1) })} />
            </label>
          </div>
          <p className="mt-1 text-xs text-muted">At the limit, sessions take started topics deeper instead of opening new ones. Studying more is never blocked: Keep going always has something next.</p>
        </>
      )}
      <div className="mt-4 flex items-center gap-3">
        <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!changed}>
          Save depth plan
        </Button>
        {save.isSuccess && !changed && <span className="text-sm text-good">Saved</span>}
        {save.error && <ErrorBox error={save.error} />}
      </div>
    </Card>
  )
}

function QuitCard() {
  const confirm = useTwoStep()
  const quit = useMutation({
    meta: { inline: true }, mutationFn: () => api.post<{ stopping: boolean }>('/shutdown', { confirm: true }) })
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Power}
        title="Quit"
        subtitle={
          <>
            Stops the tutor running on this computer. Your progress is saved. To start it again, open <em>SWE Tutor</em>{' '}
            {isMac() ? 'from the Dock or Applications.' : 'from the Start menu or your Desktop.'}
          </>
        }
      />
      {quit.isSuccess ? (
        <p className="mt-3 text-sm text-good">Stopped. You can close this tab.</p>
      ) : (
        <Button
          size="sm"
          variant={confirm.armed ? 'danger' : 'secondary'}
          className={clsx('mt-3', confirm.armed && ARMED)}
          aria-pressed={confirm.armed === 'quit'}
          onClick={() => confirm.press('quit', () => quit.mutate())}
          loading={quit.isPending}
        >
          <Power className="h-4 w-4" /> {confirm.armed ? 'Click again to quit' : 'Quit SWE Tutor'}
        </Button>
      )}
      {quit.error != null && <div className="mt-3"><ErrorBox error={quit.error} /></div>}
    </Card>
  )
}

function CurriculumResearch() {
  const qc = useQueryClient()
  const [focus, setFocus] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const research = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<Proposal>('/curriculum/research', { focus }),
    onSuccess: (p) => setSelected(new Set(p.new_topics.map((t) => t.id))),
  })
  const approve = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.post('/curriculum/approve', { focus, topics: research.data!.new_topics.filter((t) => selected.has(t.id)) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['graph'] })
      qc.invalidateQueries({ queryKey: ['added-topics'] })
      research.reset()
    },
  })
  const proposed = new Map((research.data?.new_topics ?? []).map((t) => [t.id, t.name]))
  const named = (id: string) => proposed.get(id) ?? id
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={FlaskConical}
        title="Curriculum research"
        subtitle="Claude searches engineering blogs, documentation and roadmaps for skills your curriculum is missing. Nothing is added until you approve it; what you add is woven into the map, with what it builds on and what builds on it."
      />
      <div className="mt-4 flex gap-2">
        <input
          value={focus}
          onChange={(e) => setFocus(e.target.value)}
          placeholder="Optional focus, e.g. 'LLM inference infrastructure' or 'data engineering for ML'"
          className="field flex-1 px-3 py-2 text-sm"
        />
        <Button onClick={() => research.mutate()} loading={research.isPending}>
          Research
        </Button>
      </div>
      {research.isPending && <p className="mt-2 text-sm text-muted">Researching (this can take a couple of minutes)…</p>}
      {research.error && <div className="mt-3"><ErrorBox error={research.error} /></div>}
      {research.data && (
        <div className="mt-4 space-y-3">
          <p className="text-sm">{research.data.summary}</p>
          {research.data.new_topics.map((t) => (
            <label
              key={t.id}
              className={clsx(
                'flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition-colors',
                selected.has(t.id) ? 'border-accent/50 bg-accent-soft/50' : 'border-border',
              )}
            >
              <input
                type="checkbox"
                className="mt-1 accent-(--accent)"
                checked={selected.has(t.id)}
                onChange={(e) => {
                  const next = new Set(selected)
                  if (e.target.checked) next.add(t.id)
                  else next.delete(t.id)
                  setSelected(next)
                }}
              />
              <span>
                <span className="font-medium">{t.name}</span> <Badge>{t.track_id}</Badge>
                <span className="block text-muted">{t.summary}</span>
                <span className="block text-xs text-muted">Why: {t.rationale}</span>
                <span className="block text-xs text-muted">
                  Builds on: {t.prereq_ids.map(named).join(', ') || 'nothing'} · target L{t.target_level}
                </span>
                {t.required_by.length > 0 && (
                  <span className="block text-xs text-muted">
                    Then needed by: {t.required_by.map((r) => `${named(r.id)} (L${r.level})`).join(', ')}
                  </span>
                )}
              </span>
            </label>
          ))}
          {research.data.new_topics.length === 0 && <p className="text-sm text-muted">No gaps found.</p>}
          {research.data.new_topics.length > 0 && (
            <Button variant="primary" onClick={() => approve.mutate()} loading={approve.isPending} disabled={selected.size === 0}>
              Add {selected.size} topic{selected.size === 1 ? '' : 's'}
            </Button>
          )}
          {approve.error && <ErrorBox error={approve.error} />}
        </div>
      )}
      {approve.isSuccess && (
        <p className="mt-3 text-sm text-good">
          Added to your curriculum: they're marked New on the{' '}
          <Link to="/map" className="underline">
            Map
          </Link>
          .
        </p>
      )}
      <AddedTopics />
    </Card>
  )
}

/** Every topic added after the curriculum's own, by the research (or catch-up) that added it.
 * One you haven't started can come back out. */
export function AddedTopics() {
  const qc = useQueryClient()
  const added = useQuery({ queryKey: ['added-topics'], queryFn: () => api.get<AddedTopic[]>('/curriculum/added') })
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: (id: string) => api.delete(`/curriculum/topics/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['added-topics'] })
      qc.invalidateQueries({ queryKey: ['graph'] })
    },
  })
  const confirm = useTwoStep()
  const groups = new Map<string, AddedTopic[]>()
  for (const t of added.data ?? []) groups.set(t.because, [...(groups.get(t.because) ?? []), t])
  if (!groups.size) return null
  return (
    <div className="mt-6 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Added to your curriculum</h3>
      <div className="mt-2 space-y-4">
        {[...groups].map(([because, topics]) => (
          <div key={because}>
            <p className="text-xs text-muted">
              {because}
              {topics[0].added_on && ` · ${topics[0].added_on}`}
            </p>
            <ul className="mt-1 divide-y divide-border text-sm">
              {topics.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 py-1.5">
                  <Link to={`/topic/${t.id}`} className="min-w-0 truncate hover:text-accent">
                    {t.name}
                  </Link>
                  {t.removable ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => confirm.press(`remove:${t.id}`, () => remove.mutate(t.id))}
                      loading={remove.isPending && remove.variables === t.id}
                      className={clsx(confirm.armed === `remove:${t.id}` && ARMED)}
                    >
                      {confirm.armed === `remove:${t.id}` ? 'Remove for good?' : 'Remove'}
                    </Button>
                  ) : (
                    <Tip className="shrink-0 text-xs text-muted" text="You've started it, so your history with it stays">
                      started
                    </Tip>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {remove.error && <div className="mt-2"><ErrorBox error={remove.error} /></div>}
    </div>
  )
}


/** "Use my Claude subscription": Claude Code, signed in to your Claude account, answers instead of
 * API credits (llm/claude_code.py). Saved with the page's Save, like the toggles below it. */
export function SubscriptionCard({ on, fallback, onChange }: { on: boolean; fallback: boolean; onChange: (on: boolean, fallback: boolean) => void }) {
  const cli = useQuery({ queryKey: ['claude-code'], queryFn: () => api.get<ClaudeCodeStatus>('/settings/claude-code') })
  const c = cli.data
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={BadgeCheck}
        title="Your Claude subscription"
        subtitle="Questions, lessons, marking and the tutor come from Claude Code signed in to your Claude account, using your plan's usage instead of API credits. On this computer only: the phone keeps using the API."
        action={c && (c.signed_in ? <Badge tone="good">signed in</Badge> : <Badge tone="warn">{c.installed ? 'signed out' : 'not installed'}</Badge>)}
      />
      {cli.error && <ErrorBox error={cli.error} />}
      {c && !c.installed && (
        <p className="mt-3 text-sm text-muted">
          Claude Code isn't installed on this computer. Install it from claude.com/claude-code, sign in, then press Check again.
        </p>
      )}
      {c?.installed && !c.signed_in && (
        <p className="mt-3 text-sm text-muted">
          Claude Code isn't signed in. Open Terminal, run <code>claude auth login</code>, sign in to your Claude account, then press Check again.
        </p>
      )}
      {c && c.limited_minutes > 0 && (
        <p className="mt-3 text-sm text-warn">Your usage limit was reached: the subscription is tried again in about {plural(c.limited_minutes, 'minute')}.</p>
      )}
      <div className="mt-3 grid gap-1 sm:grid-cols-2">
        <Toggle
          checked={on}
          onChange={(v) => onChange(v, fallback)}
          label="Use my Claude subscription"
          description="Each answer takes a few seconds longer than the API. Web searches for resources still use API credits."
        />
        <Toggle
          checked={fallback}
          onChange={(v) => onChange(on, v)}
          label="Use API credits when it can't answer"
          description="At your usage limit, or if Claude Code signs out. Off: writing ahead pauses until the subscription answers again."
        />
      </div>
      <Button size="sm" variant="ghost" className="mt-2" onClick={() => cli.refetch()} loading={cli.isFetching}>
        <RefreshCw className="h-4 w-4" /> Check again
      </Button>
    </Card>
  )
}
