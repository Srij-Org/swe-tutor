// A change task (Codebases): add a feature, fix a bug or refactor the real code, as in a live
// coding interview. You tell the interviewer your plan first and answer their follow-up, then the
// editor opens on the real files. "Run tests" runs the repo's own tests and the task's hidden
// checks on your change in a sandbox (runner/repo_runner.py); it doesn't submit.
import clsx from 'clsx'
import { FilePlus, Play } from 'lucide-react'
import { lazy, Suspense, useState, type InputHTMLAttributes } from 'react'
import { api, type ChangeRun, type ItemPayload } from '../../api'
import { islandError } from '../Island'
import { AS_TYPED, Badge, Button } from '../ui'
import type { Draft } from './ItemInputs'

const CodeEditor = lazy(() => import('../CodeEditor'))

const LANGUAGES: Record<string, string> = { py: 'python', ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', json: 'json', md: 'markdown', go: 'go', rs: 'rust', java: 'java', rb: 'ruby', sql: 'sql', yaml: 'yaml', yml: 'yaml', css: 'css', html: 'html', sh: 'shell' }

const TASK_LABEL: Record<string, string> = { feature: 'Add a feature', bugfix: 'Fix a bug', refactor: 'Refactor' }

function language(path: string): string {
  return LANGUAGES[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'plaintext'
}

/** The files you've changed (or added), compared with the ones the task starts from. */
export function changedFiles(item: ItemPayload, d: Draft): Record<string, string> {
  const start = item.files ?? {}
  return Object.fromEntries(Object.entries(d.files ?? {}).filter(([path, text]) => text.replace(/\n+$/, '') !== (start[path] ?? '').replace(/\n+$/, '')))
}

export function ChangeTaskInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const answered = draft.answered ?? []
  if (draft.stage !== 'code' && !disabled) return <PlanStage item={item} draft={draft} setDraft={setDraft} answered={answered} />
  return <CodeStage item={item} draft={draft} setDraft={setDraft} disabled={disabled} answered={answered} />
}

function PlanStage({ item, draft, setDraft, answered }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; answered: { question: string; answer: string }[] }) {
  const [busy, setBusy] = useState(false)
  const tell = async (nextAnswered: { question: string; answer: string }[]) => {
    setBusy(true)
    try {
      const r = await api.post<{ follow_up: string | null }>(`/codebases/change/${item.id}/plan`, { plan: draft.plan ?? '', answered: nextAnswered })
      setDraft({ ...draft, answered: nextAnswered, asking: r.follow_up ?? undefined, reply: '', stage: r.follow_up ? 'plan' : 'code' })
    } catch (e) {
      islandError(e)
      setDraft({ ...draft, answered: nextAnswered, asking: undefined, stage: 'code' }) // never stuck behind the interviewer
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
        {item.task && <Badge tone="accent">{TASK_LABEL[item.task] ?? item.task}</Badge>}
        {item.minutes && <span>Aim for about {item.minutes} minutes, plan included.</span>}
      </p>
      <label className="block text-sm font-medium text-muted" htmlFor="change-plan">
        Your plan, as you'd say it to the interviewer: what you'll change and where, and how you'll know it works
      </label>
      <textarea
        {...AS_TYPED}
        id="change-plan"
        value={draft.plan ?? ''}
        disabled={!!draft.asking || busy}
        onChange={(e) => setDraft({ ...draft, plan: e.target.value })}
        rows={5}
        className="w-full rounded-lg border border-border bg-surface p-3 text-sm leading-relaxed outline-none focus:border-accent"
      />
      {answered.map((a) => (
        <div key={a.question} className="space-y-1 border-l-2 border-border pl-3 text-sm">
          <p className="text-muted">Interviewer: {a.question}</p>
          <p>{a.answer}</p>
        </div>
      ))}
      {draft.asking ? (
        <div className="space-y-2 border-l-2 border-accent pl-3">
          <p className="text-sm">
            <span className="eyebrow mr-2 text-accent">interviewer</span>
            {draft.asking}
          </p>
          <textarea
            {...AS_TYPED}
            aria-label="Your answer to the interviewer"
            value={draft.reply ?? ''}
            disabled={busy}
            onChange={(e) => setDraft({ ...draft, reply: e.target.value })}
            rows={3}
            className="w-full rounded-lg border border-border bg-surface p-3 text-sm leading-relaxed outline-none focus:border-accent"
          />
          <Button size="sm" loading={busy} disabled={!draft.reply?.trim()} onClick={() => tell([...answered, { question: draft.asking!, answer: draft.reply!.trim() }])}>
            Answer
          </Button>
        </div>
      ) : (
        <Button size="sm" loading={busy} disabled={!draft.plan?.trim()} onClick={() => tell(answered)}>
          Tell the interviewer
        </Button>
      )}
    </div>
  )
}

function CodeStage({ item, draft, setDraft, disabled, answered }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean; answered: { question: string; answer: string }[] }) {
  const files = draft.files ?? item.files ?? {}
  const paths = Object.keys(files)
  const [open, setOpen] = useState(paths[0] ?? '')
  const [adding, setAdding] = useState('')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<ChangeRun | null>(null)
  const changed = changedFiles(item, { ...draft, files })
  const run = async () => {
    setRunning(true)
    try {
      setResult(await api.post<ChangeRun>(`/codebases/change/${item.id}/run`, { files: changed }))
    } catch (e) {
      islandError(e)
    } finally {
      setRunning(false)
    }
  }
  const add = () => {
    const path = adding.trim().replace(/^\.?\//, '')
    if (!path || path in files) return
    setDraft({ ...draft, files: { ...files, [path]: '' } })
    setOpen(path)
    setAdding('')
  }
  return (
    <div className="space-y-3">
      {draft.plan && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted">Your plan{answered.length > 0 && ' and the interviewer’s questions'}</summary>
          <p className="mt-2 whitespace-pre-wrap">{draft.plan}</p>
          {answered.map((a) => (
            <p key={a.question} className="mt-2 text-muted">
              {a.question} <span className="text-text">{a.answer}</span>
            </p>
          ))}
        </details>
      )}
      <FilesEditor files={files} changed={changed} open={open} onOpen={setOpen} disabled={disabled}
        onChange={(path, text) => setDraft({ ...draft, files: { ...files, [path]: text } })} />
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={run} loading={running} disabled={Object.keys(changed).length === 0}>
            <Play className="h-3.5 w-3.5" /> Run tests
          </Button>
          <input
            {...(AS_TYPED as unknown as InputHTMLAttributes<HTMLInputElement>)}
            aria-label="New file path"
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && add()}
            placeholder="app/new_file.py"
            className="w-48 rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs outline-none focus:border-accent"
          />
          <Button size="sm" variant="ghost" onClick={add} disabled={!adding.trim()}>
            <FilePlus className="h-3.5 w-3.5" /> Add file
          </Button>
          <span className="text-xs text-muted">Runs the repo's tests and hidden checks on your change. Doesn't submit.</span>
        </div>
      )}
      {result && !disabled && <ChangeResult run={result} diff={result.diff} />}
    </div>
  )
}

