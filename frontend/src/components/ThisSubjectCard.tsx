// Settings → Subjects, first: the subject you're in (each subject is its own space), its colour and switching it off.
// Its own monthly limit is under Spending; About you, the weekly target and the depth plan, which are its own too, are
// in Plan.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, Shapes } from 'lucide-react'
import { Link } from 'react-router'
import { ACCENTS, api, type Accent } from '../api'
import { onRadioArrows, radioStop } from '../focus'
import { useSetting } from '../settings'
import { useCurrentSubject } from '../subject'
import { SavedNote, SaveError } from './Setting'
import { Button, Card, ErrorBox, SectionHeader } from './ui'

const ACCENT_NAME: Record<Accent, string> = { orange: 'Orange', violet: 'Violet', blue: 'Blue', teal: 'Teal', magenta: 'Magenta' }

export function ThisSubjectCard() {
  const qc = useQueryClient()
  const { subject, active } = useCurrentSubject()
  const colour = useSetting('accent', { affects: [['subjects']] }) // the page takes it from the list of subjects
  const off = useMutation({
    meta: { inline: true },
    mutationFn: (id: string) => api.put(`/subjects/${id}`, { active: false }),
    onSuccess: () => qc.invalidateQueries(), // the header moves you into another subject
  })
  if (!subject) return null
  const accent = colour.value ?? subject.accent

  return (
    <Card>
      <SectionHeader
        icon={Shapes}
        title={`This subject: ${subject.name}`}
        subtitle={
          <>
            Each subject is its own space. Its colour belongs to {subject.name} alone; so do its own limit, in{' '}
            <Link to="/settings/spending" className="text-accent hover:underline">Spending</Link>, and About you, your weekly
            target and your depth plan, in <Link to="/plan/rhythm" className="text-accent hover:underline">Plan</Link>.
          </>
        }
      />

      <div className="mt-4 flex items-center gap-3">
        <p className="text-sm font-medium" id="accent-label">Colour</p>
        <SavedNote of={colour} />
      </div>
      <p className="text-xs text-muted">So you can tell at a glance which subject you're in.</p>
      <SaveError of={colour} />
      <div role="radiogroup" aria-labelledby="accent-label" onKeyDown={(e) => onRadioArrows(e, (i) => colour.set(ACCENTS[i]))} className="mt-2 flex flex-wrap gap-2">
        {ACCENTS.map((a, i) => (
          <button
            key={a}
            type="button"
            role="radio"
            aria-checked={accent === a}
            tabIndex={radioStop(i, ACCENTS.indexOf(accent))}
            onClick={() => colour.set(a)}
            className={clsx(
              'inline-flex items-center gap-2 border px-2.5 py-1.5 text-sm transition-colors duration-150',
              accent === a ? 'border-accent' : 'border-border hover:border-border-strong',
            )}
          >
            <span aria-hidden className="h-3 w-3 rounded-full" style={{ background: `var(--subject-${a})` }} />
            {ACCENT_NAME[a]}
            {accent === a && <Check className="h-3.5 w-3.5 text-accent" aria-hidden />}
          </button>
        ))}
      </div>

      {active.length > 1 && (
        <div className="mt-5 border-t border-border pt-4">
          <Button size="sm" variant="ghost" className="-ml-3" loading={off.isPending} onClick={() => off.mutate(subject.id)}>
            Switch {subject.name} off
          </Button>
          <p className="mt-1 text-xs text-muted">Everything you learned stays: switch it back on below.</p>
        </div>
      )}
      {off.error != null && <div className="mt-3"><ErrorBox error={off.error} /></div>}
    </Card>
  )
}
