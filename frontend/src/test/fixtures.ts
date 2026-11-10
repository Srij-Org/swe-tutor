// Small, realistic payloads for component tests.
import type { AnswerResult, ItemPayload, Step } from '../api'

export const TOPIC = { id: 'tool-shell', name: 'Terminal and shell basics', track_id: 'tooling', track: 'Developer tooling', summary: '' }

export function item(kind: ItemPayload['kind'], extra: Partial<ItemPayload> = {}): ItemPayload {
  const base: ItemPayload = { id: 7, kind, prompt: 'What happens?', level: 2, difficulty: 2 }
  if (kind === 'mcq' || kind === 'two_tier') base.choices = ['It appends', 'It overwrites', 'It fails', 'Nothing']
  if (kind === 'two_tier') base.reasons = ['Because > truncates', 'Because >> appends', 'Because files lock', 'Because echo fails']
  if (kind === 'parsons') base.lines = ['a = 1', 'print(a)']
  if (kind === 'trace') base.lines = ['Check the body (app/api.py)', 'Save it (app/db.py)']
  if (kind === 'planted_bug') Object.assign(base, { lines: ['def f(x):', '    return x + 2'], first_line: 10 })
  if (kind === 'prompt') Object.assign(base, { examples: [{ input: 'refund please', expected: 'billing' }], check: 'label' })
  if (kind === 'delegate' || kind === 'code' || kind === 'modify' || kind === 'fix') base.starter_code = 'def f(x): ...'
  return { ...base, ...extra }
}

export function itemStep(it: ItemPayload, context = 'practice'): Extract<Step, { type: 'item' }> {
  return {
    type: 'item',
    step: { type: context, topic_id: TOPIC.id, level: it.level, item_id: it.id },
    context,
    topic: TOPIC,
    item: it,
    progress: { done: 3, total: 10, minutes_left: 20 },
    solution_revealed: false,
    source: null,
    catchup: null,
    has_lesson: false,
    has_notes: false,
  } as Extract<Step, { type: 'item' }>
}

export function result(score: number, extra: Partial<AnswerResult> = {}): AnswerResult {
  return {
    attempt_id: 99,
    item_id: 7,
    score,
    feedback: { verdict: score >= 0.8 ? 'correct' : 'incorrect', explanation: '`>` overwrites the file.' },
    mastery: null,
    newly_mastered: false,
    knocked_out: [],
    ...extra,
  }
}