/** Files as tabs (a dot on the ones you've changed) over an editor on the open one. */
export function FilesEditor({ files, changed, open, onOpen, onChange, disabled }: {
  files: Record<string, string>
  changed: Record<string, string>
  open: string
  onOpen: (path: string) => void
  onChange: (path: string, text: string) => void
  disabled: boolean
}) {
  return (
    <>
      <div role="tablist" aria-label="Files" className="flex flex-wrap items-center gap-1 border-b border-border">
        {Object.keys(files).map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={p === open}
            onClick={() => onOpen(p)}
            className={clsx('-mb-px border-b-2 px-2 py-1 font-mono text-xs', p === open ? 'border-accent text-text' : 'border-transparent text-muted hover:text-text')}
          >
            {p}
            {p in changed && <span className="ml-1 text-accent" aria-label="changed">•</span>}
          </button>
        ))}
      </div>
      {open && (
        <Suspense fallback={<div className="h-[420px] rounded-lg border border-border bg-surface-2" />}>
          <CodeEditor key={open} value={files[open] ?? ''} language={language(open)} onChange={(text) => onChange(open, text)} readOnly={disabled} height={420} />
        </Suspense>
      )}
    </>
  )
}

/** A debugging question: the failure as it happened, the failing test, the package to fix, Run
 * tests (doesn't submit), and the root cause in your words. */
export function DebugInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const files = draft.files ?? item.files ?? {}
  const [open, setOpen] = useState(Object.keys(files)[0] ?? '')
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<ChangeRun | null>(null)
  const changed = changedFiles(item, { ...draft, files })
  const run = async () => {
    setRunning(true)
    try {
      setResult(await api.post<ChangeRun>('/debug/run', { item_id: item.id, files: changed }))
    } catch (e) {
      islandError(e)
    } finally {
      setRunning(false)
    }
  }
  return (
    <div className="space-y-3">
      {item.traceback && (
        <div>
          <p className="mb-1 text-sm font-medium text-muted">What the tests print now</p>
          <pre className="max-h-64 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{item.traceback}</pre>
        </div>
      )}
      {item.test_file && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-muted">The failing test (test_debug.py)</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{item.test_file}</pre>
        </details>
      )}
      <FilesEditor files={files} changed={changed} open={open} onOpen={setOpen} disabled={disabled}
        onChange={(path, text) => setDraft({ ...draft, files: { ...files, [path]: text } })} />
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={run} loading={running} disabled={Object.keys(changed).length === 0}>
            <Play className="h-3.5 w-3.5" /> Run tests
          </Button>
          <span className="text-xs text-muted">Runs the failing test on your fix. Doesn't submit.</span>
        </div>
      )}
      {result && !disabled && <ChangeResult run={result} diff={result.diff} />}
      <label htmlFor={`cause-${item.id}`} className="block text-sm font-medium text-muted">
        {item.security
          ? 'The vulnerability: what let the attack through, and why your change stops it'
          : 'The root cause: where the bug was and why it caused this (not just what you changed)'}
      </label>
      <textarea
        {...AS_TYPED}
        id={`cause-${item.id}`}
        value={draft.text ?? ''}
        disabled={disabled}
        onChange={(e) => setDraft({ ...draft, files, text: e.target.value })}
        rows={3}
        className="w-full rounded-lg border border-border bg-surface p-3 text-sm outline-none focus:border-accent"
      />
    </div>
  )
}

/** What the tests said about a change, and the change as a diff. */
export function ChangeResult({ run, diff }: { run: Omit<ChangeRun, 'diff'>; diff?: string }) {
  return (
    <div className="space-y-2">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        {run.ran ? (
          <Badge tone={run.passed ? 'good' : 'bad'}>{run.passed ? 'Tests passed' : run.timed_out ? 'Tests timed out' : 'Tests failed'}</Badge>
        ) : (
          <Badge tone="warn">Tests not run</Badge>
        )}
        {run.error && <span className="text-muted">{run.error}</span>}
      </p>
      {run.output && (
        <pre className="max-h-60 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{run.output}</pre>
      )}
      {diff && (
        <details>
          <summary className="cursor-pointer text-sm text-muted">Your change</summary>
          <pre className="mt-1 max-h-80 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{diff}</pre>
        </details>
      )}
    </div>
  )
}
