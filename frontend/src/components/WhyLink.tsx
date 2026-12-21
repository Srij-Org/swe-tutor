// "Why?" beside a feature: its reason on hover, and a link to its section of the guide, opened in a new
// tab so a session in progress isn't left. Not on the phone (no guide there).
import { SECTIONS } from '../guide/sections'
import { CLOUD } from '../mode'
import { Tip } from './ui'

export function WhyLink({ id }: { id: string | undefined }) {
  const section = id ? SECTIONS.find((s) => s.id === id) : undefined
  if (CLOUD || !section) return null
  return (
    <Tip text={section.why} focusable={false}>
      <a
        href={`/guide#${section.id}`}
        target="_blank"
        rel="noopener"
        aria-label={`Why? ${section.title} (opens in a new tab)`}
        className="text-xs text-muted underline decoration-dotted underline-offset-2 hover:text-accent"
      >
        Why?
      </a>
    </Tip>
  )
}

/** Which guide section explains a question step, if any: by its kind first, then why it's asked. */
export function whyFor(kind: string, context: string, maths = false): string | undefined {
  if (kind === 'contrast') return 'lookalikes'
  if (kind === 'critique' || kind === 'argue') return maths ? 'proofs' : 'judging-studies'
  return ({ pretest: 'pretest', retest: 'retests', retry: 'retests', review: 'spacing', try_first: 'try-first' } as Record<string, string>)[context]
}
