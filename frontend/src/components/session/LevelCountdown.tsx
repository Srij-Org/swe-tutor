import clsx from 'clsx'
import type { LevelProgress } from '../../api'
import { plural } from '../../text'
import { Tip } from '../ui'

const RULE =
  'A level is learned after about this many more right answers: three in a row always does it, and fewer when your answers on it have mostly been right. It also needs a right answer on each of the topic’s key ideas, one outside the lesson and, from level 3, one that uses the idea. Level 4 needs right answers on two different days. Unsure or hinted answers count for less, so it may take one more.'

const L5_RULE =
  'Level 5 asks for whole pieces of work, so it’s learned by two right answers, to different questions on different days. A partly right one in between doesn’t matter; a miss starts the count again.'

/** What's left on the level a question is on, in a few muted words: "L2 ●●○ 1 more right". */
export function countdownText(p: LevelProgress): string {
  if (p.learned) return `L${p.level} learned`
  if (p.needed === 0) return `L${p.level} · confirm it on a later day`
  const more = `${plural(p.needed, 'more right answer')}`
  if (p.gate === 'concepts') {
    const left = p.concepts_left ?? 0
    return left >= p.needed ? `${plural(left, 'more idea')} to get right` : `${more}, ${plural(left, 'idea')} still to show`
  }
  if (p.gate === 'applied') return `${more} · one of them using the idea`
  if (p.gate === 'practice') return `${more} · one of them in practice`
  if (p.gate === 'written') return `${more} · one of them written`
  if (p.gate === 'later_day') return `${more}, then confirm on a later day`
  return more
}

export function LevelCountdown({ progress }: { progress?: LevelProgress | null }) {
  if (!progress) return null
  const label = countdownText(progress)
  const done = progress.learned ? 0 : progress.streak
  const total = progress.learned ? 0 : Math.min(progress.streak + progress.needed, 3)
  return (
    <Tip text={progress.level === 5 ? L5_RULE : RULE}>
      <span className={clsx('inline-flex items-center gap-1.5 text-micro', progress.learned ? 'text-good' : 'text-muted')}>
        <span className="sr-only">Level {progress.level}: </span>
        {total > 0 && (
          <span aria-hidden="true" className="inline-flex gap-0.5" data-testid="countdown-pips">
            {Array.from({ length: total }, (_, i) => (
              <span key={i} className={clsx('h-1.5 w-1.5 rounded-full', i < done ? 'bg-accent' : 'border border-border-strong')} />
            ))}
          </span>
        )}
        <span>{label}</span>
      </span>
    </Tip>
  )
}
