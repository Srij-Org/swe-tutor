import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookPlus, Library } from 'lucide-react'
import { Link } from 'react-router'
import { api, type SubjectsData } from '../api'
import { Card, ErrorBox, LinkButton, ROW, ROW_LINK, SectionHeader, Segmented, Toggle } from './ui'
import { plural } from '../text'

/** How much of your time a subject gets, in words (`SUBJECT_WEIGHTS` in curriculum/subjects.py). */
const WEIGHTS = [
  { value: 0.5, label: 'A little' },
  { value: 1, label: 'Balanced' },
  { value: 2, label: 'Mostly' },
]

/** Settings → Your subjects: which you study, how much time each gets, drafts waiting, and Add.
 * Saves as you change it: a subject switched off keeps everything you learned, its reviews wait. */
export function SubjectsCard() {
  const qc = useQueryClient()
  const subjects = useQuery({ queryKey: ['subjects'], queryFn: () => api.get<SubjectsData>('/subjects') })
  const refresh = () => qc.invalidateQueries()
  const toggle = useMutation({
    meta: { inline: true },
    mutationFn: ({ id, active }: { id: string; active: boolean }) => api.put(`/subjects/${id}`, { active }),
    onSuccess: refresh,
  })
  const weigh = useMutation({
    meta: { inline: true },
    mutationFn: (weights: Record<string, number>) => api.put('/settings', { settings: { subject_weights: weights } }),
    onSuccess: refresh,
  })
  const list = subjects.data?.subjects ?? []
  const active = list.filter((s) => s.active)
  const drafts = subjects.data?.drafts ?? []
  const error = toggle.error ?? weigh.error ?? subjects.error

  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Library}
        title="Your subjects"
        subtitle="What you study. Switching one off keeps everything you learned in it: its reviews wait until you switch it back on."
        action={<LinkButton to="/subjects/new" size="sm"><BookPlus className="h-4 w-4" /> Add a subject</LinkButton>}
      />
      <ul className="mt-3 space-y-1">
        {list.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2">
            <Toggle
              checked={s.active}
              onChange={(on) => toggle.mutate({ id: s.id, active: on })}
              label={s.name}
              description={`${s.description ? `${s.description} ` : ''}${plural(s.topics, 'topic')}.`}
            />
            {s.active && active.length > 1 && (
              <Segmented
                size="sm"
                label={`How much time ${s.name} gets`}
                value={s.weight}
                onChange={(w) => weigh.mutate({ ...Object.fromEntries(active.map((a) => [a.id, a.weight])), [s.id]: w })}
                options={WEIGHTS}
              />
            )}
          </li>
        ))}
      </ul>
      {drafts.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <p className="text-label text-muted">Drafts waiting</p>
          <ul className="mt-1">
            {drafts.map((d) => (
              <li key={d.slug} className={clsx(ROW, 'flex items-baseline justify-between gap-3 px-2 py-2')}>
                <Link to={`/subjects/drafts/${d.slug}`} className={clsx(ROW_LINK, 'text-sm')}>{d.what}</Link>
                <span className="text-xs text-muted">
                    {d.state === 'writing' ? 'Being drafted…' : d.state === 'failed' ? 'Failed: open to retry' : 'Ready to check'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error != null && <div className="mt-3"><ErrorBox error={error} /></div>}
    </Card>
  )
}
