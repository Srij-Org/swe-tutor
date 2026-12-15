// How long the next session on the same picks runs, and the button that starts it: on the Study
// page's recent and saved picks, and at the end of a custom session.
import { Play } from 'lucide-react'
import { useState } from 'react'
import { CUSTOM_MAX, CUSTOM_MIN } from '../customSession'
import { Button, NumberField } from './ui'

export function CustomLength({
  title,
  minutes: last,
  onStart,
  primary,
  disabled,
  loading,
}: {
  title: string
  minutes: number // what the box starts at: the length used last
  onStart: (minutes: number) => void
  primary?: boolean
  disabled?: boolean
  loading?: boolean
}) {
  // Only what was typed is kept, so a newer last length (a refetch) still shows.
  const [chosen, setChosen] = useState<number | null>(null)
  const minutes = chosen ?? last
  return (
    <div className="flex shrink-0 items-center gap-2 text-sm text-muted">
      <NumberField
        label={`Minutes for ${title}`}
        min={CUSTOM_MIN}
        max={CUSTOM_MAX}
        step={5}
        value={minutes}
        onChange={(m) => setChosen(Math.round(m))}
      />
      min
      <Button
        size="sm"
        variant={primary ? 'primary' : 'secondary'}
        aria-label={`Start ${title}`}
        disabled={disabled}
        loading={loading}
        onClick={() => onStart(minutes)}
      >
        <Play className="h-4 w-4" /> Start
      </Button>
    </div>
  )
}
