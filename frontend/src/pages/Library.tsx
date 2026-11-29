import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookOpen, CalendarClock, Check, ChevronRight, Code2, ExternalLink, Library, Lock, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { useDraft } from '../drafts'
import { api, isShortResource, type LeetCodeProblem, type Resource } from '../api'
import { Markdown } from '../components/Markdown'
import { ResourceRow } from '../components/ResourceRow'
import { Badge, Button, Card, Chip, Dialog, Empty, ErrorBox, IconTile, LinkButton, Loading, PAGE, PageHeader, ProgressBar, Ring, ROW, ROW_ABOVE, ROW_LINK, SectionHeader, Segmented } from '../components/ui'

/** Practice → Library: resources found for your frontier topics. */
export function LibraryPage() {
  return (
    <div className={PAGE}>
      <PageHeader icon={Library} title="Library" subtitle="Videos, articles and courses found for your frontier topics." />
      <Resources />
    </div>
  )
}

/** Practice → LeetCode: problems mapped to the patterns you've learned. */
export function LeetCodePage() {
  return (
    <div className={PAGE}>
      <PageHeader icon={Code2} title="LeetCode" subtitle="Problems mapped to the patterns you've learned, and the ones due to re-solve." />
      <LeetCode />
    </div>
  )
}

function Resources() {
  const qc = useQueryClient()
  const res = useQuery({ queryKey: ['resources'], queryFn: () => api.get<Resource[]>('/resources') })
  // Quick or deep dives, one at a time: in the address (?length=deep), so Back and links keep it.
  const [params, setParams] = useSearchParams()
  const length: 'quick' | 'deep' = params.get('length') === 'deep' ? 'deep' : 'quick'
  const [kind, setKind] = useState('all')
  const [now, setNow] = useState(true)
  if (res.isLoading) return <Loading shape="section" />
  if (res.error) return <ErrorBox error={res.error} onRetry={() => res.refetch()} />
  if (res.data!.length === 0)
    return (
      <Empty icon={BookOpen} title="No resources yet">
        Open a topic you're learning and press <strong>Find resources</strong>: the tutor searches the web for short
        videos and articles at your level and checks every link.
        <p className="mt-3">
          <LinkButton size="sm" to="/map">
            Choose a topic on the map
          </LinkButton>
        </p>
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
  const quick = all.filter(isShortResource)
  const deep = all.filter((r) => !isShortResource(r))
  const toDo = (rs: Resource[]) => rs.filter((r) => r.status === 'todo' || r.status === 'doing').length
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Length"
          value={length}
          onChange={(v) => setParams(v === 'deep' ? { length: 'deep' } : {}, { replace: true })}
          options={[
            { value: 'quick', label: <>Quick <span className="ml-1 font-mono text-xs opacity-70">{toDo(quick)}</span></> },
            { value: 'deep', label: <>Deep dives <span className="ml-1 font-mono text-xs opacity-70">{toDo(deep)}</span></> },
          ]}
        />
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
        {kinds.length > 1 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Kind">
            {['all', ...kinds].map((k) => (
              <Chip key={k} active={kind === k} onClick={() => setKind(k)}>
                {k}
              </Chip>
            ))}
          </div>
        )}
      </div>
      {now && scoped.length === 0 && (
        <p className="text-sm text-muted">
          Nothing for the topics you've studied in the last two weeks. Lessons suggest a short video when there is one;
          press <strong>Everything</strong> to see the whole library.
        </p>
      )}
      {length === 'quick' ? (
        <Shelf
          label="Quick"
          subtitle="15 minutes or less: short videos and articles you can finish in one sitting."
          items={quick}
          empty="Nothing short here yet. Press Find resources on a topic: the tutor looks for short videos first."
          onChange={refresh}
        />
      ) : (
        <Shelf
          label="Deep dives"
          subtitle="Longer reads, long videos and courses, for when you want to go further."
          items={deep}
          empty="No long resources here."
          onChange={refresh}
        />
      )}
    </div>
  )
}

/** One length's resources: what's open first, and what's done or skipped folded away below (with Undo
 * on each, so nothing disappears). */
