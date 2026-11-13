// The draft store: what counts as nothing typed, forgetting abandoned drafts, clearing a step's or a
// session's, and carrying on when the browser won't store anything.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearDrafts, DRAFT_DAYS, isBlank, itemDraftKey, MAX_DRAFTS, pruneDrafts, readDraft, sessionScope, stepScope, writeDraft } from './drafts'

const kept = () => {
  const out: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!
    if (k.startsWith('tutor.draft:')) out.push(k.slice('tutor.draft:'.length))
  }
  return out.sort()
}

afterEach(() => vi.useRealTimers())

describe('a blank draft', () => {
  it('is nothing typed or picked, or what the question starts with', () => {
    expect(isBlank({})).toBe(true)
    expect(isBlank({ text: '  \n' })).toBe(true)
    expect(isBlank({ lines: [] }, { lines: [] })).toBe(true)
    expect(isBlank({ code: 'def f(x): ...' }, { code: 'def f(x): ...' })).toBe(true)
    expect(isBlank({ code: 'def f(x): return x' }, { code: 'def f(x): ...' })).toBe(false)
    expect(isBlank({ choice: 0 })).toBe(false) // the first option is still a pick
    expect(isBlank({ line: 1, text: '' })).toBe(false)
    expect(isBlank({ code: 'def f(x): ...', approach: 'a hash map' }, { code: 'def f(x): ...' })).toBe(false)
  })

  it('is forgotten rather than kept', () => {
    writeDraft('s1:0:item7', { text: 'half an answer' })
    expect(readDraft('s1:0:item7')).toEqual({ text: 'half an answer' })
    writeDraft('s1:0:item7', { text: '' })
    expect(readDraft('s1:0:item7')).toBeUndefined()
    expect(kept()).toEqual([])
  })
})

describe('keys', () => {
  it('name the session, the step and the item, and an interview turn', () => {
    const step = { progress: { done: 3 }, item: { id: 7 } }
    expect(itemDraftKey(12, step)).toBe('s12:3:item7')
    expect(itemDraftKey(12, step, 0)).toBe('s12:3:item7:f0')
    expect(itemDraftKey(12, step).startsWith(stepScope(12, step.progress))).toBe(true)
  })

  it("clearing a step or a session leaves other sessions' drafts alone", () => {
    for (const k of ['s1:3:item7', 's1:3:item7:f0', 's1:30:item9', 's12:3:item7', 's1:4:explain:t']) writeDraft(k, 'x')
    clearDrafts(stepScope(1, { done: 3 }))
    expect(kept()).toEqual(['s12:3:item7', 's1:30:item9', 's1:4:explain:t'])
    clearDrafts(sessionScope(1))
    expect(kept()).toEqual(['s12:3:item7'])
  })
})

describe('abandoned drafts', () => {
  it(`go after ${DRAFT_DAYS} days untouched`, () => {
    vi.useFakeTimers({ now: new Date('2026-10-01T09:00:00Z') })
    writeDraft('s1:0:item1', 'old')
    vi.setSystemTime(new Date('2026-10-25T09:00:00Z'))
    writeDraft('s2:0:item2', 'recent')
    pruneDrafts(new Date('2026-11-10T09:00:00Z').getTime())
    expect(kept()).toEqual(['s2:0:item2'])
  })

  it(`keep only the newest ${MAX_DRAFTS}`, () => {
    vi.useFakeTimers({ now: new Date('2026-11-01T09:00:00Z') })
    for (let i = 0; i < MAX_DRAFTS + 5; i++) {
      vi.setSystemTime(new Date('2026-11-01T09:00:00Z').getTime() + i * 1000)
      writeDraft(`s${i}:0:item1`, 'x')
    }
    pruneDrafts()
    const left = kept()
    expect(left).toHaveLength(MAX_DRAFTS)
    for (let i = 0; i < 5; i++) expect(left).not.toContain(`s${i}:0:item1`) // the oldest went
  })

  it('and unreadable ones go too', () => {
    localStorage.setItem('tutor.draft:s1:0:item1', '{not json')
    localStorage.setItem('tutor.theme', 'light') // not a draft: untouched
    pruneDrafts()
    expect(kept()).toEqual([])
    expect(localStorage.getItem('tutor.theme')).toBe('light')
  })
})

describe('a browser that stores nothing', () => {
  it('still works, keeping nothing', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    expect(() => writeDraft('s1:0:item7', { text: 'typed' })).not.toThrow()
    expect(readDraft('s1:0:item7')).toBeUndefined()
    expect(() => clearDrafts('s1:')).not.toThrow()
  })
})
