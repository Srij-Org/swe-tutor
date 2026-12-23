import clsx from 'clsx'
import { Play, RotateCcw } from 'lucide-react'
import { lazy, useId, type InputHTMLAttributes } from 'react'
import { api, type ItemPayload, type PromptCaseResult, type SqlRun } from '../../api'
import { onRadioArrows, radioStop } from '../../focus'
import { plural } from '../../text'
import { timed } from '../../waits'
import { INLINE, Markdown } from '../Markdown'
import { OnDemand } from '../OnDemand'
import { AS_TYPED, Button } from '../ui'
import { Waiting } from '../Waiting'
import { MathTextarea } from '../math/MathTextarea'
import { ChangeTaskInput, changedFiles, DebugInput } from './ChangeTaskInput'
import { Ran, useRun } from './useRun'

export type Draft = {
  /** A planted bug: the line picked (1-based within the code shown). */
  line?: number
  choice?: number
  reason?: number
  /** A contrast: the idea picked for each situation, by index. */
  answers?: number[]
  output?: string
  lines?: string[]
  code?: string
  text?: string
  /** A change task: your plan, the interviewer's follow-ups you answered (and the one asked now,
   * with your reply so far), the files as you've edited them, and whether the editor is open. */
  plan?: string
  answered?: { question: string; answer: string }[]
  asking?: string
  reply?: string
  files?: Record<string, string>
  stage?: 'plan' | 'code'
}

/** Kinds answered by writing code in the editor (Python, or the item's language; tests decide). */
export const CODE_KINDS = ['code', 'modify', 'fix']

export function initialDraft(item: ItemPayload): Draft {
  if (CODE_KINDS.includes(item.kind)) return { code: item.starter_code ?? '' }
  if (item.kind === 'change') return { files: { ...(item.files ?? {}) }, stage: 'plan', plan: '', answered: [] }
  if (item.kind === 'parsons' || item.kind === 'trace') return { lines: [] }
  return {}
}

export function hasAnswer(item: ItemPayload, d: Draft): boolean {
  switch (item.kind) {
    case 'mcq':
      return d.choice !== undefined
    case 'two_tier':
      return d.choice !== undefined && d.reason !== undefined
    case 'contrast':
      return (item.cases ?? []).length > 0 && (item.cases ?? []).every((_, i) => d.answers?.[i] !== undefined)
    case 'predict_output':
      return !!d.output?.trim()
    case 'parsons':
    case 'trace':
      return (d.lines?.length ?? 0) === (item.lines?.length ?? 0) && (d.lines?.length ?? 0) > 0
    case 'planted_bug':
      return d.line !== undefined && !!d.text?.trim()
    case 'change':
      return d.stage === 'code' && Object.keys(changedFiles(item, d)).length > 0
    case 'debug':
      return Object.keys(changedFiles(item, d)).length > 0 && !!d.text?.trim()
    case 'code':
    case 'modify':
    case 'fix':
      return !!d.code?.trim() && d.code !== item.starter_code
    default:
      return !!d.text?.trim()
  }
}

/** An answer you gave, back in its answer box (the reverse of toResponse). */
export function answeredDraft(item: ItemPayload, r: Record<string, unknown>): Draft {
  const start = initialDraft(item)
  const draft = { ...start, ...r } as Draft
  if (r.files) draft.files = { ...(item.files ?? {}), ...(r.files as Record<string, string>) } // only changed files are sent
  if (item.kind === 'debug') draft.text = r.root_cause as string | undefined
  if (item.kind === 'change') draft.answered = (r.follow_ups as Draft['answered']) ?? []
  return draft
}

/** The response body the API expects for this kind. */
export function toResponse(item: ItemPayload, d: Draft): Record<string, unknown> {
  switch (item.kind) {
    case 'mcq':
      return { choice: d.choice }
    case 'two_tier':
      return { choice: d.choice, reason: d.reason }
    case 'contrast':
      return { answers: (item.cases ?? []).map((_, i) => d.answers?.[i] ?? null) }
    case 'predict_output':
      return { output: d.output ?? '' }
    case 'parsons':
    case 'trace':
      return { lines: d.lines ?? [] }
    case 'planted_bug':
      return { line: d.line, text: d.text ?? '' }
    case 'change':
      return { plan: d.plan ?? '', follow_ups: d.answered ?? [], files: changedFiles(item, d) }
    case 'debug':
      return { files: changedFiles(item, d), root_cause: d.text ?? '' }
    case 'code':
    case 'modify':
    case 'fix':
      return { code: d.code ?? '' }
    default:
      return { text: d.text ?? '' }
  }
}

