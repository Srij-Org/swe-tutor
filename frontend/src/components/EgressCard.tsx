// Settings → Shared database: how much of Supabase's free monthly reading allowance is used, as the
// app counts it (db/meter.py), and a place to put Supabase's own figure so the count follows it.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Database } from 'lucide-react'
import { useState } from 'react'
import { api, type Egress } from '../api'
import { Badge, Button, Card, ErrorBox, ProgressBar, SectionHeader } from './ui'
import { day, gb } from './egress'

export function EgressCard({ egress: e }: { egress: Egress }) {
  const qc = useQueryClient()
  const [used, setUsed] = useState('')
  const [cycleDay, setCycleDay] = useState(String(e.cycle_day))
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post('/settings/egress', { used_gb: Number(used), cycle_day: Number(cycleDay) }),
    onSuccess: () => {
      setUsed('')
      return qc.invalidateQueries({ queryKey: ['status'] })
    },
  })
  const n = Number(cycleDay)
  const valid = used.trim() !== '' && Number(used) >= 0 && Number.isInteger(n) && n >= 1 && n <= 28

  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Database}
        title="Shared database"
        subtitle={`Your computer and phone share a free Supabase database, which can send ${gb(e.quota_bytes)} a month. Going over never costs money, but Supabase can block it until the month resets.`}
        action={e.saver ? <Badge tone={e.urgent ? 'bad' : 'warn'}>saver mode</Badge> : undefined}
      />
      <ProgressBar className="mt-4" value={e.share} label="Shared database allowance used this month" tone={e.urgent ? 'bad' : e.saver ? 'warn' : 'accent'} />
      <p className="mt-2 text-sm">
        About {gb(e.used_bytes)} of {gb(e.quota_bytes)} used. Resets on {day(e.resets_on)}.
      </p>
      <p className="mt-1 text-xs text-muted">
        {e.read_at ? `Supabase's figure of ${gb(e.reading_bytes)} on ${day(e.read_at)}, plus what the app has read since` : `What the app has read since ${day(e.since)}`}
        : computer {gb(e.computer)}, phone {gb(e.phone)}. An estimate.
      </p>
      {e.saver && (
        <p className="mt-3 text-sm text-muted">
          Until it resets, backups wait, notes from your phone are written only when the app opens, and the menu's
          numbers update less often. Studying works as usual.
          {e.urgent && ' Quit Personal Tutor when you finish studying, to use as little as possible.'}
        </p>
      )}
      <form
        className="mt-5 flex flex-wrap items-end gap-3 border-t border-border pt-4"
        onSubmit={(ev) => {
          ev.preventDefault()
          if (valid) save.mutate()
        }}
      >
        <p className="w-full text-xs text-muted">
          To correct the estimate, copy the egress figure from Supabase's Usage page, and the day your billing month starts.
        </p>
        <label className="text-sm">
          <span className="block font-medium">Egress used (GB)</span>
          <input type="number" min={0} step="any" value={used} onChange={(ev) => setUsed(ev.target.value)} className="field mt-1 w-32 px-3 py-2" />
        </label>
        <label className="text-sm">
          <span className="block font-medium">Month starts on day</span>
          <input type="number" min={1} max={28} value={cycleDay} onChange={(ev) => setCycleDay(ev.target.value)} className="field mt-1 w-24 px-3 py-2" />
        </label>
        <Button type="submit" size="sm" disabled={!valid} loading={save.isPending}>
          Update
        </Button>
      </form>
      {save.error != null && <div className="mt-3"><ErrorBox error={save.error} /></div>}
    </Card>
  )
}
