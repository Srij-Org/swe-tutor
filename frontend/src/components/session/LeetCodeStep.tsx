import { Code2, ExternalLink } from 'lucide-react'
import { api, type Step } from '../../api'
import { LeetCodeResult, LeetCodeSubmit } from '../LeetCodeSubmit'
import { Badge, Button } from '../ui'

type LeetCodeData = Extract<Step, { type: 'leetcode' }>

/** A daily session's LeetCode problem: a pointer out to LeetCode (never a copy of the problem),
 * then your accepted solution pasted back and reviewed. "Not today" skips it: it comes back in a
 * later session, not the next one. */
export function LeetCodeStep({
  data,
  sessionId,
  onContinue,
  onSkip,
}: {
  data: LeetCodeData
  sessionId: number
  onContinue: () => void
  onSkip: () => void
}) {
  const { problem, step } = data
  const next = (
    <Button variant="primary" onClick={onContinue}>
      Continue
    </Button>
  )
  return (
    <section aria-labelledby="leetcode-title" className="space-y-4">
      <div className="flex items-start gap-3">
        <Code2 className="mt-1 h-5 w-5 shrink-0 text-accent" aria-hidden />
        <div className="min-w-0">
          <h2 id="leetcode-title" className="text-lg font-semibold">
            {problem.title}
          </h2>
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
            {problem.pattern} · {problem.difficulty}
            {problem.premium && <Badge>premium</Badge>}
          </p>
        </div>
      </div>
      <p className="text-sm">
        {step.resolve
          ? 'Re-solve it from scratch, without looking at your last solution: that is what makes the pattern stick.'
          : `A problem on ${problem.pattern}, which you're learning. Solve it on LeetCode until it's accepted, then paste your solution here for a review.`}
      </p>
      <a
        href={problem.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-2 text-sm font-medium text-accent hover:underline"
      >
        <ExternalLink className="h-4 w-4" aria-hidden /> Open {problem.title} on LeetCode
      </a>
      {step.review && step.next_resolve ? (
        <LeetCodeResult result={{ review: step.review, next_resolve: step.next_resolve, submission_id: step.submission_id }}>{next}</LeetCodeResult>
      ) : (
        <LeetCodeSubmit
          problem={problem}
          post={async (body) => {
            const after = await api.post<Step>(`/sessions/${sessionId}/leetcode`, body)
            const s = after.type === 'leetcode' ? after.step : null
            if (!s?.review || !s.next_resolve) throw new Error('The review did not come back: try again.')
            return { review: s.review, next_resolve: s.next_resolve, submission_id: s.submission_id }
          }}
          actions={
            <Button variant="ghost" onClick={onSkip}>
              Not today
            </Button>
          }
          done={next}
        />
      )}
    </section>
  )
}
