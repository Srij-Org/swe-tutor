import { useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookOpen, CalendarClock, Check, ChevronRight, Code2, ExternalLink, History, Library, Lock, Play, Sparkles } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api, CORRECT_SCORE, isShortResource, PARTLY_SCORE, type LeetCodeLock, type LeetCodeProblem, type LeetCodeSubmission, type Resource } from '../api'
import { ReviewLessons } from '../components/LessonSuggestions'
import { Fold } from '../components/Fold'
import { LeetCodeSubmit, type LeetCodeReview } from '../components/LeetCodeSubmit'
import { Markdown } from '../components/Markdown'
import { ResourceRow } from '../components/ResourceRow'
import { useKept } from '../kept'
import { plural } from '../text'
import { Badge, Button, Card, Chip, Dialog, Empty, ErrorBox, IconTile, LinkButton, Loading, PAGE, PageHeader, ProgressBar, Ring, ROW, ROW_ABOVE, ROW_LINK, SectionHeader, Segmented, Tip } from '../components/ui'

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
  const [kind, setKind] = useKept('kind', 'all')
  const [now, setNow] = useKept('now', true)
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
  // An empty shelf says what emptied it (the kind picked, "Studying now", or nothing found yet), and
  // undoes a filter that did.
  const short = length === 'quick'
  const fits = (r: Resource) => isShortResource(r) === short
  const empty = scoped.some(fits) ? (
    <>
      Nothing {short ? 'short' : 'long'} of the kind you picked ({kind}).
      <Button size="sm" onClick={() => setKind('all')}>Show every kind</Button>
    </>
  ) : now && res.data!.some(fits) ? (
    <>
      Nothing {short ? 'short' : 'long'} under Studying now, which keeps to a few for each topic of the last two weeks.
      <Button size="sm" onClick={() => setNow(false)}>Show everything</Button>
    </>
  ) : short ? (
    'Nothing short here yet. Press Find resources on a topic: the tutor looks for short videos first.'
  ) : (
    'No long resources here.'
  )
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
      {short ? (
        <Shelf
          label="Quick"
          subtitle="15 minutes or less: short videos and articles you can finish in one sitting."
          items={quick}
          empty={empty}
          onChange={refresh}
        />
      ) : (
        <Shelf
          label="Deep dives"
          subtitle="Longer reads, long videos and courses, for when you want to go further."
          items={deep}
          empty={empty}
          onChange={refresh}
        />
      )}
    </div>
  )
}

/** One length's resources: what's open first, and what's done or skipped folded away below (with Undo
 * on each, so nothing disappears). */
function Shelf({ label, subtitle, items, empty, onChange }: { label: string; subtitle: string; items: Resource[]; empty: ReactNode; onChange: () => void }) {
  const open = [...items.filter((r) => r.status === 'doing'), ...items.filter((r) => r.status === 'todo')]
  const finished = [...items.filter((r) => r.status === 'done'), ...items.filter((r) => r.status === 'skipped')]
  return (
    <section aria-label={label}>
      <p className="mb-3 text-sm text-muted">{subtitle}</p>
      {items.length === 0 && <div className="flex flex-wrap items-center gap-3 text-sm text-muted">{empty}</div>}
      {items.length > 0 && open.length === 0 && <p className="text-sm text-good">All done here. Nice work.</p>}
      <div className="space-y-2">
        {open.map((r) => (
          <ResourceRow key={r.id} r={r} showTopic onChange={onChange} />
        ))}
      </div>
      {finished.length > 0 && (
        <Fold name={`finished ${label}`} className="mt-4">
          <summary className="cursor-pointer text-sm text-muted">Done or skipped ({finished.length})</summary>
          <div className="mt-3 space-y-2">
            {finished.map((r) => (
              <ResourceRow key={r.id} r={r} showTopic onChange={onChange} />
            ))}
          </div>
        </Fold>
      )}
    </section>
  )
}