/** Plain-text version of the draft, sent to the tutor as context. */
export function draftText(item: ItemPayload, d: Draft): string {
  if (item.kind === 'mcq') return d.choice !== undefined ? `Leaning towards: ${item.choices?.[d.choice]}` : ''
  if (item.kind === 'two_tier') {
    const answer = d.choice !== undefined ? `Leaning towards: ${item.choices?.[d.choice]}` : ''
    return d.reason !== undefined ? `${answer}\nBecause: ${item.reasons?.[d.reason]}` : answer
  }
  if (item.kind === 'contrast')
    return (item.cases ?? []).map((c, i) => `${c} -> ${d.answers?.[i] !== undefined ? item.choices?.[d.answers[i]] : '?'}`).join('\n')
  if (item.kind === 'parsons' || item.kind === 'trace') return (d.lines ?? []).join('\n')
  if (item.kind === 'planted_bug' && d.line !== undefined)
    return `Suspect line ${(item.first_line ?? 1) + d.line - 1}: ${item.lines?.[d.line - 1] ?? ''}\n${d.text ?? ''}`
  if (item.kind === 'change') return d.plan ?? ''
  return d.output ?? d.code ?? d.text ?? ''
}

/** What earns the marks, for each kind of question: shown with every question, so it's never a
 * guess whether an explanation is wanted (a "what does it print?" marks only the output). */
const MARKED: Record<string, string> = {
  mcq: 'Pick one option.',
  two_tier: 'Pick an answer, then the reason it holds. Both are marked.',
  contrast: 'Match each situation to the idea it calls for: marked on how many you match.',
  predict_output: 'Only the output is marked: type exactly what it prints, line for line. No explanation needed.',
  numeric: 'Only the value is marked: a number or expression. No working needed.',
  parsons: 'Put every line in order; any order that behaves the same counts.',
  code: 'Marked by the tests: run them as often as you like.',
  modify: 'Marked by the tests: run them as often as you like.',
  fix: 'Marked by the tests: run them as often as you like.',
  shell: 'Marked by checking the folder after your commands run.',
  short: 'Marked on the key ideas the question asks for, in your own words. A sentence or two is enough.',
  scenario: 'Marked on the key points of your reasoning: the decision and why.',
  design: 'Marked on the substance (requirements, design, tradeoffs, risks) and on being clear enough to act on.',
  critique: "Marked on the problems you spot in how the study backs its claim, why each matters, and what would test it properly.",
  argue: 'Marked on a clear position, the best evidence for and against it, its limits, and being easy to follow. Any side you can defend earns full marks.',
  review_diff: 'Marked on the problems you find and why each matters.',
  prompt: 'Your prompt is run on hidden examples: marked on how many it gets right.',
  delegate: 'An agent implements your spec without seeing the tests: marked on the tests its code passes.',
  locate: 'Only the place is marked: the file, or file:function. The right file alone is partly right.',
  trace: 'Put the steps in the order the code runs them: only that order counts.',
  impact: 'Marked on what breaks and why: the code that uses it, and how its behaviour changes.',
  planted_bug: 'Pick the changed line (half the marks), then say what it breaks. The wrong line scores nothing.',
  change: "Marked on your plan and your change, point by point. The repo's tests and hidden checks run on it: failing them means it isn't right yet.",
}

/** The same in a maths topic, where judging and building an argument means a proof. */
const MARKED_MATHS: Record<string, string> = {
  scenario: 'Marked on your method, the key step and the conclusion. Any correct route earns full marks.',
  critique: 'Marked on whether you find where the argument first goes wrong, and say why.',
  argue: 'Marked on a sound strategy and each essential step justified. Any correct proof earns full marks.',
}

export function markedFor(kind: string, maths = false): string | undefined {
  return (maths ? MARKED_MATHS[kind] : undefined) ?? MARKED[kind]
}

const MATHS_PLACEHOLDER: Record<string, string> = {
  scenario: 'Your method, step by step, and the answer…',
  critique: 'Is the argument right? The first step that fails, and why…',
  argue: 'What you’re assuming → each step and its reason → the conclusion…',
}

