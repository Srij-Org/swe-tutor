import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, FlaskConical, Power, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type SettingsData, type StatusData } from '../api'
import { Badge, Button, Card, ErrorBox, Loading, PageHeader } from '../components/ui'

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
  ['run_learner_prompt', 'Running your prompts (prompt problems)'],
  ['delegate_impl', 'The agent that implements your specs'],
]

type Proposal = {
  summary: string
  new_topics: { track_id: string; id: string; name: string; summary: string; prereq_ids: string[]; rationale: string }[]
}

export function SettingsPage() {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  const status = useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') })
  const [draft, setDraft] = useState<SettingsData['settings'] | null>(null)
  useEffect(() => {
    if (settings.data && !draft) setDraft(settings.data.settings)
  }, [settings.data, draft])

  const save = useMutation({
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

  if (settings.isLoading || !draft) return <Loading />
  if (settings.error) return <div className="p-8"><ErrorBox error={settings.error} /></div>
  const s = status.data

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <PageHeader title="Settings" />

      <Card>
        <h2 className="font-semibold">Claude API</h2>
        {s?.api_key ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-good">
            <CheckCircle2 className="h-4 w-4" /> API key loaded from <code>.env</code>
          </p>
        ) : (
          <div className="mt-2 space-y-2 text-sm">
            <p>
              Add <code>ANTHROPIC_API_KEY=sk-ant-...</code> to <code>~/code/swe-tutor/.env</code>, then reload. Get a key
              at{' '}
              <a className="text-accent underline" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">
                console.anthropic.com
              </a>
              .
            </p>
          </div>
        )}
        <Button size="sm" className="mt-3" onClick={() => reload.mutate()} loading={reload.isPending}>
          <RefreshCw className="h-4 w-4" /> Reload key
        </Button>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          <label className="text-sm">
            <span className="font-medium">Monthly budget (USD)</span>
            <input
              type="number"
              min={0}
              value={draft.monthly_budget_usd}
              onChange={(e) => setDraft({ ...draft, monthly_budget_usd: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2"
            />
            <span className="mt-1 block text-xs text-muted">
              Spent ${s?.budget.spent.toFixed(2)} this month. At the cap, extras (resources, projects, reviews) pause;
              studying keeps working.
            </span>
          </label>
          <label className="text-sm">
            <span className="font-medium">Weekly study target (minutes)</span>
            <input
              type="number"
              min={30}
              step={30}
              value={draft.weekly_target_minutes}
              onChange={(e) => setDraft({ ...draft, weekly_target_minutes: Number(e.target.value) })}
              className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2"
            />
          </label>
        </div>

        {/* Fifteen dropdowns that rarely change: folded away so the settings you do change are easy to find. */}
        <details className="mt-6">
          <summary className="cursor-pointer text-sm font-medium">Model per task (advanced)</summary>
          <p className="mt-1 text-xs text-muted">Opus 5.5 is the strongest ($4/$20 per million tokens); Sonnet 5.5 is half the price.</p>
          <div className="mt-3 grid gap-2">
            {PURPOSES.map(([key, label]) => (
              <div key={key} className="flex items-center justify-between gap-4 text-sm">
                <span>{label}</span>
                <select
                  value={draft.models[key]}
                  onChange={(e) => setDraft({ ...draft, models: { ...draft.models, [key]: e.target.value } })}
                  className="rounded-lg border border-border bg-surface px-2 py-1.5"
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

        <label className="mt-6 flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={draft.server_side_fallbacks}
            onChange={(e) => setDraft({ ...draft, server_side_fallbacks: e.target.checked })}
          />
          <span>
            <span className="font-medium">Refusal fallbacks</span>
            <span className="block text-xs text-muted">
              If Claude's safety checks decline a request (e.g. a security topic flagged by mistake), retry it
              automatically on another model.
            </span>
          </span>
        </label>

        <label className="mt-4 flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={draft.auto_find_resources}
            onChange={(e) => setDraft({ ...draft, auto_find_resources: e.target.checked })}
          />
          <span>
            <span className="font-medium">Find resources automatically</span>
            <span className="block text-xs text-muted">
              When you start a new topic, search the web for videos and articles in the background (roughly $0.05-0.10
              per topic).
            </span>
          </span>
        </label>

        <label className="mt-4 flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={draft.overnight_batches}
            onChange={(e) => setDraft({ ...draft, overnight_batches: e.target.checked })}
          />
          <span>
            <span className="font-medium">Overnight stock-up</span>
            <span className="block text-xs text-muted">
              When a session ends, write the next session's questions and lessons with the Batch API at half price.
              They're usually ready within the hour and collected automatically.
            </span>
          </span>
        </label>

        <label className="mt-4 block text-sm">
          <span className="font-medium">Questions written in parallel</span>
          <input
            type="number"
            min={1}
            max={8}
            value={draft.generation_concurrency}
            onChange={(e) => setDraft({ ...draft, generation_concurrency: Number(e.target.value) })}
            className="ml-3 w-20 rounded-lg border border-border bg-surface px-2 py-1"
          />
          <span className="mt-1 block text-xs text-muted">
            How many questions and lessons are prepared at once, ahead of when you need them. Higher is faster but may hit
            API rate limits. Takes effect after restarting the app.
          </span>
        </label>

        <div className="mt-6 flex items-center gap-3">
          <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending}>
            Save settings
          </Button>
          {save.isSuccess && <span className="text-sm text-good">Saved</span>}
          {save.error && <ErrorBox error={save.error} />}
        </div>
      </Card>

      <Card className="mt-6">
        <h2 className="font-semibold">Obsidian vault</h2>
        <p className="mt-1 text-sm text-muted">
          <code>{s?.vault_dir}</code>{' '}
          {s?.vault_exists ? <Badge tone="good">exists</Badge> : <Badge tone="warn">not created yet</Badge>}
        </p>
        {s?.vault_error && (
          <p className="mt-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm text-warn">{s.vault_error}</p>
        )}
        <p className="mt-2 text-sm text-muted">
          First time: in Obsidian choose <em>Open folder as vault</em> and pick this folder. After that, "Open in
          Obsidian" links work everywhere.
        </p>
        <label className="mt-3 flex items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={draft.vault_git_autocommit}
            onChange={(e) => setDraft({ ...draft, vault_git_autocommit: e.target.checked })}
          />
          Commit the vault to Git after each session (a free history and backup)
        </label>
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

function QuitCard() {
  const quit = useMutation({ mutationFn: () => api.post<{ stopping: boolean }>('/shutdown', { confirm: true }) })
  return (
    <Card className="mt-6">
      <h2 className="font-semibold">Quit</h2>
      <p className="mt-1 text-sm text-muted">
        Stops the tutor running on this Mac. Your progress is saved. To start it again, click <em>SWE Tutor</em> in the
        Dock or Applications.
      </p>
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
    mutationFn: () => api.post<Proposal>('/curriculum/research', { focus }),
    onSuccess: (p) => setSelected(new Set(p.new_topics.map((t) => t.id))),
  })
  const approve = useMutation({
    mutationFn: () =>
      api.post('/curriculum/approve', { topics: research.data!.new_topics.filter((t) => selected.has(t.id)) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['graph'] })
      research.reset()
    },
  })
  return (
    <Card className="mt-6">
      <h2 className="flex items-center gap-2 font-semibold">
        <FlaskConical className="h-4 w-4" /> Curriculum research
      </h2>
      <p className="mt-1 text-sm text-muted">
        Claude searches job postings, engineering blogs and roadmaps for skills founding engineers need that your
        curriculum is missing. Nothing is added until you approve it.
      </p>
      <div className="mt-3 flex gap-2">
        <input
          value={focus}
          onChange={(e) => setFocus(e.target.value)}
          placeholder="Optional focus, e.g. 'LLM inference infrastructure' or 'data engineering for ML'"
          className="flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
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
            <label key={t.id} className="flex gap-3 rounded-lg border border-border p-3 text-sm">
              <input
                type="checkbox"
                className="mt-1"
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
                <span className="block text-xs text-muted">Needs: {t.prereq_ids.join(', ') || 'nothing'}</span>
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
      {approve.isSuccess && <p className="mt-3 text-sm text-good">Added to your curriculum.</p>}
    </Card>
  )
}