type LeetData = { problems: LeetCodeProblem[]; recommended: string[]; due: string[]; locked: Record<string, LeetCodeLock> }

function LeetCode() {
  const data = useQuery({ queryKey: ['leetcode'], queryFn: () => api.get<LeetData>('/leetcode') })
  const [open, setOpen] = useState<LeetCodeProblem | null>(null)
  const [past, setPast] = useState<LeetCodeProblem | null>(null)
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
            Problems open as you learn their pattern's topic: Easy ones once you can recall it (L1), Medium once you can
            explain it (L2), Hard once you can apply it (L3). Solve on LeetCode, then paste your solution here for review
            (every review is kept: Past reviews beside a solved problem); solved problems come back for re-solving from scratch on a spaced schedule, and daily sessions bring one in
            every other day or so.
          </p>
        </div>
      </Card>
      {(d.due.length > 0 || d.recommended.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          {d.due.length > 0 && (
            <Card>
              <SectionHeader as="h3" icon={CalendarClock} title="Re-solve from scratch" />
              <ProblemList problems={d.due.map((s) => bySlug.get(s)!)} onOpen={setOpen} onPast={setPast} />
            </Card>
          )}
          {d.recommended.length > 0 && (
            <Card>
              <SectionHeader as="h3" icon={Sparkles} title="Recommended next" />
              <ProblemList problems={d.recommended.map((s) => bySlug.get(s)!)} onOpen={setOpen} onPast={setPast} />
            </Card>
          )}
        </div>
      )}
      <section aria-label="Patterns">
        <SectionHeader as="h3" icon={Code2} title="By pattern" subtitle="Open one to see its problems, or, while it's locked, the topics that open it. Unlocked patterns come first." />
        <ul className="mt-3 divide-y divide-border border border-border">
          {[...patterns]
            .sort((x, y) => Number(!d.problems.some((p) => p.pattern === x && p.unlocked)) - Number(!d.problems.some((p) => p.pattern === y && p.unlocked)))
            .map((pattern) => {
              const ps = d.problems.filter((p) => p.pattern === pattern)
              const unlocked = ps.some((p) => p.unlocked)
              const done = ps.filter((p) => p.status === 'solved').length
              const lock = unlocked ? undefined : d.locked[pattern]
              return (
                <li key={pattern}>
                  <Fold name={pattern} className="group">
                    <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2.5 text-sm hover:bg-surface-2">
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-90" aria-hidden />
                      <IconTile icon={unlocked ? Code2 : Lock} size="sm" tone={unlocked ? undefined : 'muted'} />
                      <span className={clsx('min-w-0 flex-1 truncate font-medium', !unlocked && 'text-muted')}>{pattern}</span>
                      {lock && <span className="shrink-0 text-xs text-muted max-sm:hidden">{plural(lock.steps.length, 'topic')} to learn</span>}
                      <span className="w-20 shrink-0">
                        <ProgressBar value={done / ps.length} label={`${pattern}: problems done`} />
                      </span>
                      <span className="w-10 shrink-0 text-right text-xs text-muted tabular-nums">
                        {done}/{ps.length}
                      </span>
                    </summary>
                    <div className="px-3 pb-3">
                      {lock && <UnlockPath pattern={pattern} lock={lock} />}
                      <ProblemList problems={ps} onOpen={setOpen} onPast={setPast} />
                    </div>
                  </Fold>
                </li>
              )
            })}
        </ul>
      </section>
      {open && <SubmitDialog problem={open} onClose={() => setOpen(null)} />}
      {past && <PastReviewsDialog problem={past} onClose={() => setPast(null)} />}
    </div>
  )
}

/** A locked pattern: the topics still to learn before its problems open, most fundamental first,
 * each to the level its lessons must reach, and how far along the way there you are. */
