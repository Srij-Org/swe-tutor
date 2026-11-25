// An AI-allowed coding round (engine/interview.py is_ai_round, llm/interview.py grade_ai_round): a
// small project to change with an AI assistant beside you. Asking the assistant is allowed and never
// a hint; you're marked on how you split the task, steer the assistant, check its work (your runs of
// the tests count) and explain the result, and the hidden tests cap the mark. The assistant panel
// also opens in a company's coding drill when its interviews allow AI.
import { Play } from 'lucide-react'
import { useState } from 'react'
import { api, errorText, type AiRoundInfo, type ChangeRun, type ItemPayload } from '../../api'
import { TutorPanel, useTutor } from '../Tutor'
import { AS_TYPED, Badge, Button } from '../ui'
import { ChangeResult, changedFiles, FilesEditor } from './ChangeTaskInput'
import type { Draft } from './ItemInputs'

/** The project as the assistant sees it: every file, headed by its path. */
export function projectText(files: Record<string, string>): string {
  return Object.entries(files)
    .map(([path, text]) => `# ${path}\n${text}`)
    .join('\n\n')
}

/** What an AI round sends when you submit: the files you changed and your explanation. */
export function aiRoundResponse(item: ItemPayload, draft: Draft): Record<string, unknown> {
  return { files: changedFiles(item, draft), text: draft.text ?? '' }
}

/** The AI assistant: the `pair:` chat thread, sent your code (or project) with each message. */
export function AiAssistant({ itemId, draft, onClose }: { itemId: number; draft: string; onClose: () => void }) {
  const pair = useTutor(`pair:${itemId}`, true)
  return (
    <div className="h-80 border border-border">
      <TutorPanel
        tutor={pair}
        draft={draft}
        title="AI assistant"
        intro="Your coding assistant for this round: ask it to explain the code, plan with you, or write and change code. It sees your files as they are now, but not the hidden tests."
        placeholder="Ask the AI assistant: explain, plan, or write code…"
        note="Allowed in this round, and never a hint. You're marked on how you direct it and check its work, not on whether you use it."
        onClose={onClose}
        takeFocus
      />
    </div>
  )
}

type Run = Omit<ChangeRun, 'diff' | 'returncode'> & { count: { passed: number; total: number }; runs: number }

/** The project's files to edit, its visible tests (and any of yours) to run, and your explanation. */
export function AiRoundAnswer({
  item,
  info,
  sessionId,
  draft,
  setDraft,
  disabled,
}: {
  item: ItemPayload
  info: AiRoundInfo
  sessionId: number
  draft: Draft & { own_tests?: string }
  setDraft: (d: Draft & { own_tests?: string }) => void
  disabled: boolean
}) {
  const withFiles = { ...item, files: info.files }
  const files = draft.files ?? info.files
  const [open, setOpen] = useState(Object.keys(files).find((p) => !p.endsWith('__init__.py')) ?? Object.keys(files)[0] ?? '')
  const [running, setRunning] = useState(false)
  const [run, setRun] = useState<Run | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const changed = changedFiles(withFiles, { ...draft, files })
  const runTests = async () => {
    setRunning(true)
    setRunError(null)
    try {
      setRun(await api.post<Run>(`/sessions/${sessionId}/ai-round/run`, { files: changed, tests: draft.own_tests ?? '' }))
    } catch (e) {
      setRunError(errorText(e))
    } finally {
      setRunning(false)
    }
  }
  return (
    <div className="space-y-3">
      <FilesEditor
        files={files}
        changed={changed}
        open={open}
        onOpen={setOpen}
        disabled={disabled}
        onChange={(path, text) => setDraft({ ...draft, files: { ...files, [path]: text } })}
      />
      <details className="text-sm">
        <summary className="cursor-pointer font-medium text-muted">The visible tests</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{info.example_tests}</pre>
      </details>
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-muted">Your own tests (pytest, run with the visible ones)</span>
        <textarea
          aria-label="Your own tests"
          className="field w-full px-3 py-2 font-mono text-xs"
          rows={4}
          value={draft.own_tests ?? ''}
          onChange={(e) => setDraft({ ...draft, files, own_tests: e.target.value })}
          disabled={disabled}
          placeholder={'def test_edge_case():\n    ...'}
          {...AS_TYPED}
        />
      </label>
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <Button size="sm" onClick={runTests} loading={running}>
            <Play className="h-3.5 w-3.5" /> Run tests
          </Button>
          <span>Doesn't submit. How you check your work is marked; hidden tests decide whether it works.</span>
        </div>
      )}
      {runError && <p className="text-sm text-bad">{runError}</p>}
      {run && !disabled && (
        <div className="space-y-1">
          <p className="flex items-center gap-2 text-xs text-muted">
            <Badge>
              {run.count.passed}/{run.count.total} passed
            </Badge>
            Run {run.runs} this round
          </p>
          <ChangeResult run={{ ...run, returncode: null }} />
        </div>
      )}
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-muted">Your explanation</span>
        <textarea
          aria-label="Your explanation"
          className="field w-full px-3 py-2 text-sm"
          rows={4}
          value={draft.text ?? ''}
          onChange={(e) => setDraft({ ...draft, files, text: e.target.value })}
          disabled={disabled}
          placeholder="What you changed and why, how you checked it, and what you'd still worry about"
          {...AS_TYPED}
        />
      </label>
    </div>
  )
}
