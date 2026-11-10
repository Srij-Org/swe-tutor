import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookOpen, CalendarClock, Code2, ExternalLink, Library, Lock, Sparkles, Zap } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { api, isShortResource, type LeetCodeProblem, type Resource } from '../api'
import { Markdown } from '../components/Markdown'
import { ResourceRow } from '../components/ResourceRow'
import { Badge, Button, Card, Chip, Empty, ErrorBox, IconTile, Loading, PageHeader, Ring, SectionHeader, Segmented, type Tone } from '../components/ui'

export function LibraryPage() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'leetcode' ? 'leetcode' : 'resources'
  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <PageHeader
        icon={Library}
        tone="violet"
        title="Library"
        subtitle="Resources found for your frontier topics, and LeetCode practice mapped to the patterns you've learned."
        actions={
          <Segmented
            label="Library section"
            value={tab}
            onChange={(t) => setParams(t === 'resources' ? {} : { tab: t })}
            options={[
              { value: 'resources', label: 'Resources' },
              { value: 'leetcode', label: 'LeetCode' },
            ]}
          />
        }
      />
      {tab === 'resources' ? <Resources /> : <LeetCode />}
    </div>
  )
}

function Resources() {
  const qc = useQueryClient()
  const res = useQuery({ queryKey: ['resources'], queryFn: () => api.get<Resource[]>('/resources') })
  const [kind, setKind] = useState('all')
  const [now, setNow] = useState(true)
  if (res.isLoading) return <Loading shape="section" />
  if (res.error) return <ErrorBox error={res.error} onRetry={() => res.refetch()} />
  if (res.data!.length === 0)
    return (
      <Empty icon={BookOpen} title="No resources yet">
        Open a topic on your frontier and press <strong>Find resources</strong>: the tutor searches the web for short
        videos and articles at your level and checks every link.
      </Empty>
    )
  // "Studying now": what you're learning this fortnight, at most 3 open per topic (a short list
  // gets used; a long one doesn't). "Everything" shows the whole library.
  const perTopic = new Map<string, number>()
  const inNow = (r: Resource) => {
    if (!r.current) return false
    if (r.status !== 'todo' && r.status !== 'doing') return true
    const n = perTopic.get(r.topic_id) ?? 0
    perTopic.set(r.topic_id, n + 1)
    return n < 3
  }
  const ordered = [...res.data!].sort((a, b) => Number(b.status === 'doing') - Number(a.status === 'doing'))
  const scoped = now ? ordered.filter(inNow) : res.data!
  const all = scoped.filter((r) => kind === 'all' || r.kind === kind)
  const kinds = Array.from(new Set(res.data!.map((r) => r.kind)))
  const refresh = () => qc.invalidateQueries({ queryKey: ['resources'] })
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          size="sm"
          label="Scope"
          value={now}
          onChange={setNow}
          options={[
            { value: true, label: 'Studying now' },
            { value: false, label: 'Everything' },
          ]}
        />
        <div className="flex flex-wrap gap-1.5">
          {['all', ...kinds].map((k) => (
            <Chip key={k} active={kind === k} onClick={() => setKind(k)}>
              {k}
            </Chip>
          ))}
        </div>
      </div>
      {now && scoped.length === 0 && (
        <p className="text-sm text-muted">
          Nothing for the topics you've studied in the last two weeks. Lessons suggest a short video when there is one;
          press <strong>Everything</strong> to see the whole library.
        </p>
      )}
      <Shelf
        icon={Zap}
        tone="violet"
        title="Quick: 15 minutes or less"
        subtitle="Short videos and articles you can finish in one sitting."
        items={all.filter(isShortResource)}
        empty="Nothing short here yet. Press Find resources on a topic: the tutor now looks for short videos first."
        onChange={refresh}
      />
      <Shelf
        icon={BookOpen}
        tone="violet"
        title="Deep dives"
        subtitle="Longer reads, long videos and courses, for when you want to go further."
        items={all.filter((r) => !isShortResource(r))}
        empty="No long resources here."
        onChange={refresh}
      />
    </div>
  )
}

function Shelf({
  icon,
  tone,
  title,
  subtitle,
  items,
  empty,
  onChange,
}: {
  icon: typeof Zap
  tone: Tone
  title: string
  subtitle: string
  items: Resource[]
  empty: string
  onChange: () => void
}) {
  const open = [...items.filter((r) => r.status === 'doing'), ...items.filter((r) => r.status === 'todo')]
  const done = items.filter((r) => r.status === 'done')
  const skipped = items.filter((r) => r.status === 'skipped')
  return (
    <section>
      <SectionHeader
        className="mb-3"
        icon={icon}
        tone={tone}
        title={<span className="text-lg">{title}</span>}
        subtitle={subtitle}
        action={
          <span className="rounded-full bg-surface-2 px-2.5 py-1 text-xs text-muted tabular-nums">
            {open.length} to do · {done.length} done
          </span>
        }
      />
      {items.length === 0 && <p className="text-sm text-muted">{empty}</p>}
      {items.length > 0 && open.length === 0 && <p className="text-sm text-good">All done here. Nice work.</p>}
      <div className="space-y-2">
        {/* Finished ones stay visible at the bottom (with Undo), so nothing disappears. */}
        {[...open, ...done, ...skipped].map((r) => (
          <ResourceRow key={r.id} r={r} showTopic onChange={onChange} />
        ))}
      </div>
    </section>
  )
}

type LeetData = { problems: LeetCodeProblem[]; recommended: string[]; due: string[] }