function Shelf({ label, subtitle, items, empty, onChange }: { label: string; subtitle: string; items: Resource[]; empty: string; onChange: () => void }) {
  const open = [...items.filter((r) => r.status === 'doing'), ...items.filter((r) => r.status === 'todo')]
  const finished = [...items.filter((r) => r.status === 'done'), ...items.filter((r) => r.status === 'skipped')]
  return (
    <section aria-label={label}>
      <p className="mb-3 text-sm text-muted">{subtitle}</p>
      {items.length === 0 && <p className="text-sm text-muted">{empty}</p>}
      {items.length > 0 && open.length === 0 && <p className="text-sm text-good">All done here. Nice work.</p>}
      <div className="space-y-2">
        {open.map((r) => (
          <ResourceRow key={r.id} r={r} showTopic onChange={onChange} />
        ))}
      </div>
      {finished.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm text-muted">Done or skipped ({finished.length})</summary>
          <div className="mt-3 space-y-2">
            {finished.map((r) => (
              <ResourceRow key={r.id} r={r} showTopic onChange={onChange} />
            ))}
          </div>
        </details>
      )}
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
              <SectionHeader as="h3" icon={CalendarClock} title="Re-solve from scratch" />
              <ProblemList problems={d.due.map((s) => bySlug.get(s)!)} onOpen={setOpen} />
            </Card>
          )}
          {d.recommended.length > 0 && (
            <Card>
              <SectionHeader as="h3" icon={Sparkles} title="Recommended next" />
              <ProblemList problems={d.recommended.map((s) => bySlug.get(s)!)} onOpen={setOpen} />
            </Card>
          )}
        </div>
      )}
      <section aria-label="Patterns">
        <SectionHeader as="h3" icon={Code2} title="By pattern" subtitle="Open one to see its problems. Unlocked patterns come first." />
        <ul className="mt-3 divide-y divide-border border border-border">
          {[...patterns]
            .sort((x, y) => Number(!d.problems.find((p) => p.pattern === x)?.unlocked) - Number(!d.problems.find((p) => p.pattern === y)?.unlocked))
            .map((pattern) => {
              const ps = d.problems.filter((p) => p.pattern === pattern)
              const unlocked = ps[0]?.unlocked
              const done = ps.filter((p) => p.status === 'solved').length
              return (
                <li key={pattern}>
                  <details className="group">
                    <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2.5 text-sm hover:bg-surface-2">
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-90" aria-hidden />
                      <IconTile icon={unlocked ? Code2 : Lock} size="sm" tone={unlocked ? undefined : 'muted'} />
                      <span className={clsx('min-w-0 flex-1 truncate font-medium', !unlocked && 'text-muted')}>{pattern}</span>
                      <span className="w-20 shrink-0">
                        <ProgressBar value={done / ps.length} label={`${pattern}: problems done`} />
                      </span>
                      <span className="w-10 shrink-0 text-right text-xs text-muted tabular-nums">
                        {done}/{ps.length}
                      </span>
                    </summary>
                    <div className="px-3 pb-3">
                      <ProblemList problems={ps} onOpen={setOpen} />
                    </div>
                  </details>
                </li>
              )
            })}
        </ul>
      </section>
      {open && <SubmitDialog problem={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function ProblemList({ problems, onOpen }: { problems: LeetCodeProblem[]; onOpen: (p: LeetCodeProblem) => void }) {
  return (
    <ul className="mt-3 divide-y divide-border border border-border">
      {problems.map((p) => (
        <li key={p.slug} className={clsx(ROW, 'flex items-center justify-between gap-3 px-3 py-2 text-sm', !p.unlocked && 'opacity-50')}>
          <a href={p.url} target="_blank" rel="noreferrer" className={clsx(ROW_LINK, 'inline-flex min-w-0 items-center gap-1 font-normal!')}>
            <span className="truncate">{p.title}</span> <ExternalLink className="h-3 w-3 shrink-0" />
          </a>
          <div className={clsx(ROW_ABOVE, 'flex shrink-0 items-center gap-2')}>
            {p.premium && <Badge>premium</Badge>}
            <Badge tone="neutral">{p.difficulty}</Badge>
            {p.status === 'solved' && (
              <Badge tone="accent">
                <Check className="h-3 w-3" aria-label="Solved" /> {Math.round((p.review.score ?? 0) * 100)}%
              </Badge>
            )}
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
  // Kept if the dialog closes (a stray click, Esc, another page): it's there when you open it again.
  const [code, setCode, forget] = useDraft<string>(`leetcode:${problem.slug}`, () => '')
  const [minutes, setMinutes] = useState('')
  const [usedHelp, setUsedHelp] = useState(false)
  const submit = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.post<{ review: { score: number; feedback: string; verdict: string }; next_resolve: string }>(
        `/leetcode/${problem.slug}/submit`,
        { code, minutes: minutes ? Number(minutes) : null, used_help: usedHelp },
      ),
    onSuccess: () => {
      forget()
      qc.invalidateQueries({ queryKey: ['leetcode'] })
    },
  })
  return (
    <Dialog label={`Submit ${problem.title}`} onClose={onClose} className="max-w-2xl p-6">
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
              autoFocus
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
    </Dialog>
  )
}
