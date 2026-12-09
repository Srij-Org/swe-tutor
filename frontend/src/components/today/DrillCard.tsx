// Interview drill suggestions on Today: one line per active application, with what a drill would
// start on and the re-solves due; Start (or Resume) goes straight into the drill.
import { useMutation } from '@tanstack/react-query'
import { ArrowUpRight, Briefcase } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import { api, ROUND_NAMES, type Today } from '../../api'
import { Button, ErrorBox, Frame } from '../ui'
import { plural } from '../../text'

type Card = NonNullable<Today['interviews']>[number]

export function useStartDrill() {
  const navigate = useNavigate()
  return useMutation({
    meta: { inline: true }, // drawn under the button that started it
    mutationFn: (appId: number) => api.post<{ session_id: number }>(`/interviews/${appId}/drill`),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
}

export function DrillCard({ cards }: { cards: Card[] }) {
  const start = useStartDrill()
  const navigate = useNavigate()
  if (cards.length === 0) return null
  return (
    <Frame className="p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 font-medium">
          <Briefcase className="h-4 w-4 text-accent" /> Interview drills
        </h2>
        <Link to="/interviews" className="eyebrow text-muted hover:text-text">
          all applications
        </Link>
      </div>
      <ul className="space-y-2">
        {cards.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3 text-sm">
            <Link to={c.own ? '/interviews#my-questions' : `/interviews/${c.id}`} className="min-w-0 flex-1 hover:text-accent">
              <span className="font-medium">{c.company}</span> <span className="text-muted">· {c.role}</span>
              <span className="block text-xs text-faint">
                Starts on {ROUND_NAMES[c.weakest].toLowerCase()}
                {c.due > 0 && ` · ${plural(c.due, 're-solve')} due`}
              </span>
            </Link>
            {c.open_session_id ? (
              <Button size="sm" variant="primary" onClick={() => navigate(`/session/${c.open_session_id}`)}>
                Resume drill <ArrowUpRight className="h-3.5 w-3.5" />
              </Button>
            ) : (
              <Button size="sm" onClick={() => start.mutate(c.id)} loading={start.isPending && start.variables === c.id}>
                Start drill
              </Button>
            )}
          </li>
        ))}
      </ul>
      {start.error && (
        <div className="mt-3">
          <ErrorBox error={start.error} />
        </div>
      )}
    </Frame>
  )
}
