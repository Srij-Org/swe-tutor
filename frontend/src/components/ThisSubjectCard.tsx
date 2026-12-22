// Settings → This subject: what belongs to the subject you're in alone (each subject is its own
// space): its colour, its own monthly limit, and switching it off. About you, the weekly target and
// the depth plan are this subject's too, on the Plan page. Saves as you change it.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Check, Shapes } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { ACCENTS, api, type Accent, type StatusData } from '../api'
import { onRadioArrows, radioStop } from '../focus'
import { useCurrentSubject } from '../subject'
import { Button, Card, ErrorBox, ProgressBar, SectionHeader } from './ui'

const ACCENT_NAME: Record<Accent, string> = { orange: 'Orange', violet: 'Violet', blue: 'Blue', teal: 'Teal', magenta: 'Magenta' }

export function ThisSubjectCard({ status, limit }: { status: StatusData | undefined; limit: number | null }) {
  const qc = useQueryClient()
  const { subject, active } = useCurrentSubject()
  const [cap, setCap] = useState(limit == null ? '' : String(limit))
  const put = useMutation({
    meta: { inline: true },
    mutationFn: (settings: Record<string, unknown>) => api.put('/settings', { settings }),
    onSuccess: () => qc.invalidateQueries(),
  })
  const paint = useMutation({
    scope: { id: 'accent' }, // the last colour picked is the one kept
    meta: { inline: true },
    mutationFn: (accent: Accent) => api.put('/settings', { settings: { accent } }),
    onSuccess: () => qc.invalidateQueries(),
  })
  const off = useMutation({
    meta: { inline: true },
    mutationFn: (id: string) => api.put(`/subjects/${id}`, { active: false }),
    onSuccess: () => qc.invalidateQueries(), // the header moves you into another subject
  })
  if (!subject) return null
  const own = status?.budget.subject
  const accent = paint.isPending ? paint.variables : subject.accent
  const capNumber = cap.trim() === '' ? null : Number(cap)
  const capChanged = capNumber !== limit

  return (
    <Card className="mb-6">
      <SectionHeader
        icon={Shapes}
        title={`This subject: ${subject.name}`}
        subtitle={
          <>
            Each subject is its own space. These belong to {subject.name} alone; so do About you, your weekly
            target and your depth plan, in <Link to="/plan" className="text-accent hover:underline">Plan</Link>.
          </>
        }
      />

      <p className="mt-4 text-sm font-medium" id="accent-label">Colour</p>
      <p className="text-xs text-muted">So you can tell at a glance which subject you're in.</p>
      <div role="radiogroup" aria-labelledby="accent-label" onKeyDown={(e) => onRadioArrows(e, (i) => paint.mutate(ACCENTS[i]))} className="mt-2 flex flex-wrap gap-2">
        {ACCENTS.map((a, i) => (
          <button
            key={a}
            type="button"
            role="radio"
            aria-checked={accent === a}
            tabIndex={radioStop(i, ACCENTS.indexOf(accent))}
            onClick={() => paint.mutate(a)}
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

      <label className="mt-5 block text-sm">
        <span className="font-medium">Its own monthly limit (USD)</span>
        <span className="block text-xs text-muted">
          Inside your overall budget (Spending, below). Empty: no limit of its own. At the limit this subject's extras
          pause; studying keeps working.
        </span>
        <span className="mt-2 flex flex-wrap items-center gap-2">
          <input
            type="number"
            min={0}
            step="any"
            value={cap}
            placeholder="No limit"
            onChange={(e) => setCap(e.target.value)}
            className="field w-32 px-3 py-2"
          />
          <Button size="sm" disabled={!capChanged || (capNumber !== null && !(capNumber > 0))} loading={put.isPending}
            onClick={() => put.mutate({ subject_budget_usd: capNumber })}>
            Save limit
          </Button>
        </span>
      </label>
      {own && (
        <>
          {own.budget != null && (
            <ProgressBar className="mt-3" value={Math.min(1, own.spent / own.budget)} label={`${subject.name} budget used this month`}
              tone={own.exceeded ? 'bad' : own.warn ? 'warn' : 'accent'} />
          )}
          <p className="mt-2 text-xs text-muted">Spent ${own.spent.toFixed(2)} on {subject.name} this month.</p>
        </>
      )}

      {active.length > 1 && (
        <div className="mt-5 border-t border-border pt-4">
          <Button size="sm" variant="ghost" loading={off.isPending} onClick={() => off.mutate(subject.id)}>
            Switch {subject.name} off
          </Button>
          <p className="mt-1 text-xs text-muted">Everything you learned stays: switch it back on under Your subjects.</p>
        </div>
      )}
      {(paint.error ?? put.error ?? off.error) != null && <div className="mt-3"><ErrorBox error={paint.error ?? put.error ?? off.error} /></div>}
    </Card>
  )
}
