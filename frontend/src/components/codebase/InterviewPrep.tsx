// A codebase's Interview prep tab (engine/codebase_prep.py): pick the task types a live interview
// on it may ask of you, see how ready you are for each and how much of the codebase you've
// covered, then practise the weakest first with a skeptical interviewer.
import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { Map as MapIcon, Play, Target, Timer } from 'lucide-react'
import { useNavigate } from 'react-router'
import { api, type CodebaseDetail, type CodebasePatch, type CodebasePrep, type CodebaseTally, type CodebaseTaskType } from '../../api'
import { useKept } from '../../kept'
import { plural } from '../../text'
import { TopUpButton, WRITABLE_TASKS } from './TopUp'
import { Button, Card, ErrorBox, LevelDots, ProgressBar, SectionHeader, Segmented, Toggle } from '../ui'

const CHANGE_TASKS: CodebaseTaskType[] = ['feature', 'bugfix', 'refactor']

const KIND_TITLE: Record<CodebasePrep['coverage'][number]['kind'], string> = {
  module: 'Modules',
  flow: 'Flows',
  decision: 'Decisions',
  era: 'Eras of its history',
}

/** "3 of 5 right" or what's missing, for a tally. */
export function tallyText(t: CodebaseTally): string {
  if (t.questions === 0) return 'no questions yet'
  if (t.answered === 0) return `${plural(t.questions, 'question')}, none answered`
  return `${t.right} of ${t.questions} right`
}

function tone(t: CodebaseTally): 'good' | 'warn' | 'muted' {
  if (t.score !== null && t.score >= 0.8) return 'good'
  return t.answered > 0 ? 'warn' : 'muted'
}

export function PastWorkLink({ r, onLink }: { r: CodebaseDetail; onLink: (applicationId: number) => void }) {
  if (r.owner !== 'me' || r.past_work.length === 0) return null
  return (
    <div className="text-sm">
      <label className="block font-medium" htmlFor={`past-work-${r.slug}`}>
        Your past work
      </label>
      <p className="text-xs text-muted">Its Defend the design and Own every line questions also come up in your applications' drills.</p>
      <select
        id={`past-work-${r.slug}`}
        className="field mt-2 w-full px-2 py-1.5 text-sm"
        value={r.application_id ?? 0}
        onChange={(e) => onLink(Number(e.target.value))}
      >
        <option value={0}>Not linked</option>
        {r.past_work.map((a) => (
          <option key={a.id} value={a.id}>
            {a.company}: {a.role}
          </option>
        ))}
      </select>
    </div>
  )
}

