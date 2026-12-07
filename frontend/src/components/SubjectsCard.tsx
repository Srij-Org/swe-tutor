import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookPlus, Library } from 'lucide-react'
import { Link } from 'react-router'
import { api, type SubjectsData } from '../api'
import { Card, ErrorBox, LinkButton, ROW, ROW_LINK, SectionHeader, Toggle } from './ui'
import { plural } from '../text'

/** Settings → Your subjects: the subjects on your platform (each its own space, switched between in
 * the header), drafts waiting, and Add. Saves as you change it: a subject switched off keeps
 * everything you learned, its reviews wait. */
export function SubjectsCard() {
  const qc = useQueryClient()
  const subjects = useQuery({ queryKey: ['subjects'], queryFn: () => api.get<SubjectsData>('/subjects') })
  const refresh = () => qc.invalidateQueries()
  const toggle = useMutation({
    meta: { inline: true },
    mutationFn: ({ id, active }: { id: string; active: boolean }) => api.put(`/subjects/${id}`, { active }),
    onSuccess: refresh,
  })
  const list = subjects.data?.subjects ?? []
  const drafts = subjects.data?.drafts ?? []
  const error = toggle.error ?? subjects.error

  return (
    <div id="subjects" className="scroll-mt-6">
    <Card className="mt-6">
      <SectionHeader
        icon={Library}
        title="Your subjects"
        subtitle="What's on your platform. Each is a space of its own: switch between them at the top of the page. Switching one off keeps everything you learned in it, ready for when you switch it back on."
        action={<LinkButton to="/subjects/new" size="sm"><BookPlus className="h-4 w-4" /> Add a subject</LinkButton>}
      />
      <ul className="mt-3 space-y-1">
        {list.map((s) => (
          <li key={s.id}>
            <Toggle
              checked={s.active}
              onChange={(on) => toggle.mutate({ id: s.id, active: on })}
              label={s.name}
              description={`${s.description ? `${s.description} ` : ''}${plural(s.topics, 'topic')}.`}
            />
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
    </div>
  )
}