/** A list of options to pick one of; after answering, the right one is green and a wrong pick red. */
function Options({
  label = 'Choices',
  options,
  chosen,
  correct,
  labels,
  disabled,
  onChoose,
  keysActive = true,
}: {
  /** What's being picked, for a screen reader (a two-part question has two lists). */
  label?: string
  options: string[]
  chosen?: number
  correct?: number
  labels: string
  disabled: boolean
  onChoose: (i: number) => void
  /** Whether the letter keys pick from this list now (dimmed when they don't). */
  keysActive?: boolean
}) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={(e) => onRadioArrows(e, onChoose)} className="space-y-2">
      {options.map((c, i) => {
        const picked = chosen === i
        const isCorrect = correct === i
        const isWrongChoice = correct !== undefined && picked && !isCorrect
        return (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={picked}
            tabIndex={radioStop(i, chosen)}
            disabled={disabled}
            onClick={() => onChoose(i)}
            className={clsx(
              'flex w-full items-start gap-3 rounded-lg border px-4 py-3 text-left',
              'transition-[transform,background-color,border-color,box-shadow] duration-150',
              isCorrect && 'animate-celebrate border-good bg-good-soft shadow-card',
              isWrongChoice && 'border-bad bg-bad-soft',
              !isCorrect && !isWrongChoice && picked && 'animate-press border-accent bg-accent-soft shadow-card',
              !isCorrect && !isWrongChoice && !picked && 'border-border',
              !isCorrect && !isWrongChoice && !picked && !disabled && 'hover:-translate-y-px hover:border-accent/40 hover:bg-surface-2 hover:shadow-card',
              disabled && 'cursor-default',
            )}
          >
            <kbd
              className={clsx(
                'mt-0.5 transition-colors',
                !keysActive && !disabled && 'opacity-40',
                isCorrect ? 'border-good bg-good text-bg' : isWrongChoice ? 'border-bad bg-bad text-bg' : picked && 'border-accent bg-accent text-accent-fg',
              )}
            >
              {labels[i]}
            </kbd>
            <Markdown className="prose-sm! [&_p]:my-0">{c}</Markdown>
          </button>
        )
      })}
    </div>
  )
}

// Monaco is large: load it only when a coding question appears.
const CodeEditor = lazy(() => import('../CodeEditor'))

const LETTERS = 'ABCDE'