export function InterviewPrep({ r, onPatch, onLink }: { r: CodebaseDetail; onPatch: (body: CodebasePatch) => void; onLink: (applicationId: number) => void }) {
  const navigate = useNavigate()
  const p = r.prep
  const [minutes, setMinutes] = useKept<number>('prep minutes', p.lengths.includes(30) ? 30 : (p.lengths[0] ?? 30))
  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>(`/codebases/${r.slug}/prep/session`, { minutes }),
    onSuccess: (res) => navigate(`/session/${res.session_id}`),
  })
  const toggle = (t: CodebaseTaskType) => onPatch({ prep_tasks: p.tasks.includes(t) ? p.tasks.filter((x) => x !== t) : [...p.tasks, t] })
  const picked = p.task_types.filter((t) => p.tasks.includes(t.id))
  const shown = picked.length > 0 ? picked : p.task_types
  const weakest = [...shown].filter((t) => t.questions > 0).sort((a, b) => (a.score ?? 0) - (b.score ?? 0))[0]
  const needsTests = p.tasks.some((t) => CHANGE_TASKS.includes(t)) && !r.tests.prepared
  const empty = p.task_types.filter((t) => p.tasks.includes(t.id) && t.questions === 0)
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="min-w-0 space-y-6 lg:col-span-2">
        <Card className="p-5">
          <SectionHeader
            icon={Target}
            title="Practise for the interview"
            subtitle={
              picked.length > 0
                ? 'The task types you picked, weakest first, a couple of questions each, never above your rung on its topics.'
                : 'Pick the task types the interview may ask of you (right). Until you do, it practises all of them.'
            }
          />
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Segmented label="Length" options={p.lengths.map((m) => ({ value: m, label: `${m} min` }))} value={minutes} onChange={setMinutes} size="sm" />
            <Button variant="primary" onClick={() => start.mutate()} loading={start.isPending} disabled={r.status === 'archived'}>
              <Play className="h-4 w-4" /> Start prep
            </Button>
            {weakest && <span className="text-sm text-muted">Weakest first: {weakest.name}.</span>}
          </div>
          {start.error && <ErrorBox error={start.error} />}
          {needsTests && <p className="mt-3 text-sm text-muted">Its test env isn't prepared, so change tasks are marked on the change alone. Prepare it on Learn.</p>}
          {empty.length > 0 && (
            <p className="mt-2 text-sm text-muted">
              No questions yet for: {empty.map((t) => t.name).join(', ')}. Write some here, or ask Claude Code for a top-up (Learn,
              Keeping it current){empty.some((t) => !WRITABLE_TASKS.includes(t.id)) && ', which writes change tasks: their hidden tests are checked there'}.
            </p>
          )}
          <ul className="mt-5 space-y-3">
            {shown.map((t) => (
              <li key={t.id} className="text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">{t.name}</span>
                  <span className="font-mono text-xs text-muted">
                    {t.score === null ? '' : `${Math.round(t.score * 100)}% · `}
                    {tallyText(t)}
                  </span>
                </div>
                <ProgressBar value={t.score ?? 0} tone={tone(t) === 'good' ? 'good' : 'accent'} className="mt-1.5" />
                {t.questions === 0 && WRITABLE_TASKS.includes(t.id) && (
                  <div className="mt-1.5">
                    <TopUpButton slug={r.slug} body={{ task: t.id }} label={`Write more ${t.name} questions`} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
        <MockCard r={r} />
        <Coverage p={p} />
      </div>
      <div className="min-w-0 space-y-6">
        <Card className="p-5">
          <SectionHeader icon={Target} title="What you'll be asked to do" subtitle="Picking one switches on the mode its questions belong to." />
          <div className="mt-3 space-y-1">
            {p.task_types.map((t) => (
              <Toggle
                key={t.id}
                checked={p.tasks.includes(t.id)}
                onChange={() => toggle(t.id)}
                label={
                  <>
                    {t.name}
                    <span className="ml-2 font-mono text-xs font-normal text-faint">{plural(t.questions, 'question')}</span>
                  </>
                }
                description={t.blurb}
              />
            ))}
          </div>
          <div className="mt-3 border-t border-border pt-3">
            <Toggle
              checked={p.skeptical}
              onChange={(v) => onPatch({ skeptical: v })}
              label="Skeptical interviewer"
              description="Follow-ups push on your least supported claim, and a reason only counts when it's tied to this code or a trade-off with its cost."
            />
          </div>
          <div className="mt-3 border-t border-border pt-3 empty:hidden">
            <PastWorkLink r={r} onLink={onLink} />
          </div>
        </Card>
      </div>
    </div>
  )
}

/** A timed mock: its length and the tasks it chains, between orienting and a defend exchange. */
function MockCard({ r }: { r: CodebaseDetail }) {
  const navigate = useNavigate()
  const p = r.prep
  const available = p.task_types.filter((t) => t.questions > 0)
  const [minutes, setMinutes] = useKept<number>('mock minutes', p.mock_lengths.includes(45) ? 45 : (p.mock_lengths[0] ?? 45))
  const chosen = available.filter((t) => p.tasks.includes(t.id))
  const [tasks, setTasks] = useKept<CodebaseTaskType[]>('mock tasks', (chosen.length > 0 ? chosen : available).map((t) => t.id))
  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>(`/codebases/${r.slug}/mock`, { minutes, tasks }),
    onSuccess: (res) => navigate(`/session/${res.session_id}`),
  })
  const flip = (t: CodebaseTaskType) => setTasks(tasks.includes(t) ? tasks.filter((x) => x !== t) : [...tasks, t])
  return (
    <Card className="p-5">
      <SectionHeader
        icon={Timer}
        title="Timed mock interview"
        subtitle="One timer. A couple of questions to orient, one question for each task you choose, then defending a design decision. Marks are held back until the debrief at the end."
      />
      {available.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Its bank has no task questions yet: ask Claude Code for a top-up.</p>
      ) : (
        <>
          <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Mock tasks">
            {available.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={tasks.includes(t.id)}
                onClick={() => flip(t.id)}
                className={clsx(
                  'rounded-md border px-2.5 py-1 text-xs transition-colors',
                  tasks.includes(t.id) ? 'border-accent bg-accent-soft text-accent' : 'border-border text-muted hover:text-text',
                )}
              >
                {t.name}
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Segmented label="Mock length" options={p.mock_lengths.map((m) => ({ value: m, label: `${m} min` }))} value={minutes} onChange={setMinutes} size="sm" />
            <Button onClick={() => start.mutate()} loading={start.isPending} disabled={tasks.length === 0 || r.status === 'archived'}>
              <Timer className="h-4 w-4" /> Start mock
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted">A change task takes about 25 minutes of it; what doesn't fit is left out, and the debrief says what.</p>
          {start.error && <ErrorBox error={start.error} />}
        </>
      )}
    </Card>
  )
}

function Coverage({ p }: { p: CodebasePrep }) {
  const kinds = (Object.keys(KIND_TITLE) as (keyof typeof KIND_TITLE)[]).filter((k) => p.coverage.some((c) => c.kind === k))
  const untaught = p.coverage.filter((c) => c.topics.length === 0 && c.questions === 0).length
  return (
    <Card className="p-5">
      <SectionHeader
        icon={MapIcon}
        title="What you've covered"
        subtitle="Every module, flow, decision and era: how deep its topics go for you, and how you did on the questions about it."
      />
      {kinds.length === 0 && <p className="mt-3 text-sm text-muted">Its breakdown has nothing to map yet.</p>}
      {kinds.map((k) => (
        <section key={k} className="mt-4">
          <h3 className="eyebrow text-muted">{KIND_TITLE[k]}</h3>
          <ul className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {p.coverage
              .filter((c) => c.kind === k)
              .map((c) => (
                <li
                  key={c.id}
                  className={clsx(
                    'min-w-0 rounded-lg border px-3 py-2 text-sm',
                    tone(c) === 'good' ? 'border-good/50' : tone(c) === 'warn' ? 'border-warn/50' : 'border-border',
                  )}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate font-medium" title={c.name}>
                      {c.name}
                    </span>
                    {c.target > 0 && <LevelDots edge={c.edge} target={c.target} />}
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    {tallyText(c)}
                    {c.topics.length === 0 && c.questions > 0 && ' · no topic of its own'}
                  </p>
                </li>
              ))}
          </ul>
        </section>
      ))}
      {untaught > 0 && (
        <p className="mt-4 text-xs text-muted">
          {plural(untaught, 'part')} with no topic or question yet: a top-up from Claude Code can add them
          (topics name what they teach with <code>covers</code>).
        </p>
      )}
    </Card>
  )
}
