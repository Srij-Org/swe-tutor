import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookMarked, BookOpen, Bot, Check, ChevronLeft, ChevronRight, Code2, Crosshair, ExternalLink, FastForward, FolderKanban, GitFork, History, Layers, Lock, MessageSquareQuote, NotebookPen, Play, RotateCcw, Route, Search, Sparkles, Target, Unlock } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useKept } from '../kept'
import { useTitle } from '../title'
import { kindLabel } from '../labels'
import { api, CORRECT_SCORE, PARTLY_SCORE, type LearnerNote, type LevelNeed, type TopicDetail } from '../api'
import { INLINE, Markdown } from '../components/Markdown'
import { NoteComposer, NotesByLevel } from '../components/notes/Notes'
import { ResourceRow } from '../components/ResourceRow'
import { TutorPanel, useTutor } from '../components/Tutor'
import { CLOUD } from '../mode'
import { isDrillTrack } from '../brain/regions'
import { MathsNotation } from '../components/math/notation'
import { BackLink, Badge, Button, Card, ErrorBox, LEVEL_NAMES, LinkButton, Loading, PAGE_NARROW, PAGE_TITLE, ProgressBar, Ring, SectionHeader } from '../components/ui'
import { Waiting } from '../components/Waiting'
import { oneLine, plural, when } from '../text'
import { timed } from '../waits'

const NEED_TEXT: Partial<Record<LevelNeed, string>> = {
  applied: 'one that uses the idea',
  written: 'one you write or work out',
  practice: 'one outside the lesson',
  later_day: 'one on a later day',
}

// L5 isn't asked for idea by idea: it takes two whole answers (engine/gates.py).
const L5_TEXT: Partial<Record<LevelNeed, string>> = {
  two_right: 'two right answers, to different questions on different days',
  later_day: 'one more right answer, to a different question on a later day',
  another: 'one more right answer, to a different question',
}

/** What the next level still asks for: "To learn L2: 3 of 5 key ideas right so far. Also one you write or work out." */
export function nextLevelText({ level, shown, ideas, needs }: NonNullable<TopicDetail['next_level']>): string {
  if (level === 5) return `To learn L5: ${L5_TEXT[needs[0]]}.`
  const also = needs.map((n) => NEED_TEXT[n])
  const rest = also.length > 1 ? `${also.slice(0, -1).join(', ')} and ${also.at(-1)}` : also[0]
  const done = ideas > 0 ? `${shown.length} of ${plural(ideas, 'key idea')} right so far.` : ''
  return [`To learn L${level}:`, done, rest && `${ideas > 0 ? 'Also needs' : 'needs'} a right answer: ${rest}.`].filter(Boolean).join(' ')
}

/** The topics before and after this one, so you can walk through a track without going back to the Map. */
function Neighbours({ t }: { t: TopicDetail }) {
  const { previous, next } = t.in_track
  const link = 'inline-flex min-w-0 items-center gap-1 transition-colors duration-150 hover:text-text'
  return (
    <nav aria-label={`More in ${t.track}`} className="flex h-5 items-center justify-between gap-6 text-compact text-muted">
      {previous && (
        <Link to={`/topic/${previous.id}`} className={link}>
          <ChevronLeft className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate"><span className="sr-only">Previous:</span> {previous.name}</span>
        </Link>
      )}
      {next && (
        <Link to={`/topic/${next.id}`} className={clsx(link, 'ml-auto')}>
          <span className="truncate"><span className="sr-only">Next:</span> {next.name}</span>
          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />
        </Link>
      )}
    </nav>
  )
}