function LeetCode() {
  const data = useQuery({ queryKey: ['leetcode'], queryFn: () => api.get<LeetData>('/leetcode') })
  const [open, setOpen] = useState<LeetCodeProblem | null>(null)
  if (data.isLoading) return <Loading shape="section" />
  if (data.error) return <ErrorBox error={data.error} onRetry={() => data.refetch()} />
  const d = data.data!
  const bySlug = new Map(d.problems.map((p) => [p.slug, p]))
  const patterns = Array.from(new Set(d.problems.map((p) => p.pattern)))
  const solved = d.problems.filter((p) => p.status === 'solved').length

  return (
    <div className="space-y-8">
      <Card className="flex items-center gap-5">
        <Ring value={solved / 150} size={68} stroke={7} label={`${solved} of 150 solved`}>
          <span className="text-sm font-semibold tabular-nums">{solved}</span>
        </Ring>
        <div>
          <p className="font-semibold">NeetCode 150: {solved}/150 solved</p>
          <p className="text-sm text-muted">
            A pattern unlocks when you can explain it (L2 on its topic). Solve on LeetCode, then paste your solution here
            for review; solved problems come back for re-solving from scratch on a spaced schedule.
          </p>
        </div>
      </Card>
      {(d.due.length > 0 || d.recommended.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          {d.due.length > 0 && (
            <Card>
              <SectionHeader as="h3" icon={CalendarClock} tone="violet" title="Re-solve from scratch" />
              <ProblemList problems={d.due.map((s) => bySlug.get(s)!)} onOpen={setOpen} />
            </Card>
          )}
          {d.recommended.length > 0 && (
            <Card>
              <SectionHeader as="h3" icon={Sparkles} tone="violet" title="Recommended next" />
              <ProblemList problems={d.recommended.map((s) => bySlug.get(s)!)} onOpen={setOpen} />
            </Card>
          )}
        </div>
      )}
      {patterns.map((pattern) => {
        const ps = d.problems.filter((p) => p.pattern === pattern)
        const unlocked = ps[0]?.unlocked
        const done = ps.filter((p) => p.status === 'solved').length
        return (
          <section key={pattern}>
            <div className="mb-2 flex items-center gap-3">
              <IconTile icon={unlocked ? Code2 : Lock} size="sm" tone={unlocked ? 'violet' : 'slate'} />
              <h2 className="font-semibold">{pattern}</h2>
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-2">
                <div className="h-full rounded-full bg-good transition-[width] duration-700" style={{ width: `${(done / ps.length) * 100}%` }} />
              </div>
              <span className="text-xs text-muted tabular-nums">
                {done}/{ps.length}
              </span>
            </div>
            <ProblemList problems={ps} onOpen={setOpen} />
          </section>
        )
      })}
      {open && <SubmitDialog problem={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function ProblemList({ problems, onOpen }: { problems: LeetCodeProblem[]; onOpen: (p: LeetCodeProblem) => void }) {
  return (
    <ul className="mt-3 divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface shadow-card">
      {problems.map((p) => (
        <li key={p.slug} className={clsx('flex items-center justify-between gap-3 px-3 py-2 text-sm transition-colors hover:bg-surface-2/50', !p.unlocked && 'opacity-50')}>
          <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 hover:text-accent">
            <span className="truncate">{p.title}</span> <ExternalLink className="h-3 w-3 shrink-0" />
          </a>
          <div className="flex shrink-0 items-center gap-2">
            {p.premium && <Badge>premium</Badge>}
            <Badge tone={p.difficulty === 'Easy' ? 'good' : p.difficulty === 'Medium' ? 'warn' : 'bad'}>{p.difficulty}</Badge>
            {p.status === 'solved' && <Badge tone="accent">✓ {Math.round((p.review.score ?? 0) * 100)}%</Badge>}
            <Button size="sm" variant="ghost" onClick={() => onOpen(p)} disabled={!p.unlocked}>
              {p.status === 'solved' ? 'Re-submit' : 'Submit'}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  )
}

function SubmitDialog({ problem, onClose }: { problem: LeetCodeProblem; onClose: () => void }) {
  const qc = useQueryClient()
  const [code, setCode] = useState('')
  const [minutes, setMinutes] = useState('')
  const [usedHelp, setUsedHelp] = useState(false)
  const submit = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.post<{ review: { score: number; feedback: string; verdict: string }; next_resolve: string }>(
        `/leetcode/${problem.slug}/submit`,
        { code, minutes: minutes ? Number(minutes) : null, used_help: usedHelp },
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['leetcode'] }),
  })
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-2xl animate-pop overflow-y-auto surface rounded-xl border border-border p-6 shadow-lift" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-semibold">{problem.title}</h2>
        <p className="text-sm text-muted">
          {problem.pattern} · {problem.difficulty}
        </p>
        {!submit.data ? (
          <div className="mt-4 space-y-3">
            <textarea
              value={code}
              onChange={(e) => setCode(e.target.value)}
              rows={14}
              spellCheck={false}
              placeholder="Paste your accepted solution…"
              className="field w-full p-3 font-mono text-sm"
            />
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <label className="flex items-center gap-2">
                Minutes taken
                <input
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ''))}
                  className="field w-16 px-2 py-1"
                />
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={usedHelp} onChange={(e) => setUsedHelp(e.target.checked)} />I looked at
                hints or a solution
              </label>
            </div>
            {submit.error && <ErrorBox error={submit.error} />}
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => submit.mutate()} loading={submit.isPending} disabled={!code.trim()}>
                Get review
              </Button>
              <Button variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <p className="font-medium">Score: {Math.round(submit.data.review.score * 100)}%</p>
            <Markdown>{submit.data.review.feedback}</Markdown>
            <p className="text-sm text-muted">
              Re-solve from scratch around {new Date(submit.data.next_resolve).toLocaleDateString()}.
            </p>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
