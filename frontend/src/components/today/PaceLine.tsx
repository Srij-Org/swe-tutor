// How fast new learning is moving this week, and the levels taking a break (engine/pace.py): after a
// struggle they come back with a new lesson instead of taking a place in every session, and one that's
// right for today is asked again on a later day.
// With a depth plan, whether new topics are paused while too many are open.
import { Layers, Moon, Sprout } from 'lucide-react'
import { Link } from 'react-router'
import type { Pace, Resting, Wip } from '../../api'
import { daysUntil } from '../../text'
import { Odometer } from '../ui'

const plural = (n: number, word: string) => (
  <>
    <Odometer text={n} /> {word}
    {n === 1 ? '' : 's'}
  </>
)

function back(r: Resting, now: Date) {
  const days = daysUntil(r.until, now)
  const when = days <= 0 ? 'later today' : days === 1 ? 'tomorrow' : new Date(r.until).toLocaleDateString(undefined, { weekday: 'short' })
  if (r.reason === 'confirm') return `right today, asked again from ${when}`
  return r.reason === 'struggle' ? `back ${when} with a new lesson` : `back ${when}`
}

export function PaceLine({ pace, resting, wip, now = new Date() }: { pace: Pace; resting: Resting[]; wip?: Wip | null; now?: Date }) {
  return (
    <div className="mb-3 space-y-1.5 text-sm">
      <p className="flex items-center gap-2">
        <Sprout className="h-4 w-4 text-good" />
        <span>
          This week: {plural(pace.new_topics, 'new topic')} · {plural(pace.levels, 'level')} learned
        </span>
      </p>
      {wip?.paused ? (
        <p className="flex items-center gap-2 text-muted">
          <Layers className="h-4 w-4 shrink-0" />
          <span>
            New topics wait while {wip.open} are open (your depth plan allows {wip.limit}): sessions finish those
            first, with one new topic a week.
          </span>
        </p>
      ) : (
        !pace.new_recently && (
          <p className="text-muted">No new topic in the last week: shorter sessions take the ones you've started to level 2 first. A Full session always opens one.</p>
        )
      )}
      {resting.length > 0 && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted">
          <Moon className="h-4 w-4" />
          Resting:
          {resting.map((r, i) => (
            <span key={`${r.topic_id}-${r.level}`}>
              <Link to={`/topic/${r.topic_id}`} className="text-text hover:underline">
                {r.name} L{r.level}
              </Link>{' '}
              ({back(r, now)}){i < resting.length - 1 ? ',' : ''}
            </span>
          ))}
        </p>
      )}
    </div>
  )
}