export function TopicPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const topic = useQuery({ queryKey: ['topic', id], queryFn: () => api.get<TopicDetail>(`/topics/${id}`) })
  useTitle(topic.data?.name, { within: topic.data && { to: `/map?track=${topic.data.track_id}`, label: topic.data.track } })
  const [askOpen, setAskOpen] = useKept('ask', false)
  const tutor = useTutor(id && !CLOUD ? `topic:${id}` : null) // no tutor on the phone
  const study = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>('/sessions/focus', { topic_id: id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const testOut = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>('/sessions/testout', { topic_id: id }),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  const find = useMutation({
    meta: { inline: true },
    mutationFn: () => timed('resources', () => api.post(`/topics/${id}/resources/find`)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['topic', id] }),
  })
  const goal = useMutation({
    meta: { inline: true },
    mutationFn: (on: boolean) => api.put(`/topics/${id}/goal`, { on }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['topic', id] })
      qc.invalidateQueries({ queryKey: ['today'] })
    },
  })

  if (topic.isLoading) return <Loading width={PAGE_NARROW} />
  if (topic.error)
    return (
      <div className="space-y-3 p-8">
        <ErrorBox error={topic.error} onRetry={() => topic.refetch()} />
        <Link to={CLOUD ? '/topics' : '/map'} className="text-sm text-accent underline">
          {CLOUD ? 'All topics' : 'Back to the map'}
        </Link>
      </div>
    )
  const t = topic.data!
  const blocked = t.prereqs.filter((p) => p.edge < p.required)
  const complete = t.edge >= t.target

  return (
    <MathsNotation.Provider value={!!t.maths}>
    <div className={CLOUD ? '' : 'flex'}>
      <div className={CLOUD ? '' : 'min-w-0 flex-1'}>
        <div className={CLOUD ? 'py-4' : PAGE_NARROW}>
          {CLOUD ? (
            <p className="flex min-h-11 items-center">
              <BackLink to="/topics">topics</BackLink>
            </p>
          ) : (
            <Neighbours t={t} />
          )}
          <div className={'mt-3 flex flex-wrap items-start justify-between gap-4'}>
            <div className="flex min-w-0 items-start gap-4">
              <Ring value={t.target ? t.edge / t.target : 0} size={60} stroke={5} tone={complete ? 'good' : 'accent'} label={`Level ${t.edge} of ${t.target}`}>
                <span className="text-sm font-semibold tabular-nums">L{t.edge}</span>
              </Ring>
              <div className="min-w-0">
                <p className="eyebrow mb-1 text-muted">
                  {t.track.toLowerCase()} · {t.in_track.nth} of {t.in_track.of}
                </p>
                <h1 className={clsx('title-in', PAGE_TITLE)}>{t.name}</h1>
                <p className="title-in title-in-2 mt-1 max-w-2xl text-muted">{t.summary}</p>
                {t.added_from && (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
                    <Sparkles className="h-3.5 w-3.5 text-accent" /> Added{t.added_on ? ` ${shortDate(t.added_on)}` : ''} ·{' '}
                    {t.added_from}
                  </p>
                )}
              </div>
            </div>
          </div>
          {/* Two kinds of action, labelled: learning it now, and organising it for later. */}
          <div className="mt-5 flex flex-wrap gap-x-10 gap-y-4">
            {!CLOUD && (
              <div role="group" aria-labelledby="topic-learn">
                <p id="topic-learn" className="eyebrow mb-2 text-muted">Learn</p>
                <div className="flex flex-wrap gap-2">
                  {isDrillTrack(t.track_id) ? (
                    // Interview technique is taught inside interview drills, section by section (engine/ladder.py).
                    !CLOUD && (
                      <LinkButton variant="primary" to="/interviews/practice" tip="Taught as you climb the interview ladder, before the questions that need it">
                        <Play className="h-4 w-4" /> Taught in interview drills
                      </LinkButton>
                    )
                  ) : CLOUD ? null : complete && t.can_go_deeper ? (
                    <Button
                      onClick={() => study.mutate()}
                      loading={study.isPending}
                      tip="Optional: past its target depth. Reviews keep what you've learned either way."
                    >
                      <Play className="h-4 w-4" /> Go deeper: L{t.edge + 1} {LEVEL_NAMES[t.edge + 1]}
                    </Button>
                  ) : (
                    <Button variant="primary" onClick={() => study.mutate()} loading={study.isPending} disabled={blocked.length > 0 || complete}>
                      <Play className="h-4 w-4" /> {complete ? 'At full depth' : t.edge ? `Study L${t.edge + 1}` : 'Start learning'}
                    </Button>
                  )}
                  {!CLOUD && t.testout_level && blocked.length === 0 && !isDrillTrack(t.track_id) && (
                    <Button
                      onClick={() => testOut.mutate()}
                      loading={testOut.isPending}
                      tip={`Already know it? Two harder questions at L${t.testout_level}: get both right to skip its lessons`}
                    >
                      <FastForward className="h-4 w-4" /> Test out
                    </Button>
                  )}
                  {!CLOUD && t.edge < 5 && !isDrillTrack(t.track_id) && (
                    // Its prerequisites (checked first), then as deep as it goes (pages/Study.tsx).
                    <LinkButton to={`/study?topic=${encodeURIComponent(t.id)}`}>
                      <Crosshair className="h-4 w-4" /> Plan a session on it…
                    </LinkButton>
                  )}
                </div>
              </div>
            )}
            <div role="group" aria-labelledby="topic-organise">
              <p id="topic-organise" className="eyebrow mb-2 text-muted">Organise</p>
              <div className="flex flex-wrap gap-2">
                {!CLOUD && !complete && !isDrillTrack(t.track_id) && (
                  <Button
                    onClick={() => goal.mutate(!t.goal)}
                    loading={goal.isPending}
                    aria-pressed={t.goal}
                    className={clsx(t.goal && 'border-accent text-accent')}
                    tip={t.goal ? 'Stop working toward it' : 'Daily sessions take the topics on the way to it first'}
                  >
                    <Target className="h-4 w-4" /> {t.goal ? 'Your goal' : 'Make it a goal'}
                  </Button>
                )}
                {!CLOUD && (
                  <Button onClick={() => setAskOpen(!askOpen)} aria-expanded={askOpen}>
                    <Bot className="h-4 w-4" /> Ask
                  </Button>
                )}
                <LinkButton href={t.obsidian_uri}>
                  <BookMarked className="h-4 w-4" /> Obsidian
                </LinkButton>
              </div>
            </div>
          </div>
          {blocked.length > 0 && !isDrillTrack(t.track_id) && <InTheWay t={t} />}
          {(study.error || testOut.error || goal.error) && <div className="mt-3"><ErrorBox error={study.error ?? testOut.error ?? goal.error} /></div>}
          {complete && !CLOUD && <WhatsNext t={t} />}

          <Card className="mt-6">
            <SectionHeader icon={Layers} title="Depth ladder" subtitle="Each level asks more of you, from recalling it to building with it." />
            <div className="relative mt-5 space-y-3 before:absolute before:top-3 before:bottom-3 before:left-[13px] before:w-px before:bg-border">
              {t.levels.map((l) => (
                <div key={l.level} className="grid grid-cols-[28px_96px_1fr_120px] items-center gap-3 max-sm:grid-cols-[28px_1fr]">
                  <span
                    className={clsx(
                      'relative z-10 grid h-7 w-7 place-items-center rounded-full text-xs font-semibold ring-4 ring-surface',
                      l.status === 'mastered'
                        ? 'bg-good text-bg'
                        : l.p !== null
                          ? 'bg-accent-soft text-accent ring-offset-0'
                          : 'bg-surface-2 text-muted',
                      l.level === t.target && l.status !== 'mastered' && 'outline-2 outline-offset-1 outline-dashed outline-accent/60',
                    )}
                  >
                    {l.status === 'mastered' ? <Check className="h-3.5 w-3.5" /> : l.level}
                  </span>
                  <div>
                    <p className={clsx('text-sm font-medium', l.level === t.target && 'text-accent')}>
                      L{l.level} {LEVEL_NAMES[l.level]}
                    </p>
                    {l.level === t.target && <p className="text-xs text-accent">target</p>}
                  </div>
                  <p className="text-sm text-muted max-sm:col-start-2">{l.description}</p>
                  <div className="text-right max-sm:col-start-2 max-sm:text-left">
                    {l.p !== null ? (
                      <>
                        <ProgressBar value={l.p} tone={l.status === 'mastered' ? 'good' : l.status === 'hard' ? 'warn' : 'accent'} />
                        <p className="mt-1 text-xs text-muted">
                          {l.status === 'hard'
                            ? `taking it slower: ${l.hard_reason}`
                            : l.status === 'confirming'
                              ? 'right so far: right again on a later day confirms it'
                              : l.status !== 'mastered'
                            ? l.status.replace(/_/g, ' ')
                            : l.confirmed
                              ? 'mastered, confirmed by a review'
                              : l.inferred
                                ? 'inferred: first review confirms it'
                                : 'learned: first review confirms it'}
                          {l.next_review && ` · review ${when(l.next_review)}`}
                        </p>
                      </>
                    ) : (
                      <span className="text-xs text-muted">not started</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {t.key_concepts.length > 0 && (
              <div className="mt-5 flex flex-wrap gap-1.5">
                {t.key_concepts.map((c) => (
                  <Badge key={c} tone={t.next_level?.shown.includes(c) ? 'good' : undefined}>
                    {c}
                    {t.next_level?.shown.includes(c) && <span aria-label="shown"> ✓</span>}
                  </Badge>
                ))}
              </div>
            )}
            {t.next_level && <p className="mt-2 text-xs text-muted">{nextLevelText(t.next_level)}</p>}
          </Card>

          <div className="mt-6 grid gap-6 md:grid-cols-2">
            <Card>
              <SectionHeader as="h3" icon={GitFork} title="Prerequisites" />
              <ul className="mt-3 space-y-1 text-sm">
                {t.prereqs.map((p) => (
                  <li key={p.id}>
                    <Link to={`/topic/${p.id}`} className="-mx-2 flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors hover:bg-surface-2 hover:text-accent">
                      <span className="flex min-w-0 items-center gap-2">
                        {p.edge >= p.required ? <Check className="h-3.5 w-3.5 shrink-0 text-good" /> : <Lock className="h-3.5 w-3.5 shrink-0 text-muted" />}
                        <span className="truncate">{p.name}</span>
                      </span>
                      <Badge tone={p.edge >= p.required ? 'good' : 'muted'}>
                        L{p.edge}/{p.required}
                      </Badge>
                    </Link>
                  </li>
                ))}
                {t.prereqs.length === 0 && <li className="text-muted">None: a starting point.</li>}
              </ul>
            </Card>
            <Card>
              <SectionHeader as="h3" icon={Unlock} title="Unlocks" />
              <ul className="mt-3 space-y-1 text-sm">
                {t.unlocks.map((u) => (
                  <li key={u.id}>
                    <Link to={`/topic/${u.id}`} className="group -mx-2 flex items-center justify-between gap-2 rounded-md px-2 py-1 transition-colors hover:bg-surface-2 hover:text-accent">
                      <span className="truncate">{u.name}</span>
                      <span className="text-muted opacity-0 transition-opacity group-hover:opacity-100">→</span>
                    </Link>
                  </li>
                ))}
                {t.unlocks.length === 0 && <li className="text-muted">Nothing depends on this directly.</li>}
              </ul>
            </Card>
          </div>

          <MyNotesCard topic={{ id: t.id, track_id: t.track_id }} level={Math.min(t.target, t.edge + 1)} />

          {t.explanation && (
            <Card className="mt-6">
              <SectionHeader as="h3" icon={MessageSquareQuote} title="Your explanation" />
              <div className="mt-2">
                <Markdown>{t.explanation.text}</Markdown>
              </div>
              {t.explanation.feedback && <p className="mt-3 text-sm text-muted">Tutor: {t.explanation.feedback}</p>}
            </Card>
          )}

          {!CLOUD && (
          <Card className="mt-6">
            <SectionHeader
              as="h3"
              icon={BookOpen}
              title="Resources"
              action={
                <Button size="sm" onClick={() => find.mutate()} loading={find.isPending}>
                  <Search className="h-4 w-4" /> {t.resources.length ? 'Find more' : 'Find resources'}
                </Button>
              }
            />
            {find.isPending && <Waiting kind="resources" say={{ now: 'Searching the web and checking links' }} guess={30} className="mt-2 text-sm text-muted" />}
            {find.error && <div className="mt-2"><ErrorBox error={find.error} /></div>}
            <div className="mt-3 space-y-2">
              {t.resources.map((r) => (
                <ResourceRow key={r.id} r={r} onChange={() => qc.invalidateQueries({ queryKey: ['topic', id] })} />
              ))}
              {t.resources.length === 0 && !find.isPending && (
                <p className="text-sm text-muted">No resources yet. Videos, articles and docs picked for your level.</p>
              )}
            </div>
          </Card>
          )}

          {t.leetcode.length > 0 && !CLOUD && (
            <Card className="mt-6">
              <SectionHeader as="h3" icon={Code2} title="LeetCode practice" />
              <ul className="mt-2 space-y-1 text-sm">
                {t.leetcode.map((p) => (
                  <li key={p.slug} className="flex items-center justify-between">
                    <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-accent">
                      {p.title} <ExternalLink className="h-3 w-3" />
                    </a>
                    <span className="text-xs text-muted">
                      {p.difficulty}
                      {p.premium && ' · premium'}
                      {p.status === 'solved' && ' · solved'}
                    </span>
                  </li>
                ))}
              </ul>
              <Link to="/practice/leetcode" className="mt-3 inline-block text-sm text-accent">
                Submit your solutions on the LeetCode page →
              </Link>
            </Card>
          )}

          {(t.attempts.length > 0 || t.slips > 0) && (
            <Card className="mt-6">
              <SectionHeader as="h3" icon={History} title="History" />
              {t.slips > 0 && (
                <p className="mt-1 text-compact text-muted">
                  {plural(t.slips, 'answer')} marked as {t.slips === 1 ? 'a silly mistake' : 'silly mistakes'}, left out below. If they keep happening here, it may be a gap.
                </p>
              )}
              <ul className="mt-2 divide-y divide-border text-sm">
                {t.attempts.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-4 py-2">
                    <div className="min-w-0 truncate text-muted">
                      <Markdown className={clsx(INLINE, 'text-current! [&_strong]:text-current!')}>{oneLine(a.prompt)}</Markdown>
                    </div>
                    <span className="flex shrink-0 items-center gap-2 text-xs text-muted">
                      L{a.level} · {kindLabel(a.kind).toLowerCase()}
                      <Badge tone={a.score >= CORRECT_SCORE ? 'good' : a.score >= PARTLY_SCORE ? 'warn' : 'bad'}>{Math.round(a.score * 100)}%</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      {askOpen && !CLOUD && (
        // Beside the page as it scrolls: as tall as the window under the top frame (h-14), and out to its edge
        // (data-docked: the scrollbar's track takes the panel's colour, not the brain behind it).
        <aside data-docked className="sticky top-0 h-[calc(100dvh-3.5rem)] w-96 shrink-0 animate-rise border-l border-border bg-surface">
          <TutorPanel tutor={tutor} placeholder={`Ask about ${t.name}…`} onClose={() => setAskOpen(false)} takeFocus />
        </aside>
      )}
    </div>
    </MathsNotation.Provider>
  )
}

/** Your notes on this topic, lower levels first, with a way to add one. */
function MyNotesCard({ topic, level }: { topic: { id: string; track_id: string }; level: number }) {
  const notes = useQuery({ queryKey: ['notes', topic.id], queryFn: () => api.get<LearnerNote[]>(`/topics/${topic.id}/notes`) })
  const [noteLevel, setNoteLevel] = useState(level)
  const list = notes.data ?? []
  return (
    <Card className="mt-6">
      <SectionHeader as="h3" icon={NotebookPen} title="My notes" subtitle="In your own words, checked for accuracy. Lower levels first." />
      <div className="mt-3 space-y-4">
        {list.length > 0 ? (
          <NotesByLevel notes={list} topic={topic} editable={!CLOUD} />
        ) : (
          <p className="text-sm text-muted">
            None yet. After you miss a question, the tutor offers to note what you missed in your own words; they show
            up here and in this topic's lessons.
          </p>
        )}
        {!CLOUD && <div className="flex flex-wrap items-center gap-2">
          <select
            value={noteLevel}
            onChange={(e) => setNoteLevel(Number(e.target.value))}
            className="field px-2 py-1 text-xs"
            aria-label="Level for a new note"
          >
            {[1, 2, 3, 4, 5].map((l) => (
              <option key={l} value={l}>L{l} {LEVEL_NAMES[l]}</option>
            ))}
          </select>
          <NoteComposer key={noteLevel} topic={topic} level={noteLevel} title="Add a note" showSaved={false} />
        </div>}
      </div>
    </Card>
  )
}

function shortDate(day: string) {
  return new Date(day + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** A locked topic: everything still in the way, most fundamental first, so the way there is a
 * list you can work through (and, as a goal, one the daily plan works through for you). */
function InTheWay({ t }: { t: TopicDetail }) {
  return (
    <Card className="mt-5">
      <SectionHeader
        as="h3"
        icon={Lock}
        title={`${plural(t.path.length, 'topic')} in the way`}
        subtitle={
          CLOUD
            ? 'Most fundamental first.'
            : t.goal
              ? 'Your goal: daily sessions take these first, most fundamental first.'
              : 'Most fundamental first. Make this topic a goal and daily sessions take these first.'
        }
      />
      <ol className="mt-3 space-y-1 text-sm">
        {t.path.map((p) => (
          <li key={p.id}>
            <Link
              to={`/topic/${p.id}`}
              className="-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-1 transition-colors hover:bg-surface-2 hover:text-accent"
            >
              <span className="flex min-w-0 items-center gap-2">
                {p.ready ? <Play className="h-3.5 w-3.5 shrink-0 text-accent" /> : <Lock className="h-3.5 w-3.5 shrink-0 text-muted" />}
                <span className="truncate">{p.name}</span>
                <span className="shrink-0 text-xs text-muted max-sm:hidden">{p.track}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {p.ready && <Badge tone="accent">Ready now</Badge>}
                <Badge>
                  L{p.edge} → L{p.needed}
                </Badge>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  )
}

/** At target depth: where this topic goes from here, so "done" never reads as a dead end. */
function WhatsNext({ t }: { t: TopicDetail }) {
  const next = t.unlocks.slice(0, 4)
  const python = t.track_id === 'python'
  return (
    <Card className="mt-6 border-good/30">
      <SectionHeader
        as="h3"
        icon={Route}
        title="At target depth: where it goes from here"
        subtitle="This is the depth its target asks for. From here it keeps growing without you having to plan it:"
      />
      <ul className="mt-4 space-y-2.5 text-sm">
        <li className="flex gap-2">
          <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
          <span>
            <strong>Reviews</strong> bring it back at growing intervals, so it stays learned.
          </span>
        </li>
        {next.length > 0 && (
          <li className="flex gap-2">
            <Unlock className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
            <span>
              <strong>Topics built on it</strong> use it at a harder level:{' '}
              {next.map((u, i) => (
                <span key={u.id}>
                  {i > 0 && ', '}
                  <Link to={`/topic/${u.id}`} className="text-accent hover:underline">
                    {u.name}
                  </Link>
                </span>
              ))}
              {t.unlocks.length > next.length && ` and ${t.unlocks.length - next.length} more`}.
            </span>
          </li>
        )}
        {python && (
          <li className="flex gap-2">
            <Code2 className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
            <span>
              <strong>Your code with it gets harder</strong> in every session's coding block (trace, change, then write)
              and in build tasks that combine topics.{' '}
              <Link to="/practice/projects" className="text-accent hover:underline">
                How code gets harder →
              </Link>
            </span>
          </li>
        )}
        {t.projects.length > 0 && (
          <li className="flex gap-2">
            <FolderKanban className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
            <span>
              <strong>Projects</strong> put it to work in a real tool you build:{' '}
              {t.projects.map((p, i) => (
                <span key={p.key}>
                  {i > 0 && ', '}
                  <Link to="/practice/projects" className="text-accent hover:underline">
                    {p.title}
                  </Link>
                  {p.role === 'needs' && ' (opens once this is learned)'}
                </span>
              ))}
              .
            </span>
          </li>
        )}
        {t.can_go_deeper && (
          <li className="flex gap-2">
            <Layers className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
            <span>
              <strong>Going deeper is optional:</strong> L{t.edge + 1} {LEVEL_NAMES[t.edge + 1]} (above) asks for{' '}
              {t.edge + 1 === 4 ? 'tradeoffs and behaviour at scale' : 'designing with it under real constraints'}. Worth it
              when a project or job leans on this topic.
            </span>
          </li>
        )}
      </ul>
    </Card>
  )
}
