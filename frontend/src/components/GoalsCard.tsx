// "Your goals" in Settings: every goal steering daily sessions in one place. The topics you made
// goals (removable here; added from a topic's page), and the ones an active codebase or job
// application adds while it's active (changed there).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Target, X } from 'lucide-react'
import { Link } from 'react-router'
import { api, type GoalTopic, type Goals } from '../api'
import { plural } from '../text'
import { Badge, Button, Card, ErrorBox, ROW, ROW_ABOVE, ROW_LINK, SectionHeader } from './ui'

/** How far a goal is: reached, ready to start, or how many topics are still in the way. */
function status(g: GoalTopic) {
  if (g.edge >= g.target) return <Badge tone="good">reached</Badge>
  return <span className="text-xs text-muted">{g.to_go ? `${plural(g.to_go, 'topic')} to go` : 'ready to learn'}</span>
}

export function GoalsCard() {
  const qc = useQueryClient()
  const goals = useQuery({ queryKey: ['goals'], queryFn: () => api.get<Goals>('/goals') })
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: (id: string) => api.put(`/topics/${id}/goal`, { on: false }),
    onSuccess: (_r, id) => {
      qc.invalidateQueries({ queryKey: ['goals'] })
      qc.invalidateQueries({ queryKey: ['today'] })
      qc.invalidateQueries({ queryKey: ['topic', id] })
    },
  })
  const own = goals.data?.own ?? []
  const automatic = goals.data?.automatic ?? []
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Target}
        title="Your goals"
        subtitle="Topics you're working toward. Daily sessions take the topics on the way to them first; reviews and everything else carry on as usual."
      />
      {goals.error && <ErrorBox error={goals.error} />}
      {goals.data && (
        <>
          {own.length ? (
            <ul className="mt-4 border-y border-border">
              {own.map((g) => (
                <li key={g.id} className={clsx(ROW, 'flex items-center justify-between gap-3 border-t border-border px-1 py-2.5 first:border-t-0')}>
                  <div className="min-w-0">
                    <Link to={`/topic/${g.id}`} className={ROW_LINK}>
                      {g.name}
                    </Link>
                    <p className="font-mono text-xs text-muted">
                      {g.track.toLowerCase()} · L{g.edge} of {g.target}
                    </p>
                  </div>
                  <div className={clsx(ROW_ABOVE, 'flex shrink-0 items-center gap-3')}>
                    {status(g)}
                    <Button size="sm" variant="ghost" aria-label={`Stop working toward ${g.name}`}
                      loading={remove.isPending && remove.variables === g.id} onClick={() => remove.mutate(g.id)}>
                      <X className="h-3.5 w-3.5" /> Remove
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-4 text-sm text-muted">
              None yet. Open a topic (from the <Link to="/map" className="text-accent hover:underline">Map</Link> or Today) and press <strong>Make it a goal</strong>.
            </p>
          )}
          {own.length > 0 && <p className="mt-2 text-xs text-muted">Add more from a topic's page: <strong>Make it a goal</strong>.</p>}
          {remove.error && <ErrorBox error={remove.error} />}
          {automatic.length > 0 && (
            <div className="mt-5 space-y-3">
              <p className="text-sm font-medium">Added while they're active</p>
              {automatic.map((a) => (
                <div key={a.link}>
                  <p className="text-xs text-muted">
                    {a.kind === 'codebase' ? 'Codebase' : 'Interview'}:{' '}
                    <Link to={a.link} className="text-accent hover:underline">
                      {a.name}
                    </Link>
                  </p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {a.topics.map((t) => (
                      <Link key={t.id} to={`/topic/${t.id}`}
                        className="border border-border px-2 py-0.5 text-xs hover:border-accent hover:text-accent">
                        {t.name}
                        {t.edge >= t.target && <span className="ml-1 text-good">✓</span>}
                      </Link>
                    ))}
                  </div>
                </div>
              ))}
              <p className="text-xs text-muted">These follow the codebase or interview: pause or archive it there to stop them.</p>
            </div>
          )}
        </>
      )}
    </Card>
  )
}
