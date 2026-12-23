import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BadgeCheck, Lightbulb, CheckCircle2, ChevronRight, Cpu, KeyRound, NotebookPen, Palette, Power, RefreshCw, Settings, SlidersHorizontal, Wallet } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, type ClaudeCodeStatus, type SettingsData, type Stats, type StatusData } from '../api'
import { PURPOSES } from '../labels'
import { Fold } from '../components/Fold'
import { ARMED, Badge, Button, Card, ErrorBox, LinkButton, Loading, NumberField, PAGE_NARROW, PageError, PageHeader, ProgressBar, SectionHeader, Toggle, useTwoStep } from '../components/ui'
import { AppearanceToggles } from '../components/AppearanceToggles'
import { island } from '../components/Island'
import { clearDraft, readDraft, writeDraft } from '../drafts'
import { isMac } from '../platform'
import { plural } from '../text'
import { ApiKeyForm, ApiKeySteps } from '../components/ApiKeyForm'
import { SpendCharts } from './Stats'
import { SubjectsCard } from '../components/SubjectsCard'
import { EgressCard } from '../components/EgressCard'
import { ThisSubjectCard } from '../components/ThisSubjectCard'


/** Settings edits not yet saved are kept under this draft key. */
const UNSAVED = 'settings'
/** The settings Save sends (About you saves itself; appearance is this browser's own). */
const SAVED_KEYS = ['models', 'monthly_budget_usd', 'server_side_fallbacks', 'claude_backend', 'subscription_fallback', 'vault_git_autocommit', 'auto_find_resources', 'overnight_batches', 'generation_concurrency'] as const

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
  const stats = useQuery({ queryKey: ['stats'], queryFn: () => api.get<Stats>('/stats') })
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
    meta: { inline: true },
    mutationFn: () => api.post<{ api_key: boolean }>('/settings/reload-key'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['status'] }),
  })
  const sync = useMutation({ mutationFn: () => api.post<{ topics: number; concepts: number }>('/vault/sync'), meta: { inline: true } })
  const open = useMutation({ mutationFn: () => api.post('/vault/open', {}), meta: { inline: true } })

  if (settings.error) return <PageError error={settings.error} onRetry={() => settings.refetch()} />
  if (settings.isLoading || status.isLoading || !draft) return <Loading width={PAGE_NARROW} />
  const s = status.data

  return (
    <div className={PAGE_NARROW}>
      <PageHeader
        icon={Settings}
        title="Settings"
        subtitle={
          <>
            The subject you're in first, then what's shared by all of them: Claude, spending, models, your vault and how
            the app looks. What you're learning toward is in <Link to="/plan" className="text-accent hover:underline">Plan</Link>.
          </>
        }
      />

      {s?.mode !== 'cloud' && <ThisSubjectCard status={s} limit={saved?.subject_budget_usd ?? null} />}
      <p className="eyebrow mb-3 text-faint">Across all your subjects</p>
      <Card className="mb-6">
        <SectionHeader
          icon={Lightbulb}
          title="How to use this app well"
          subtitle="What each part of the tutor is for, how to get the most from it, and the research on why it works."
          action={<LinkButton to="/guide" size="sm">Open the guide</LinkButton>}
        />
      </Card>

      <Card>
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
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={() => reload.mutate()} loading={reload.isPending}>
            <RefreshCw className="h-4 w-4" /> Reload key from .env
          </Button>
          {reload.data && (
            <span role="status" className={clsx('text-sm', reload.data.api_key ? 'text-good' : 'text-bad')}>
              {reload.data.api_key ? 'Found a key in .env.' : 'No key in .env yet.'}
            </span>
          )}
        </div>
        {reload.error && <div className="mt-3"><ErrorBox error={reload.error} /></div>}
      </Card>

      {s?.mode !== 'cloud' && (
        <SubscriptionCard
          on={draft.claude_backend === 'subscription'}
          fallback={draft.subscription_fallback}
          onChange={(on, fallback) => setDraft({ ...draft, claude_backend: on ? 'subscription' : 'api', subscription_fallback: fallback })}
        />
      )}

      {s?.mode !== 'cloud' && <SubjectsCard />}

      <Card className="mt-6">
        <SectionHeader icon={Wallet} title="Spending" subtitle="What Claude costs, and the most you'll spend on it each month." />
        <label className="mt-4 block border border-border p-4 text-sm">
          <span className="font-medium">Monthly budget (USD)</span>
          <NumberField
            label="Monthly budget (USD)"
            min={0}
            value={draft.monthly_budget_usd}
            onChange={(n) => setDraft({ ...draft, monthly_budget_usd: n })}
            className="field mt-1 w-full px-3 py-2"
          />
          {draft.monthly_budget_usd === 0 && (
            <span className="mt-1 block text-xs text-warn">At $0 the budget is already reached: Claude does only what a session can't go without.</span>
          )}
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
        {stats.data && <SpendCharts s={stats.data} stacked />}
      </Card>

      <Card className="mt-6">
        <SectionHeader icon={SlidersHorizontal} title="How the tutor works" subtitle="Which model does what, and what it does by itself." />
        {s?.shell === false && s.features?.includes('labs') && (
          <p className="mt-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm text-warn">
            Shell questions are off: there's no bash on this computer to run them in. On Windows, install Git for
            Windows (it includes Git Bash), then quit and reopen the tutor.
          </p>
        )}
        {/* Fifteen dropdowns that rarely change: folded away so the settings you do change are easy to find. */}
        <Fold name="models" className="group mt-4 border border-border p-4">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
            <Cpu className="h-4 w-4 text-muted" /> Model per task (advanced)
            <ChevronRight className="ml-auto h-4 w-4 text-muted transition-transform duration-150 group-open:rotate-90" aria-hidden />
          </summary>
          <p className="mt-1 text-xs text-muted">Opus 5.5 is the strongest ($4/$20 per million tokens); Sonnet 5.5 is half the price.</p>
          <div className="mt-3 grid gap-2">
            {PURPOSES.map(([key, label]) => (
              <label key={key} className="flex items-center justify-between gap-4 text-sm">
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
              </label>
            ))}
          </div>
        </Fold>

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
        </div>

        <label className="mt-4 block p-2 text-sm">
          <span className="font-medium">Questions written in parallel</span>
          <NumberField
            label="Questions written in parallel"
            min={1}
            max={8}
            value={draft.generation_concurrency}
            onChange={(n) => setDraft({ ...draft, generation_concurrency: n })}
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
        {s?.vault_obsidian && (
          <p className="mt-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm text-warn">{s.vault_obsidian}</p>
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
        {(sync.error || open.error) && <div className="mt-3"><ErrorBox error={sync.error ?? open.error} /></div>}
      </Card>

      {s?.egress && s.mode !== 'cloud' && <EgressCard egress={s.egress} />}

      <Card className="mt-6">
        <SectionHeader icon={Palette} title="Appearance" subtitle="How the app looks and sounds in this browser. Applies at once." />
        <div className="mt-4 grid gap-1 sm:grid-cols-2">
          <AppearanceToggles />
        </div>
      </Card>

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
            Stops the tutor running on this computer. Your progress is saved. To start it again, open it{' '}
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
          <Power className="h-4 w-4" /> {confirm.armed ? 'Click again to quit' : 'Quit the tutor'}
        </Button>
      )}
      {quit.error != null && <div className="mt-3"><ErrorBox error={quit.error} /></div>}
    </Card>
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
          Claude Code isn't installed on this computer. Install it from{' '}
          <a href="https://claude.com/claude-code" target="_blank" rel="noreferrer" className="text-accent underline-offset-4 hover:underline">
            claude.com/claude-code
          </a>
          , sign in, then press Check again.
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