function UnlockPath({ pattern, lock }: { pattern: string; lock: LeetCodeLock }) {
  const topic = lock.steps[lock.steps.length - 1]
  return (
    <section aria-label={`What opens ${pattern}`} className="mt-3 border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">What opens it</p>
          <p className="text-compact text-muted">
            Learn {topic.name} to recall (L1) and its Easy problems open; Medium at L2, Hard at L3. Each topic below needs its
            lessons up to the level shown, most fundamental first.
          </p>
        </div>
        <LinkButton size="sm" to={`/study?topic=${encodeURIComponent(lock.topic_id)}`} tip={`A session on ${topic.name}, what it builds on first`}>
          Study these
        </LinkButton>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <ProgressBar value={lock.done / lock.total} label={`${pattern}: topics on the way learned`} className="flex-1" />
        <span className="shrink-0 text-xs text-muted tabular-nums">
          {lock.done} of {plural(lock.total, 'topic')} learned
        </span>
      </div>
      <ol className="mt-3 divide-y divide-border border border-border">
        {lock.steps.map((s) => (
          <li key={s.id} className={clsx(ROW, 'flex items-center justify-between gap-3 px-3 py-2 text-sm')}>
            <Link to={`/topic/${s.id}`} className={clsx(ROW_LINK, 'flex min-w-0 items-center gap-2 font-normal!')}>
              {s.ready ? <Play className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden /> : <Lock className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />}
              <span className="truncate">{s.name}</span>
              <span className="shrink-0 text-xs text-muted max-sm:hidden">{s.track}</span>
            </Link>
            <span className={clsx(ROW_ABOVE, 'flex shrink-0 items-center gap-2')}>
              {s.shelved ? (
                <Tip text="Its track is shelved: take it off the shelf in Plan and sessions teach it again">
                  <Badge tone="warn">Shelved</Badge>
                </Tip>
              ) : (
                s.ready && (
                  <Tip text="Everything it builds on is learned: daily sessions can teach it now">
                    <Badge tone="accent">Ready now</Badge>
                  </Tip>
                )
              )}
              <Badge>
                L{s.edge} → L{s.needed}
              </Badge>
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function ProblemList({
  problems,
  onOpen,
  onPast,
}: {
  problems: LeetCodeProblem[]
  onOpen: (p: LeetCodeProblem) => void
  onPast: (p: LeetCodeProblem) => void
}) {
  return (
    <ul className="mt-3 divide-y divide-border border border-border">
      {problems.map((p) => (
        // In half a page's width the buttons go under the name: beside it they'd leave room for a few letters.
        <li key={p.slug} className={clsx(ROW, 'flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm', !p.unlocked && 'opacity-50')}>
          <a href={p.url} target="_blank" rel="noreferrer" className={clsx(ROW_LINK, 'inline-flex min-w-0 flex-1 basis-60 items-center gap-1 font-normal!')}>
            <span className="truncate">{p.title}</span> <ExternalLink className="h-3 w-3 shrink-0" />
          </a>
          <div className={clsx(ROW_ABOVE, 'flex shrink-0 items-center gap-2')}>
            {p.premium && <Badge>premium</Badge>}
            <Badge tone="muted">{p.difficulty}</Badge>
            {p.status === 'solved' && (
              <Badge tone="accent">
                <Check className="h-3 w-3" aria-label="Solved" /> {Math.round((p.review.score ?? 0) * 100)}%
              </Badge>
            )}
            {p.status === 'solved' && (
              <Button size="sm" variant="ghost" onClick={() => onPast(p)} aria-label={`Past reviews of ${p.title}`}>
                <History className="h-3.5 w-3.5" aria-hidden /> Past reviews
              </Button>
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
  return (
    <Dialog label={`Submit ${problem.title}`} onClose={onClose} className="max-w-2xl p-6">
      <h2 className="text-lg font-semibold">{problem.title}</h2>
      <p className="text-sm text-muted">
        {problem.pattern} · {problem.difficulty}
      </p>
      <LeetCodeSubmit
        problem={problem}
        post={(body) => api.post<LeetCodeReview>(`/leetcode/${problem.slug}/submit`, body)}
        onReviewed={() => qc.invalidateQueries({ queryKey: ['leetcode'] })}
        actions={
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        }
        done={
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        }
      />
    </Dialog>
  )
}

/** Every solution you've pasted back for one problem, newest first and open, each with its
 * review and your code: look back at how your approach changed between re-solves. */
function PastReviewsDialog({ problem, onClose }: { problem: LeetCodeProblem; onClose: () => void }) {
  const data = useQuery({
    queryKey: ['leetcode', problem.slug, 'submissions'],
    queryFn: () => api.get<{ submissions: LeetCodeSubmission[] }>(`/leetcode/${problem.slug}/submissions`),
  })
  const subs = data.data?.submissions ?? []
  return (
    <Dialog label={`Past reviews of ${problem.title}`} onClose={onClose} className="max-w-2xl p-6">
      <h2 className="text-lg font-semibold">{problem.title}</h2>
      <p className="text-sm text-muted">
        {problem.pattern} · {problem.difficulty}
        {data.data && ` · ${plural(subs.length, 'submission')}`}
      </p>
      <div className="mt-4 space-y-3">
        {data.isLoading && <Loading shape="section" />}
        {data.error && <ErrorBox error={data.error} onRetry={() => data.refetch()} />}
        {data.data && subs.length === 0 && <Empty title="No reviews kept yet">Submit a solution and its review is kept here.</Empty>}
        {subs.map((s, i) => (
          <PastReview key={s.id} sub={s} nth={subs.length - i} open={i === 0} />
        ))}
      </div>
      <div className="mt-4">
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Dialog>
  )
}

function PastReview({ sub, nth, open }: { sub: LeetCodeSubmission; nth: number; open: boolean }) {
  const score = sub.review.score ?? 0
  const tone = score >= CORRECT_SCORE ? 'good' : score >= PARTLY_SCORE ? 'warn' : 'bad'
  const missing = sub.review.missing ?? []
  const misconceptions = sub.review.misconceptions ?? []
  // A fence longer than any run of backticks in the code, so pasted code can't close it early.
  const fence = '`'.repeat(Math.max(3, ...(sub.code.match(/`+/g) ?? []).map((r) => r.length + 1)))
  const facts = [sub.minutes != null && plural(sub.minutes, 'minute'), sub.used_help && 'looked at hints'].filter(Boolean)
  return (
    <details open={open} className="group border border-border">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm hover:bg-surface-2">
        <ChevronRight className="h-4 w-4 shrink-0 text-muted transition-transform duration-150 group-open:rotate-90" aria-hidden />
        <span className="font-medium">{nth === 1 ? 'First solve' : `Re-solve ${nth - 1}`}</span>
        <span className="text-muted">{new Date(sub.submitted_at).toLocaleDateString()}</span>
        <Badge tone={tone}>{Math.round(score * 100)}%</Badge>
        {facts.length > 0 && <span className="text-xs text-muted">{facts.join(' · ')}</span>}
      </summary>
      <div className="space-y-3 border-t border-border px-3 py-3">
        {sub.review.feedback && <Markdown>{sub.review.feedback}</Markdown>}
        <ReviewList title="What it missed" items={missing} />
        <ReviewList title="Misconceptions" items={misconceptions} />
        <ReviewLessons kind="leetcode" id={sub.id} checked={sub.review.lessons_checked} />
        {sub.code && (
          <div>
            <p className="text-sm font-medium">Your solution</p>
            <Markdown>{`${fence}\n${sub.code}\n${fence}`}</Markdown>
          </div>
        )}
      </div>
    </details>
  )
}

function ReviewList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null
  return (
    <div>
      <p className="text-sm font-medium">{title}</p>
      <ul className="list-disc pl-5 text-sm">
        {items.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
    </div>
  )
}
