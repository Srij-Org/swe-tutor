import { useState } from 'react'
import type { ItemPayload } from '../../api'
import { typing, usePageKeys } from '../../focus'
import { LEAVE_ANSWER } from '../ui'
import type { Ways } from './AnswerBar'
import type { Draft } from './ItemInputs'

const LETTERS = 'abcde'

/** The keys that answer a question, the same wherever one is asked: A-E pick an option (in a two-part
 * question the answer, then its reason; Esc goes back to the answer), 1-4 say how sure you are, 0 is "I
 * don't know", N "new to me" and H a hint. In an answer box those are just typing: ⌘↵ leaves the box
 * (⌘1-4 would switch browser tabs, which the page can't stop). Clicks go through `change` too, so the
 * letters know which part you're on. */
export function useAnswerKeys({ on, item, draft, setDraft, onSure, onDontKnow, onNew, onHint }: Ways & {
  /** Whether the question is there to be answered now (not marked, being marked, or behind something). */
  on: boolean
  item: ItemPayload
  draft: Draft
  setDraft: (d: Draft) => void
}) {
  // A two-part question: the letters pick the answer until there is one, then the reason.
  const [pickingReason, setPickingReason] = useState(() => item.kind === 'two_tier' && draft.choice !== undefined)
  const change = (d: Draft) => {
    if (item.kind === 'two_tier' && d.choice !== undefined && d.choice !== draft.choice) setPickingReason(true)
    setDraft(d)
  }
  usePageKeys((e) => {
    const mod = e.metaKey || e.ctrlKey
    if (typing(e.target)) {
      if (mod && e.key === 'Enter') {
        e.preventDefault()
        ;(e.target as HTMLElement).blur()
        window.dispatchEvent(new Event(LEAVE_ANSWER)) // the answer bar lights up (AnswerBar.tsx)
      }
      return
    }
    const key = e.key.toLowerCase()
    if (key === 'escape' && pickingReason) {
      setPickingReason(false)
    } else if (mod) {
      return
    } else if (/^[1-4]$/.test(key)) {
      e.preventDefault()
      onSure(Number(key))
    } else if (key === '0') {
      onDontKnow()
    } else if (key === 'n' && onNew) {
      onNew()
    } else if (key === 'h' && onHint) {
      onHint()
    } else if (item.kind === 'mcq' || item.kind === 'two_tier') {
      const i = LETTERS.indexOf(key)
      const reason = item.kind === 'two_tier' && pickingReason
      if (i < 0 || i >= ((reason ? item.reasons : item.choices)?.length ?? 0)) return
      change(reason ? { ...draft, reason: i } : { ...draft, choice: i })
    }
  }, on)
  return { change, pickingReason, backToAnswer: () => setPickingReason(false) }
}
