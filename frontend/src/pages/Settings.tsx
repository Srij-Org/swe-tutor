import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { CheckCircle2, Cpu, FlaskConical, KeyRound, NotebookPen, Power, RefreshCw, Settings, SlidersHorizontal, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, type AddedTopic, type GraphData, type SettingsData, type StatusData } from '../api'
import { ARMED, Badge, Button, Card, Chip, ErrorBox, Loading, PAGE_NARROW, PageError, PageHeader, ProgressBar, SectionHeader, Toggle, useTwoStep } from '../components/ui'
import { AppearanceToggles } from '../components/AppearanceToggles'
import { ApiKeyForm, ApiKeySteps } from '../components/ApiKeyForm'

const PURPOSES: [string, string][] = [
  ['generate_items', 'Writing practice questions'],
  ['generate_diagnostic', 'Diagnostic questions'],
  ['lesson', 'Lessons'],
  ['tutor', 'Tutor chat and hints'],
  ['grade', 'Grading short answers (L1-L2)'],
  ['grade_deep', 'Grading L3+, design answers and explanations'],
  ['resources', 'Finding resources'],
  ['projects', 'Project proposals'],
  ['code_review', 'Code reviews'],
  ['curriculum_research', 'Curriculum research'],
  ['breakdown', "Breaking a question into its ideas ('New to me')"],
  ['catchup_plan', 'Planning catch-ups and new topics'],
  ['note_check', 'Checking your notes for accuracy'],
  ['check_key', 'Checking answer keys (answering new questions blind)'],
  ['run_learner_prompt', 'Running your prompts (prompt problems)'],
  ['delegate_impl', 'The agent that implements your specs'],
]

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

export function SettingsPage() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const [draft, setDraft] = useState<SettingsData['settings'] | null>(null)
  const [newKey, setNewKey] = useState(false)
  useEffect(() => {
    if (settings.data && !draft) setDraft(settings.data.settings)
  }, [settings.data, draft])

  const save = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.put('/settings', {
        settings: {
          models: draft!.models,
          monthly_budget_usd: Number(draft!.monthly_budget_usd),
          weekly_target_minutes: Number(draft!.weekly_target_minutes),
          server_side_fallbacks: draft!.server_side_fallbacks,
          vault_git_autocommit: draft!.vault_git_autocommit,
          auto_find_resources: draft!.auto_find_resources,
          overnight_batches: draft!.overnight_batches,
          generation_concurrency: Number(draft!.generation_concurrency),
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['settings'] })
      qc.invalidateQueries({ queryKey: ['status'] })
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
    <div className="mx-auto max-w-4xl px-6 py-8">
      <PageHeader icon={Settings} tone="slate" title="Settings" subtitle="About you, models, budget, study target, your vault and the curriculum." />

      <AboutYouCard profile={draft.learner_profile} strong={draft.strong_tracks} />

      <Card className="mt-6">
        <SectionHeader
          icon={KeyRound}
          tone="slate"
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

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <label className="rounded-xl border border-border bg-surface-2/40 p-4 text-sm">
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
              />
            )}
            <span className="mt-2 block text-xs text-muted">
              Spent ${s?.budget.spent.toFixed(2)} this month. At the cap, extras (resources, projects, reviews) pause;
              studying keeps working.
            </span>
          </label>
          <label className="rounded-xl border border-border bg-surface-2/40 p-4 text-sm">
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

        {/* Fifteen dropdowns that rarely change: folded away so the settings you do change are easy to find. */}
        <details className="group mt-6 rounded-xl border border-border p-4 open:bg-surface-2/30">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
            <Cpu className="h-4 w-4 text-muted" /> Model per task (advanced)
            <span className="ml-auto text-xs text-muted transition-transform group-open:rotate-90">›</span>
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

        <SectionHeader className="mt-8 mb-2" icon={SlidersHorizontal} tone="slate" as="h3" title="Behaviour" />
        <div className="grid gap-1 sm:grid-cols-2">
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
            description="When you start a new topic, search the web for videos and articles in the background (roughly $0.05-0.10 per topic)."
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

        <div className="mt-6 flex items-center gap-3 border-t border-border pt-5">
          <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending}>
            Save settings
          </Button>
          {save.isSuccess && (
            <span className="flex animate-pop items-center gap-1 text-sm text-good">
              <CheckCircle2 className="h-4 w-4" /> Saved
            </span>
          )}
          {save.error && <ErrorBox error={save.error} />}
        </div>
      </Card>

      <Card className="mt-6">
        <SectionHeader
          icon={NotebookPen}
          tone="slate"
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
              Updated {sync.data.topics} topic and {sync.data.concepts} concept notes
            </span>
          )}
        </div>
      </Card>

      <CurriculumResearch />
      <QuitCard />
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
        tone="slate"
        title={title}
        subtitle="Your background and what you want from this, in your own words. Every lesson, question, grade and tutor reply is written with it in mind."
      />
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        maxLength={2000}
        aria-label="About you"
        placeholder="e.g. I studied maths (linear algebra, probability) and I'm new to programming. I want to become a well-rounded engineer, especially for AI products. About 20 hours a week."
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

function QuitCard() {
  const quit = useMutation({
    meta: { inline: true }, mutationFn: () => api.post<{ stopping: boolean }>('/shutdown', { confirm: true }) })
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Power}
        tone="slate"
        title="Quit"
        subtitle={
          <>
            Stops the tutor running on this Mac. Your progress is saved. To start it again, click <em>SWE Tutor</em> in
            the Dock or Applications.
          </>
        }
      />
      {quit.isSuccess ? (
        <p className="mt-3 text-sm text-good">Stopped. You can close this tab.</p>
      ) : (
        <Button size="sm" className="mt-3" onClick={() => quit.mutate()} loading={quit.isPending}>
          <Power className="h-4 w-4" /> Quit SWE Tutor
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
        tone="slate"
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
                    <span className="shrink-0 text-xs text-muted" title="You've started it, so your history with it stays">
                      started
                    </span>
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

