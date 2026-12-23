import { useMutation } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { LeetCodeProblem } from '../api'
import { useDraft } from '../drafts'
import { timed } from '../waits'
import { ReviewLessons } from './LessonSuggestions'
import { Markdown } from './Markdown'
import { Button, ErrorBox } from './ui'
import { Waiting } from './Waiting'

export type LeetCodeBody = { code: string; minutes: number | null; used_help: boolean }
/** What's been filled in so far. */
type Typed = { code: string; minutes?: string; usedHelp?: boolean }
export type LeetCodeReview = { review: { score: number; feedback: string; verdict: string }; next_resolve: string; submission_id?: number }

/** Paste a solution written on LeetCode and get it reviewed: on Practice → LeetCode and in a
 * session's LeetCode step. `post` sends it; `actions` sit beside "Get review" (Cancel, Not today);
 * `done` goes under the review once it's back. What you fill in is a draft until it's reviewed. */
export function LeetCodeSubmit({
  problem,
  post,
  onReviewed,
  actions,
  done,
}: {
  problem: LeetCodeProblem
  post: (body: LeetCodeBody) => Promise<LeetCodeReview>
  onReviewed?: () => void
  actions?: ReactNode
  done: ReactNode
}) {
  // Kept if it closes (a stray click, Esc, another page): it's there when you open it again.
  // (One kept before this held more than the code is only that.)
  const [kept, setKept, forget] = useDraft<Typed | string>(`leetcode:${problem.slug}`, () => ({ code: '' }))
  const typed = typeof kept === 'string' ? { code: kept } : kept
  const { code, minutes = '', usedHelp = false } = typed
  const set = (part: Partial<Typed>) => setKept({ ...typed, ...part })
  const submit = useMutation({
    meta: { inline: true },
    mutationFn: () => timed('leetcode', () => post({ code, minutes: minutes ? Number(minutes) : null, used_help: usedHelp })),
    onSuccess: () => {
      forget()
      onReviewed?.()
    },
  })
  if (submit.data) return <LeetCodeResult result={submit.data}>{done}</LeetCodeResult>
  return (
    <div className="mt-4 space-y-3">
      <textarea
        value={code}
        onChange={(e) => set({ code: e.target.value })}
        rows={14}
        spellCheck={false}
        autoFocus
        aria-label="Your solution"
        placeholder="Paste your accepted solution…"
        className="field w-full p-3 font-mono text-sm"
      />
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          Minutes taken
          <input
            value={minutes}
            onChange={(e) => set({ minutes: e.target.value.replace(/\D/g, '') })}
            className="field w-16 px-2 py-1"
          />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={usedHelp} onChange={(e) => set({ usedHelp: e.target.checked || undefined })} />I looked at
          hints or a solution
        </label>
      </div>
      {submit.error && <ErrorBox error={submit.error} />}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => submit.mutate()} loading={submit.isPending} disabled={!code.trim()}>
          Get review
        </Button>
        {actions}
      </div>
      {submit.isPending && <Waiting kind="leetcode" say={{ now: 'Reviewing your solution' }} />}
    </div>
  )
}

/** A reviewed solution: its score, the review, and when it comes back to re-solve. */
export function LeetCodeResult({ result, children }: { result: LeetCodeReview; children?: ReactNode }) {
  return (
    <div className="mt-4 space-y-3">
      <p className="font-medium">Score: {Math.round(result.review.score * 100)}%</p>
      <Markdown>{result.review.feedback}</Markdown>
      <p className="text-sm text-muted">
        Re-solve from scratch around {new Date(result.next_resolve).toLocaleDateString()}.
      </p>
      {result.submission_id != null && <ReviewLessons kind="leetcode" id={result.submission_id} fresh />}
      {children}
    </div>
  )
}
