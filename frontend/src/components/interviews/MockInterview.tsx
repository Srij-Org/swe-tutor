// A general timed mock interview (engine/interview_mock.py): the rounds you choose in one sitting,
// from an application's questions or the built-in practice ones, one timer, marks held back until
// the debrief at the end.
import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { Timer } from 'lucide-react'
import { useNavigate } from 'react-router'
import { api, ROUND_NAMES, type ApplicationSummary, type InterviewRound } from '../../api'
import { useKept } from '../../kept'
import { Button, Card, ErrorBox, SectionHeader, Segmented } from '../ui'

const LENGTHS = [45, 60, 90] // interview_mock.MOCK_LENGTHS
// interview_mock.ROUND_ORDER: "ai" is an AI-allowed coding round (a small project, the AI assistant beside you).
type MockRound = InterviewRound | 'ai'
const ROUNDS: MockRound[] = ['knowledge', 'coding', 'ai', 'design']
const ROUND_LABEL: Record<MockRound, string> = { ...ROUND_NAMES, ai: 'AI-allowed coding' }

export function MockInterview({ applications }: { applications: ApplicationSummary[] }) {
  const navigate = useNavigate()
  const ready = applications.filter((a) => a.status === 'active' && a.reviewed && !a.experience)
  const [appId, setAppId] = useKept<number | null>('mock application', ready[0]?.id ?? null)
  const [minutes, setMinutes] = useKept('mock minutes', 60)
  const [rounds, setRounds] = useKept<MockRound[]>('mock rounds', ['knowledge', 'coding'])
  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>('/interviews/mock', { application_id: appId, minutes, rounds }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const flip = (r: MockRound) => setRounds(rounds.includes(r) ? rounds.filter((x) => x !== r) : [...rounds, r])
  return (
    <Card className="p-5">
      <SectionHeader
        icon={Timer}
        title="Timed mock interview"
        subtitle="One sitting, one timer: a few knowledge questions, a coding question whose tests decide it, an AI-allowed coding round if you want one, a whole design question. Marks wait for the debrief at the end."
      />
      <label className="mt-4 block text-sm">
        <span className="text-muted">Questions from</span>
        <select
          value={appId ?? ''}
          onChange={(e) => setAppId(e.target.value ? Number(e.target.value) : null)}
          className="field mt-1 w-full px-2 py-1.5 text-sm"
        >
          {ready.map((a) => (
            <option key={a.id} value={a.id}>
              {a.company}, {a.role}
            </option>
          ))}
          <option value="">The practice questions</option>
        </select>
      </label>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Mock rounds">
        {ROUNDS.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={rounds.includes(r)}
            onClick={() => flip(r)}
            className={clsx(
              'border px-2.5 py-1 text-xs transition-colors',
              rounds.includes(r) ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:text-text',
            )}
          >
            {ROUND_LABEL[r]}
          </button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Segmented label="Mock length" options={LENGTHS.map((m) => ({ value: m, label: `${m} min` }))} value={minutes} onChange={setMinutes} size="sm" />
        <Button onClick={() => start.mutate()} loading={start.isPending} disabled={rounds.length === 0}>
          <Timer className="h-4 w-4" /> Start mock
        </Button>
      </div>
      <p className="mt-2 text-xs text-muted">
        A coding question takes about 25 minutes, an AI-allowed round about 40 and a design question about 35; what doesn't fit is left out, and the debrief says what.
      </p>
      {start.error && <ErrorBox error={start.error} />}
    </Card>
  )
}
