// Half-written answers, kept so clicking away (another step, page or tab, a reload, closing the app)
// loses nothing: coming back to the question fills it in again, and submitting clears it. Anything else you write that
// waits to be saved or sent (About you, a note, a debrief) is kept the same way, under a name of its own.
//
// They live in this browser's storage, not the server. Writes are synchronous, so a reload or a
// closed window straight after typing keeps the last keystroke (a debounced save to the server
// would lose it); answers to a private repo's questions never leave this machine; and nothing is
// added to the database the phone shares. The phone keeps its own drafts the same way.
//
// An answer's draft belongs to one question as it was asked: the session, the step's place in it and the
// item (and, for an interview's follow-ups, the turn). A question asked again in another session,
// or again later in the same one, starts empty. Abandoned drafts go after DRAFT_DAYS, the oldest go
// past MAX_DRAFTS, a skipped step's go with it, and a finished session's go when it ends.
import { useState } from 'react'
import { currentSubject } from './subjectStore'

const PREFIX = 'tutor.draft:'
export const DRAFT_DAYS = 30
export const MAX_DRAFTS = 100

type Stored = { v: unknown; at: number }

/** The draft of something each subject has its own of. */
export const inSubject = (name: string) => `${name}:${currentSubject() ?? ''}`

/** The drafts of one step of a session (a prefix of their keys). */
export function stepScope(sessionId: number, progress: { done: number }): string {
  return `s${sessionId}:${progress.done}:`
}

/** The drafts of a whole session. */
export function sessionScope(sessionId: number): string {
  return `s${sessionId}:`
}

/** An item asked in a session step; `turn` is an interview follow-up's number. */
export function itemDraftKey(sessionId: number, step: { progress: { done: number }; item: { id: number } }, turn?: number): string {
  return `${stepScope(sessionId, step.progress)}item${step.item.id}${turn === undefined ? '' : `:f${turn}`}`
}

/** Where a half-written answer waits when its question is put off ("Not now", ending the session): it
 * goes back in the box the next time that question is asked, in any session. */
export function parkedKey(itemId: number): string {
  return `parked:item${itemId}`
}

/** Moves what's typed under `from` to wait under `to` (nothing typed: nothing moves). */
export function moveDraft(from: string, to: string) {
  const v = readDraft(from)
  if (v === undefined) return
  writeDraft(to, v)
  clearDraft(from)
}

/** A short, stable name for a piece of text (a lesson exercise has no id of its own). */
export function textKey(text: string): string {
  let h = 5381
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function keys(): string[] {
  const out: string[] = []
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(PREFIX)) out.push(k)
    }
  } catch {
    // no storage: nothing kept
  }
  return out
}

function remove(fullKey: string) {
  try {
    localStorage.removeItem(fullKey)
  } catch {
    // nothing to remove
  }
}

function parse(raw: string | null): Stored | null {
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as Stored
    return s && typeof s.at === 'number' && 'v' in s ? s : null
  } catch {
    return null
  }
}

/** Drops drafts untouched for DRAFT_DAYS, then the oldest past MAX_DRAFTS. */
export function pruneDrafts(now = Date.now()) {
  const kept: { key: string; at: number }[] = []
  for (const k of keys()) {
    let s: Stored | null = null
    try {
      s = parse(localStorage.getItem(k))
    } catch {
      // unreadable: dropped
    }
    if (!s || now - s.at > DRAFT_DAYS * 86_400_000) remove(k)
    else kept.push({ key: k, at: s.at })
  }
  kept.sort((a, b) => b.at - a.at)
  for (const { key } of kept.slice(MAX_DRAFTS)) remove(key)
}

let pruned = false

export function readDraft<T>(key: string): T | undefined {
  if (!pruned) {
    pruned = true
    pruneDrafts()
  }
  try {
    return parse(localStorage.getItem(PREFIX + key))?.v as T | undefined
  } catch {
    return undefined
  }
}

/** Nothing typed or picked: empty text, no lines, or what the question starts with (starter code). */
export function isBlank(value: unknown, initial?: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'string') return !value.trim() || value === initial
  if (Array.isArray(value)) return value.length === 0 || JSON.stringify(value) === JSON.stringify(initial)
  if (typeof value === 'object') {
    const start = (initial ?? {}) as Record<string, unknown>
    return Object.entries(value).every(([k, v]) => isBlank(v, start[k]))
  }
  return false // a pick (a choice, a line number)
}

/** Keeps the draft, or forgets it once it's back to blank. */
export function writeDraft(key: string, value: unknown, initial?: unknown) {
  if (isBlank(value, initial)) return clearDraft(key)
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ v: value, at: Date.now() } satisfies Stored))
  } catch {
    // full or blocked: kept for this visit only
  }
}

export function clearDraft(key: string) {
  remove(PREFIX + key)
}

/** Forgets every draft whose key starts with this (a step's or a session's). */
export function clearDrafts(prefix: string) {
  for (const k of keys()) if (k.startsWith(PREFIX + prefix)) remove(k)
}

/** State that's also kept as a draft under `key` (null: not kept, e.g. already answered). Reads it
 * back on mount and when the key changes; `clear` forgets the stored copy, leaving what's shown. */
export function useDraft<T>(key: string | null, initial: () => T, waiting?: string): [T, (value: T) => void, () => void] {
  // A draft put off earlier (`waiting`, e.g. parkedKey) moves in under this key the first time it's read.
  const load = (k: string | null) => {
    if (k !== null && waiting && readDraft(k) === undefined) moveDraft(waiting, k)
    return { key: k, value: (k !== null ? readDraft<T>(k) : undefined) ?? initial() }
  }
  const [state, setState] = useState(() => load(key))
  let current = state
  if (state.key !== key) {
    current = load(key)
    setState(current)
  }
  const set = (value: T) => {
    setState({ key, value })
    if (key !== null) writeDraft(key, value, initial())
  }
  const clear = () => {
    if (key !== null) clearDraft(key)
  }
  return [current.value, set, clear]
}
