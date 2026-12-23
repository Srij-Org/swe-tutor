// Settings: how the app runs and looks, a section at a time (components/Sections.tsx). Each setting saves itself as you
// change it. What you're learning toward is in Plan.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BadgeCheck, Lightbulb, CheckCircle2, ChevronRight, Cpu, KeyRound, NotebookPen, Palette, Power, RefreshCw, Settings, SlidersHorizontal, Wallet } from 'lucide-react'
import { useId, useState } from 'react'
import { Link } from 'react-router'
import { api, type ClaudeCodeStatus, type Stats, type StatusData } from '../api'
import { PURPOSES } from '../labels'
import { Fold } from '../components/Fold'
import { ARMED, Badge, Button, Card, ErrorBox, LinkButton, Loading, NumberField, ProgressBar, SectionHeader, useTwoStep } from '../components/ui'
import { AppearanceToggles } from '../components/AppearanceToggles'
import { SETTINGS_SECTIONS } from '../components/nav'
import { SectionsPage } from '../components/Sections'
import { SavedNote, SaveError, SettingNumber, SettingToggle, WithSettings } from '../components/Setting'
import { isMac } from '../platform'
import { SETTLE_MS, useSetting, useSettings } from '../settings'
import { useCurrentSubject } from '../subject'
import { plural } from '../text'
import { ApiKeyForm, ApiKeySteps } from '../components/ApiKeyForm'
import { SpendCharts } from './Stats'
import { SubjectsCard } from '../components/SubjectsCard'
import { EgressCard } from '../components/EgressCard'
import { ThisSubjectCard } from '../components/ThisSubjectCard'
import { warnings } from '../components/warnings'

const useStatus = () => useQuery({ queryKey: ['status'], queryFn: () => api.get<StatusData>('/status') }).data

const PARTS = {
  claude: () => <><ApiKeyCard /><WithSettings><SubscriptionCard /></WithSettings></>,
  spending: () => <WithSettings><BudgetCard /><SpentCard /></WithSettings>,
  tutor: () => <WithSettings><TutorCard /></WithSettings>,
  obsidian: () => <WithSettings><VaultCard /></WithSettings>,
  subjects: () => <><WithSettings><ThisSubjectCard /></WithSettings><SubjectsCard /></>,
  appearance: AppearanceCard,
  about: AboutPart,
}

export function SettingsPage() {
  return (
    <SectionsPage
      icon={Settings}
      title="Settings"
      subtitle={
        <>
          How the app runs and looks, for all your subjects. What you're learning toward is in{' '}
          <Link to="/plan/rhythm" className="text-accent hover:underline">Plan</Link>.
        </>
      }
      sections={SETTINGS_SECTIONS}
      parts={PARTS}
      marks={new Map(warnings(useStatus()).map((w) => [w.to, w.tone]))}
    />
  )
}

