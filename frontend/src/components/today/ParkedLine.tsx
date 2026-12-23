// Topics a session parked for you this week (engine/pace.py quiet): how many and why, and a way back for each.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { api, type Today } from '../../api'
import { plural } from '../../text'
import { Fold } from '../Fold'
import { Button, ErrorBox } from '../ui'

export function ParkedLine({ parked }: { parked: NonNullable<Today['parked']> }) {
  const qc = useQueryClient()
  const pickUp = useMutation({
    meta: { inline: true },
    mutationFn: (id: string) => api.put(`/topics/${id}/park`, { on: false }),
    onSuccess: () => qc.invalidateQueries(),
  })
  if (!parked.length) return null
  return (
    <Fold name="parked" className="mb-3 text-sm text-muted">
      <summary className="ml-6 cursor-pointer list-outside">
        {plural(parked.length, 'topic')} parked for you: untouched for two weeks, with too many open. Reviews of what
        you learned keep coming.
      </summary>
      {pickUp.error && <div className="mt-2"><ErrorBox error={pickUp.error} /></div>}
      <ul className="mt-1 divide-y divide-border">
        {parked.map((t) => (
          <li key={t.topic_id} className="flex items-center justify-between gap-3 py-1">
            <Link to={`/topic/${t.topic_id}`} className="min-w-0 text-text hover:text-accent">{t.name}</Link>
            <Button size="sm" variant="ghost" aria-label={`Pick up again: ${t.name}`} onClick={() => pickUp.mutate(t.topic_id)}
              loading={pickUp.isPending && pickUp.variables === t.topic_id}>
              Pick up again
            </Button>
          </li>
        ))}
      </ul>
    </Fold>
  )
}