export function ItemInput({
  item,
  draft,
  setDraft,
  disabled,
  correctChoice,
  correctReason,
  correctCases,
  caseWhy,
  topic,
  pickingReason = false,
  onPickAnswer,
}: {
  item: ItemPayload
  draft: Draft
  setDraft: (d: Draft) => void
  disabled: boolean
  correctChoice?: number
  correctReason?: number
  /** A contrast, once answered: the right idea for each situation, and what decides it. */
  correctCases?: number[]
  caseWhy?: string[]
  /** For the maths symbols most used in this topic. */
  topic?: { id: string; track_id: string; maths?: boolean }
  /** Two-tier: the letter keys pick the reason (an answer is picked), not the answer. */
  pickingReason?: boolean
  /** Two-tier: an answer was clicked again, to change it. */
  onPickAnswer?: () => void
}) {
  const box = useId() // ties the box to its label
  switch (item.kind) {
    case 'mcq':
      return (
        <Options
          options={item.choices ?? []}
          chosen={draft.choice}
          correct={correctChoice}
          labels={LETTERS}
          disabled={disabled}
          onChoose={(i) => setDraft({ choice: i })}
        />
      )
    case 'two_tier':
      return (
        <div className="space-y-4">
          <Options
            label="Answer"
            options={item.choices ?? []}
            chosen={draft.choice}
            correct={correctChoice}
            labels={LETTERS}
            disabled={disabled}
            keysActive={!pickingReason}
            onChoose={(i) => {
              if (i === draft.choice) onPickAnswer?.()
              setDraft({ ...draft, choice: i })
            }}
          />
          <div>
            <p className="mb-2 text-sm font-medium">
              Why?{' '}
              {!disabled && (
                <span className="font-normal text-muted">
                  {pickingReason ? (
                    <>
                      Keys A–E now pick the reason · <kbd>Esc</kbd> to change the answer
                    </>
                  ) : (
                    'Pick an answer first, then the reason'
                  )}
                </span>
              )}
            </p>
            <Options
              label="Reason"
              options={item.reasons ?? []}
              chosen={draft.reason}
              correct={correctReason}
              labels={LETTERS}
              disabled={disabled}
              keysActive={pickingReason}
              onChoose={(i) => setDraft({ ...draft, reason: i })}
            />
          </div>
        </div>
      )
    case 'contrast':
      return <ContrastInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} correct={correctCases} why={caseWhy} />
    case 'predict_output':
      return (
        <div>
          <label htmlFor={box} className="mb-1 block text-sm font-medium text-muted">The output</label>
          <textarea
            {...AS_TYPED}
            id={box}
            value={draft.output ?? ''}
            disabled={disabled}
            onChange={(e) => setDraft({ output: e.target.value })}
            rows={4}
            spellCheck={false}
            className="w-full rounded-lg border border-border bg-surface p-3 font-mono text-sm outline-none focus:border-accent"
          />
        </div>
      )
    case 'parsons':
    case 'trace':
      return <ParsonsInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'planted_bug':
      return <PlantedBugInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'locate':
      return (
        <div>
          <label className="mb-1 block text-sm font-medium text-muted">Where: a file, or file:function</label>
          <input
            {...(AS_TYPED as unknown as InputHTMLAttributes<HTMLInputElement>)}
            aria-label="Where in the code"
            value={draft.text ?? ''}
            disabled={disabled}
            onChange={(e) => setDraft({ text: e.target.value })}
            placeholder="src/app/orders.py:place_order"
            className="w-full rounded-lg border border-border bg-surface p-3 font-mono text-sm outline-none focus:border-accent"
          />
        </div>
      )
    case 'code':
    case 'modify':
    case 'fix':
      return <CodeInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'shell':
      return <ShellInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'sql':
      return <SqlInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'debug':
      return <DebugInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'change':
      return <ChangeTaskInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'prompt':
      return <PromptInput item={item} draft={draft} setDraft={setDraft} disabled={disabled} />
    case 'delegate':
      return (
        <div className="space-y-3">
          {item.starter_code && (
            <div>
              <p className="mb-1 text-sm font-medium text-muted">The interface to specify</p>
              <pre className="rounded-lg bg-[var(--code-bg)] p-3 font-mono text-sm text-[var(--code-text)]">{item.starter_code}</pre>
            </div>
          )}
          <label htmlFor={box} className="block text-sm font-medium text-muted">
            Your spec for the agent: it sees only this, never the tests
          </label>
          <textarea
            {...AS_TYPED}
            id={box}
            value={draft.text ?? ''}
            disabled={disabled}
            onChange={(e) => setDraft({ text: e.target.value })}
            rows={10}
            placeholder="Goal, inputs and outputs, the cases that matter, what to do when…"
            className="w-full rounded-lg border border-border bg-surface p-3 font-mono text-sm leading-relaxed outline-none focus:border-accent"
          />
        </div>
      )
    case 'numeric':
      return (
        <div>
          <label htmlFor={box} className="mb-1 block text-sm font-medium text-muted">Your answer</label>
          <MathTextarea
            id={box}
            value={draft.text ?? ''}
            disabled={disabled}
            onChange={(text) => setDraft({ text })}
            topic={topic}
            rows={1}
            placeholder="A number or expression: 0.25, 3/4, sqrt(2)/2, 2^10…"
            className="w-full rounded-lg border border-border bg-surface p-3 font-mono text-sm outline-none focus:border-accent"
          />
        </div>
      )
    default:
      return (
        <div>
          <MathTextarea
            aria-label="Your answer"
            value={draft.text ?? ''}
            disabled={disabled}
            onChange={(text) => setDraft({ text })}
            topic={topic}
            rows={item.kind === 'design' || item.kind === 'argue' ? 14 : item.kind === 'scenario' || item.kind === 'critique' ? 9 : 5}
            placeholder={
              topic?.maths && item.kind in MATHS_PLACEHOLDER
                ? MATHS_PLACEHOLDER[item.kind]
                : item.kind === 'design'
                ? 'Requirements → high-level design → data model → tradeoffs → failure modes…'
                : item.kind === 'argue'
                  ? 'Your position → the best evidence for it → the strongest objection, answered → what we still don’t know…'
                  : item.kind === 'critique'
                    ? 'Does the claim follow? What in the study gets in the way, and what would test it properly…'
                    : 'Your answer, in your own words…'
            }
            className="w-full rounded-lg border border-border bg-surface p-3 text-sm leading-relaxed outline-none focus:border-accent"
          />
          <p className="mt-1 text-right text-xs text-muted">{(draft.text ?? '').trim().split(/\s+/).filter(Boolean).length} words</p>
        </div>
      )
  }
}

/** A real function with one line changed: pick the line, then say what it breaks. */
function PlantedBugInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const first = item.first_line ?? 1
  const box = useId()
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="The changed line" onKeyDown={(e) => onRadioArrows(e, (i) => setDraft({ ...draft, line: i + 1 }))} className="overflow-x-auto rounded-lg bg-[var(--code-bg)] py-2 font-mono text-compact leading-6 text-[var(--code-text)]">
        {(item.lines ?? []).map((line, i) => {
          const picked = draft.line === i + 1
          return (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={picked}
              tabIndex={radioStop(i, draft.line === undefined ? undefined : draft.line - 1)}
              aria-label={`Line ${first + i}`}
              disabled={disabled}
              onClick={() => setDraft({ ...draft, line: i + 1 })}
              className={clsx('flex w-full text-left whitespace-pre', picked ? 'bg-accent-soft' : !disabled && 'hover:bg-surface-2/60')}
            >
              <span className={clsx('w-12 shrink-0 pr-3 text-right select-none', picked ? 'text-accent' : 'text-faint')}>{first + i}</span>
              <span className={clsx('pr-4', picked && 'border-l-2 border-accent pl-2')}>{line || ' '}</span>
            </button>
          )
        })}
      </div>
      <div>
        <label htmlFor={box} className="mb-1 block text-sm font-medium text-muted">
          {draft.line ? `What line ${first + draft.line - 1} breaks, and why` : 'Pick the changed line, then say what it breaks'}
        </label>
        <textarea
          {...AS_TYPED}
          id={box}
          value={draft.text ?? ''}
          disabled={disabled}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          rows={4}
          className="w-full rounded-lg border border-border bg-surface p-3 text-sm leading-relaxed outline-none focus:border-accent"
        />
      </div>
    </div>
  )
}