function ApiKeyCard() {
  const qc = useQueryClient()
  const s = useStatus()
  const [newKey, setNewKey] = useState(false)
  const reload = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ api_key: boolean }>('/settings/reload-key'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['status'] }),
  })
  if (!s) return <Loading shape="section" />
  return (
    <Card>
      <SectionHeader
        icon={KeyRound}
        title="Claude API"
        action={s.api_key ? <Badge tone="good">connected</Badge> : <Badge tone="warn">no key</Badge>}
      />
      {s.api_key && !newKey ? (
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
          {!s.api_key && <ApiKeySteps />}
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
  )
}

/** The most Claude may cost in a month: across every subject, and in this one alone. */
function BudgetCard() {
  const s = useStatus()
  const { subject } = useCurrentSubject()
  const budget = useSetting('monthly_budget_usd', { wait: SETTLE_MS, affects: [['status'], ['stats']] })
  const limit = useSetting('subject_budget_usd', { wait: SETTLE_MS, affects: [['status']] })
  const own = s?.budget.subject
  return (
    <Card>
      <SectionHeader
        icon={Wallet}
        title="Budget"
        subtitle="The most you'll spend on Claude each month. At the limit, extras (resources, projects, reviews) pause; studying keeps working."
      />
      <div className="mt-5 grid gap-6 text-sm sm:grid-cols-2">
        <div>
          <p className="font-medium">Monthly budget (USD)</p>
          <p className="text-xs text-muted">Across all your subjects.</p>
          <div className="mt-2 flex items-center gap-3">
            <SettingNumber of={budget} label="Monthly budget (USD)" min={0} step="any" className="field w-32 px-3 py-2" />
            <SavedNote of={budget} />
          </div>
          <SaveError of={budget} className="mt-1.5" />
          {budget.value === 0 && (
            <p className="mt-1 text-xs text-warn">At $0 the budget is already reached: Claude does only what a session can't go without.</p>
          )}
          {s && budget.value > 0 && (
            <ProgressBar
              className="mt-3"
              value={Math.min(1, s.budget.spent / budget.value)}
              tone={s.budget.exceeded ? 'bad' : s.budget.warn ? 'warn' : 'accent'}
              label="Budget used this month"
            />
          )}
          {s && <p className="mt-2 text-xs text-muted">Spent ${s.budget.spent.toFixed(2)} this month.</p>}
        </div>
        {subject && (
          <div>
            <p className="font-medium">{subject.name}'s own limit (USD)</p>
            <p className="text-xs text-muted">Inside the budget. Empty: no limit of its own.</p>
            <div className="mt-2 flex items-center gap-3" onBlur={limit.settle}>
              <NumberField
                label={`${subject.name}'s own limit (USD)`}
                min={0.01}
                max={10_000}
                step="any"
                placeholder="No limit"
                value={limit.value}
                onChange={limit.set}
                onEmpty={() => limit.set(null)}
                onUnfinished={limit.pause}
                className="field w-32 px-3 py-2"
              />
              <SavedNote of={limit} />
            </div>
            <SaveError of={limit} className="mt-1.5" />
            {own && (
              <>
                {own.budget != null && (
                  <ProgressBar className="mt-3" value={Math.min(1, own.spent / own.budget)} label={`${subject.name} budget used this month`}
                    tone={own.exceeded ? 'bad' : own.warn ? 'warn' : 'accent'} />
                )}
                <p className="mt-2 text-xs text-muted">Spent ${own.spent.toFixed(2)} on {subject.name} this month.</p>
              </>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

/** What it went on. */
function SpentCard() {
  const stats = useQuery({ queryKey: ['stats'], queryFn: () => api.get<Stats>('/stats') })
  if (stats.data) return <Card><SpendCharts s={stats.data} stacked /></Card>
  return stats.error ? <ErrorBox error={stats.error} onRetry={() => stats.refetch()} /> : <Loading shape="section" />
}

function TutorCard() {
  const s = useStatus()
  const fallbacks = useSetting('server_side_fallbacks')
  const find = useSetting('auto_find_resources')
  const overnight = useSetting('overnight_batches')
  const parallel = useSetting('generation_concurrency', { wait: SETTLE_MS })
  const offered = useSettings().data!.models_available
  return (
    <Card>
      <SectionHeader icon={SlidersHorizontal} title="How the tutor works" subtitle="Which model does what, and what it does by itself." />
      {s?.shell === false && s.features?.includes('labs') && (
        <p className="mt-2 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm text-warn">
          Shell questions are off: there's no bash on this computer to run them in. On Windows, install Git for
          Windows (it includes Git Bash), then quit and reopen the tutor.
        </p>
      )}
      {/* A long list that rarely changes: folded away so the settings you do change are easy to find. */}
      <Fold name="models" className="group mt-4 border border-border p-4">
        <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
          <Cpu className="h-4 w-4 text-muted" /> Model per task (advanced)
          <ChevronRight className="ml-auto h-4 w-4 text-muted transition-transform duration-150 group-open:rotate-90" aria-hidden />
        </summary>
        <p className="mt-1 text-xs text-muted">Opus 5.5 is the strongest ($4/$20 per million tokens); Sonnet 5.5 is half the price.</p>
        <div className="mt-3 grid gap-2">
          {PURPOSES.map(([key, label]) => <ModelMenu key={key} purpose={key} label={label} offered={offered} />)}
        </div>
      </Fold>

      <div className="mt-4 grid gap-1 sm:grid-cols-2">
        <SettingToggle
          of={fallbacks}
          label="Refusal fallbacks"
          description="If Claude's safety checks decline a request (e.g. a security topic flagged by mistake), retry it automatically on another model."
        />
        <SettingToggle
          of={find}
          label="Find resources automatically"
          description="When you start a new topic, search the web for videos and articles in the background (roughly $0.05-0.10 per topic). Off: use Find resources on a topic's page when you want them."
        />
        <SettingToggle
          of={overnight}
          label="Overnight stock-up"
          description="When a session ends, write the next session's questions and lessons with the Batch API at half price. They're usually ready within the hour and collected automatically."
        />
      </div>

      <div className="mt-4 p-2 text-sm">
        <div className="flex flex-wrap items-center gap-3">
          <p className="font-medium">Questions written in parallel</p>
          <SettingNumber of={parallel} label="Questions written in parallel" whole min={1} max={8} className="field w-20 px-2 py-1" />
          <SavedNote of={parallel} />
        </div>
        <SaveError of={parallel} className="mt-1.5" />
        <p className="mt-1 text-xs text-muted">
          How many questions and lessons are prepared at once, ahead of when you need them. Higher is faster but may hit
          API rate limits. Takes effect after restarting the app.
        </p>
      </div>
    </Card>
  )
}

/** Which model does one task. */
function ModelMenu({ purpose, label, offered }: { purpose: string; label: string; offered: string[] }) {
  const id = useId()
  const models = useSetting('models')
  return (
    <div>
      <div className="flex items-center gap-4 text-sm">
        <label htmlFor={id} className="mr-auto">{label}</label>
        <SavedNote of={models} />
        <select id={id} value={models.value[purpose]} onChange={(e) => models.set({ ...models.value, [purpose]: e.target.value })} className="field px-2 py-1.5">
          {offered.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
      <SaveError of={models} />
    </div>
  )
}

function VaultCard() {
  const s = useStatus()
  const commit = useSetting('vault_git_autocommit')
  const sync = useMutation({ mutationFn: () => api.post<{ topics: number; concepts: number }>('/vault/sync'), meta: { inline: true } })
  const open = useMutation({ mutationFn: () => api.post('/vault/open', {}), meta: { inline: true } })
  return (
    <Card>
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
      <div className="mt-4 border-t border-border pt-3">
        <SettingToggle of={commit} label="Commit the vault to Git" description="After each session, for a free history and backup of your notes." />
      </div>
    </Card>
  )
}

function AppearanceCard() {
  return (
    <Card>
      <SectionHeader icon={Palette} title="Appearance" subtitle="How the app looks and sounds in this browser." />
      <div className="mt-4 grid gap-1 sm:grid-cols-2">
        <AppearanceToggles />
      </div>
    </Card>
  )
}

function AboutPart() {
  const s = useStatus()
  return (
    <>
      <Card>
        <SectionHeader
          icon={Lightbulb}
          title="How to use this app well"
          subtitle="What each part of the tutor is for, how to get the most from it, and the research on why it works."
          action={<LinkButton to="/guide" size="sm">Open the guide</LinkButton>}
        />
      </Card>
      {s?.egress && <EgressCard egress={s.egress} />}
      <QuitCard />
    </>
  )
}

function QuitCard() {
  const confirm = useTwoStep()
  const quit = useMutation({
    meta: { inline: true }, mutationFn: () => api.post<{ stopping: boolean }>('/shutdown', { confirm: true }) })
  return (
    <Card>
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
 * API credits (llm/claude_code.py). */
function SubscriptionCard() {
  const backend = useSetting('claude_backend', { affects: [['status']] })
  const fallback = useSetting('subscription_fallback')
  const cli = useQuery({ queryKey: ['claude-code'], queryFn: () => api.get<ClaudeCodeStatus>('/settings/claude-code') })
  const c = cli.data
  return (
    <Card>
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
        <SettingToggle
          of={{ ...backend, value: backend.value === 'subscription', set: (on) => backend.set(on ? 'subscription' : 'api') }}
          label="Use my Claude subscription"
          description="Each answer takes a few seconds longer than the API. Web searches for resources still use API credits."
        />
        <SettingToggle
          of={fallback}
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