/** Lines to put in order: a program's (`parsons`), or the steps code goes through (`trace`), which are
 * sentences with code in them, not code. */
function ParsonsInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const all = item.lines ?? []
  const chosen = draft.lines ?? []
  const steps = item.kind === 'trace'
  const line = (text: string) => (steps ? <Markdown className={INLINE}>{text}</Markdown> : text)
  // (A step's code gets a darker chip than usual: the box it sits in is the usual one's colour.)
  const lineText = clsx('text-left text-sm wrap-anywhere', steps ? '[&_code]:bg-bg!' : 'font-mono whitespace-pre-wrap')
  // Track remaining lines by index so duplicate lines are handled correctly.
  const used = new Map<string, number>()
  chosen.forEach((l) => used.set(l, (used.get(l) ?? 0) + 1))
  const remaining: string[] = []
  const seen = new Map<string, number>()
  for (const l of all) {
    const n = (seen.get(l) ?? 0) + 1
    seen.set(l, n)
    if (n > (used.get(l) ?? 0)) remaining.push(l)
  }
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= chosen.length) return
    const copy = chosen.slice()
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
    setDraft({ lines: copy })
  }
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <div className="min-w-0">
        <p className="mb-2 text-sm font-medium text-muted">{steps ? 'Steps (click to add)' : 'Lines (click to add)'}</p>
        <div className="space-y-1.5">
          {remaining.map((l, i) => (
            <button
              key={`${l}-${i}`}
              disabled={disabled}
              onClick={() => setDraft({ lines: [...chosen, l] })}
              className={clsx('block w-full rounded-md border border-border bg-surface-2 px-3 py-1.5 hover:border-accent', lineText)}
            >
              {line(l)}
            </button>
          ))}
          {remaining.length === 0 && <p className="text-sm text-muted">{steps ? 'Every step is placed.' : 'Every line is placed.'}</p>}
        </div>
      </div>
      <div className="min-w-0">
        <div className="mb-2 flex items-center justify-between">
          <p className="text-sm font-medium text-muted">{steps ? 'The order they happen in' : 'Your program (in order)'}</p>
          {chosen.length > 0 && !disabled && (
            <button onClick={() => setDraft({ lines: [] })} className="flex items-center gap-1 text-xs text-muted hover:text-text">
              <RotateCcw className="h-3 w-3" /> reset
            </button>
          )}
        </div>
        <div className="min-h-24 space-y-1.5 rounded-lg border border-dashed border-border p-2">
          {chosen.map((l, i) => (
            <div key={`${l}-${i}`} className="flex items-center gap-1">
              <span className="w-5 shrink-0 text-right font-mono text-xs text-muted">{i + 1}</span>
              <button
                disabled={disabled}
                onClick={() => setDraft({ lines: chosen.filter((_, k) => k !== i) })}
                title="Click to remove"
                className={clsx('min-w-0 flex-1 rounded-md border border-accent/40 bg-accent-soft px-3 py-1.5', lineText)}
              >
                {line(l)}
              </button>
              {!disabled && (
                <div className="flex flex-col">
                  <button onClick={() => move(i, -1)} className="px-1 text-xs text-muted hover:text-text" aria-label="Move up">
                    ▲
                  </button>
                  <button onClick={() => move(i, 1)} className="px-1 text-xs text-muted hover:text-text" aria-label="Move down">
                    ▼
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

type RunResult =
  | { mode: 'run'; stdout: string; stderr: string; returncode: number; timed_out: boolean }
  | { mode: 'tests'; passed: number; total: number; error: string; tests: { name: string; passed: boolean; message: string }[]; timed_out: boolean }

function CodeInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const code = draft.code ?? ''
  const run = useRun<RunResult>(code)
  const start = (tests: boolean) => run.run(() => api.post('/code/run', { code, item_id: tests ? item.id : undefined, language: item.language ?? 'python' }))
  return (
    <div className="space-y-3">
      {item.security && (
        <p className="text-sm text-muted">Hidden tests try the attack on your code and check it still does its job: block the attack without breaking it.</p>
      )}
      <OnDemand waiting={<div className="h-[340px] rounded-lg border border-border bg-surface-2" />}>
        <CodeEditor value={code} onChange={(typed) => setDraft({ code: typed })} readOnly={disabled} height={340} language={item.language ?? 'python'} />
      </OnDemand>
      {!disabled && (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => start(false)} loading={run.running}>
            <Play className="h-3.5 w-3.5" /> Run
          </Button>
          <Button size="sm" onClick={() => start(true)} loading={run.running}>
            Run tests
          </Button>
          <span className="self-center text-xs text-muted">Running tests doesn't submit. Submit when you're happy.</span>
        </div>
      )}
      {!disabled && <Ran run={run}>{(result) => <RunOutput result={result} />}</Ran>}
    </div>
  )
}

/** A program that stopped with an error may have printed nothing to say so: its exit code does. */
function exitCode(run: { returncode?: number; timed_out?: boolean }): number | null {
  return run.returncode && !run.timed_out ? run.returncode : null
}

export function RunOutput({ result }: { result: RunResult }) {
  if (result.mode === 'run') {
    const code = exitCode(result)
    return (
      <div className="space-y-1">
        <pre className="max-h-60 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">
          {result.stdout}
          {result.stderr && <span className="text-bad">{result.stderr}</span>}
          {!result.stdout && !result.stderr && <span className="text-[var(--code-muted)]">(no output)</span>}
        </pre>
        {code !== null && <p className="text-xs text-muted">Exit code {code}: it stopped with an error.</p>}
      </div>
    )
  }
  return <TestList passed={result.passed} total={result.total} error={result.error} tests={result.tests} />
}

export function TestList({
  passed,
  total,
  error,
  tests,
}: {
  passed: number
  total: number
  error?: string
  tests: { name: string; passed: boolean; message: string }[]
}) {
  return (
    <div className="rounded-lg border border-border">
      <div className="border-b border-border px-3 py-2 text-sm font-medium">
        {error ? <span className="text-bad">{error}</span> : `${passed}/${total} tests passed`}
      </div>
      <ul className="divide-y divide-border">
        {tests.map((t) => (
          <li key={t.name} className="px-3 py-2 text-sm">
            <span className={t.passed ? 'text-good' : 'text-bad'}>{t.passed ? '✓' : '✗'}</span>{' '}
            <span className="font-mono">{t.name}</span>
            {!t.passed && t.message && (
              <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface-2 p-2 font-mono text-xs whitespace-pre-wrap">{t.message}</pre>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

const CHECK_HELP: Record<string, string> = {
  label: 'Checked against the label exactly (case aside): the reply should be just the label.',
  json: 'The reply must be JSON (a ```json block is fine) with the expected fields.',
  contains: 'The reply must contain the expected pieces of text.',
  regex: 'The reply must match the expected pattern exactly.',
}

/** A prompt problem: your prompt becomes the system prompt; each input is sent as the message. */
function PromptInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const box = useId()
  const prompt = draft.text ?? ''
  const run = useRun<{ results: PromptCaseResult[] }>(prompt)
  return (
    <div className="space-y-3">
      {!!item.examples?.length && (
        <div>
          <p className="mb-1 text-sm font-medium text-muted">Examples</p>
          <PromptCases cases={item.examples.map((c) => ({ ...c, output: '', passed: false }))} showOutput={false} />
        </div>
      )}
      <label htmlFor={box} className="block text-sm font-medium text-muted">
        Your prompt (the system prompt; each input is sent as the message)
      </label>
      <textarea
        {...AS_TYPED}
        id={box}
        value={prompt}
        disabled={disabled}
        onChange={(e) => setDraft({ text: e.target.value })}
        rows={9}
        spellCheck={false}
        placeholder="You are… Your task… Reply with…"
        className="w-full rounded-lg border border-border bg-surface p-3 font-mono text-sm leading-relaxed outline-none focus:border-accent"
      />
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => run.run(() => timed('prompt-run', () => api.post('/prompt/run', { item_id: item.id, prompt })))} loading={run.running} disabled={!prompt.trim()}>
            <Play className="h-3.5 w-3.5" /> Try it on the examples
          </Button>
          <span className="text-xs text-muted">{CHECK_HELP[item.check ?? 'label']} Trying doesn't submit; hidden cases decide the score.</span>
        </div>
      )}
      {run.running && <Waiting kind="prompt-run" say={{ now: 'Running your prompt on each example' }} />}
      {!disabled && <Ran run={run}>{({ results }) => <PromptCases cases={results} />}</Ran>}
    </div>
  )
}

/** Inputs with what was expected and (once run) what the model replied. */
export function PromptCases({ cases, showOutput = true }: { cases: PromptCaseResult[]; showOutput?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-surface-2 text-xs text-muted">
          <tr>
            {showOutput && <th className="w-6 px-3 py-2" />}
            <th className="px-3 py-2 font-medium">Input</th>
            <th className="px-3 py-2 font-medium">Expected</th>
            {showOutput && <th className="px-3 py-2 font-medium">The model replied</th>}
          </tr>
        </thead>
        <tbody>
          {cases.map((c, i) => (
            <tr key={i} className="border-t border-border align-top">
              {showOutput && <td className="px-3 py-2">{c.passed ? '✅' : '❌'}</td>}
              <td className="px-3 py-2 whitespace-pre-wrap">{c.input}</td>
              <td className="px-3 py-2 font-mono text-xs whitespace-pre-wrap">{c.expected}</td>
              {showOutput && (
                <td className="px-3 py-2 font-mono text-xs whitespace-pre-wrap">{c.error || c.output || '(nothing)'}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type ShellRun = { stdout: string; stderr: string; returncode: number; timed_out: boolean; files: string; repo?: string }

/** Commands for a shell task, with a way to try them in a fresh copy of the starting folder. */
function ShellInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const box = useId()
  const commands = draft.text ?? ''
  const run = useRun<ShellRun>(commands)
  return (
    <div className="space-y-3">
      <label htmlFor={box} className="block text-sm font-medium text-muted">Your commands, one per line</label>
      <textarea
        {...AS_TYPED}
        id={box}
        value={commands}
        disabled={disabled}
        onChange={(e) => setDraft({ text: e.target.value })}
        rows={6}
        spellCheck={false}
        placeholder="$ "
        className="w-full rounded-lg border border-border bg-[var(--code-bg)] p-3 font-mono text-sm text-[var(--code-text)] outline-none focus:border-accent"
      />
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => run.run(() => api.post('/shell/run', { item_id: item.id, commands }))} loading={run.running} disabled={!commands.trim()}>
            <Play className="h-3.5 w-3.5" /> Try it
          </Button>
          <span className="text-xs text-muted">
            Runs in a fresh throwaway folder (nothing outside it is touched, no network). Trying doesn't submit.
          </span>
        </div>
      )}
      {!disabled && <Ran run={run}>{(result) => <ShellOutput run={result} />}</Ran>}
    </div>
  )
}

/** An SQL question: its tables (the SQL that made them), your query, and Run to see its result
 * on a fresh copy without submitting. */
function SqlInput({ item, draft, setDraft, disabled }: { item: ItemPayload; draft: Draft; setDraft: (d: Draft) => void; disabled: boolean }) {
  const query = draft.text ?? ''
  const run = useRun<SqlRun>(query)
  return (
    <div className="space-y-3">
      <details open className="text-sm">
        <summary className="cursor-pointer font-medium text-muted">The tables</summary>
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">{item.starter_code}</pre>
      </details>
      <label htmlFor={`sql-${item.id}`} className="block text-sm font-medium text-muted">
        Your query (SQLite, one statement)
      </label>
      <textarea
        {...AS_TYPED}
        id={`sql-${item.id}`}
        value={query}
        disabled={disabled}
        onChange={(e) => setDraft({ text: e.target.value })}
        rows={7}
        spellCheck={false}
        placeholder="SELECT …"
        className="w-full rounded-lg border border-border bg-[var(--code-bg)] p-3 font-mono text-sm text-[var(--code-text)] outline-none focus:border-accent"
      />
      {!disabled && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => run.run(() => api.post('/sql/run', { item_id: item.id, query }))} loading={run.running} disabled={!query.trim()}>
            <Play className="h-3.5 w-3.5" /> Run it
          </Button>
          <span className="text-xs text-muted">Runs on a fresh copy of the tables. Running doesn't submit.</span>
        </div>
      )}
      {!disabled && <Ran run={run}>{(result) => <SqlTable run={result} label="Your result" />}</Ran>}
    </div>
  )
}

/** An SQL question's expected result (generate.validate_item stores it as JSON). */
export function expectedSql(json: string): { run: SqlRun; ordered: boolean } {
  const e = JSON.parse(json) as { columns: string[]; rows: unknown[][]; ordered?: boolean }
  return { run: { columns: e.columns, rows: e.rows, error: '', truncated: false }, ordered: !!e.ordered }
}

/** A query's result as a table (NULLs shown as NULL), or its error. */
export function SqlTable({ run, label }: { run: SqlRun; label: string }) {
  if (run.error) {
    return (
      <div>
        <p className="mb-1 text-xs font-medium text-muted">{label}</p>
        <pre className="rounded-lg bg-surface-2 p-3 font-mono text-xs whitespace-pre-wrap text-bad">{run.error}</pre>
      </div>
    )
  }
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted">
        {label} <span className="text-faint">· {plural(run.rows.length, 'row')}{run.truncated && ' (the first ones)'}</span>
      </p>
      <div className="max-h-64 overflow-auto border border-border">
        <table className="w-full text-left font-mono text-xs">
          <caption className="sr-only">{label}</caption>
          <thead>
            <tr>
              {run.columns.map((c, i) => (
                <th key={i} scope="col" className="border-b border-border bg-surface-2 px-2 py-1 font-medium text-muted">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {run.rows.map((r, i) => (
              <tr key={i} className="border-t border-border first:border-t-0">
                {r.map((v, j) => (
                  <td key={j} className="px-2 py-1">
                    {v === null ? <span className="text-faint">NULL</span> : String(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function ShellOutput({ run, check }: { run: { stdout: string; stderr: string; files: string; returncode?: number; timed_out?: boolean; repo?: string }; check?: string }) {
  const code = exitCode(run)
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div>
        <p className="mb-1 text-xs font-medium text-muted">Output</p>
        <pre className="max-h-56 overflow-auto rounded-lg bg-[var(--code-bg)] p-3 font-mono text-xs text-[var(--code-text)]">
          {[run.stdout, run.stderr].filter(Boolean).join('\n') || '(nothing printed)'}
          {run.timed_out && '\n(timed out)'}
        </pre>
        {code !== null && <p className="mt-1 text-xs text-muted">Exit code {code} from the last command (0 means it worked).</p>}
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-muted">The folder afterwards</p>
        <pre className="max-h-56 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs">{run.files}</pre>
      </div>
      {run.repo && (
        <div className="md:col-span-2">
          <p className="mb-1 text-xs font-medium text-muted">The repository afterwards (git log --graph, git status)</p>
          <pre className="max-h-64 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs">{run.repo}</pre>
        </div>
      )}
      {check && (
        <div className="md:col-span-2">
          <p className="mb-1 text-xs font-medium text-muted">The check</p>
          <pre className="rounded-lg bg-surface-2 p-3 font-mono text-xs">{check}</pre>
        </div>
      )}
    </div>
  )
}


/** A contrast: each situation, with a button per idea to match it to; once answered, the right
 * idea in green (a wrong pick in red) and what in the situation decides it. */
function ContrastInput({ item, draft, setDraft, disabled, correct, why }: {
  item: ItemPayload
  draft: Draft
  setDraft: (d: Draft) => void
  disabled: boolean
  correct?: number[]
  why?: string[]
}) {
  const labels = item.choices ?? []
  const answers = draft.answers ?? []
  const pick = (i: number, j: number) => {
    const next = [...answers]
    next[i] = j
    setDraft({ ...draft, answers: next })
  }
  return (
    <ol className="space-y-3">
      {(item.cases ?? []).map((text, i) => (
        <li key={i} className="border border-border p-3">
          <div className="text-sm">
            <span className="mr-1.5 font-mono text-xs text-muted">{i + 1}.</span>
            <Markdown className={INLINE}>{text}</Markdown>
          </div>
          <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={`Situation ${i + 1}`} onKeyDown={(e) => onRadioArrows(e, (j) => pick(i, j))}>
            {labels.map((label, j) => {
              const picked = answers[i] === j
              const right = correct !== undefined && correct[i] === j
              const wrong = correct !== undefined && picked && correct[i] !== j
              return (
                <button
                  key={j}
                  type="button"
                  role="radio"
                  aria-checked={picked}
                  tabIndex={radioStop(j, answers[i] ?? undefined)}
                  disabled={disabled}
                  onClick={() => pick(i, j)}
                  className={clsx(
                    'border px-3 py-1 text-sm transition-colors duration-150',
                    right ? 'border-good text-good' : wrong ? 'border-bad text-bad' : picked ? 'border-accent text-text' : 'border-border text-muted enabled:hover:text-text',
                  )}
                >
                  <Markdown className={clsx(INLINE, 'text-current!')}>{label}</Markdown>
                </button>
              )
            })}
          </div>
          {correct !== undefined && why?.[i] && <Markdown className="prose-sm! mt-2 text-xs text-muted [&_p]:my-0">{why[i]}</Markdown>}
        </li>
      ))}
    </ol>
  )
}
