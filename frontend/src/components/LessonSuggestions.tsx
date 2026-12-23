import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { GraduationCap } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useAnchor } from '../anchor'
import { api, type LessonSuggestion } from '../api'
import { clearDraft, inSubject, readDraft, useDraft } from '../drafts'
import { useJob } from '../jobs'
import { plural } from '../text'
import { timed } from '../waits'
import { Fold } from './Fold'
import { JobNote } from './JobNote'
import { useFeatures } from './nav'
import { Badge, Button, Card, ErrorBox, SectionHeader } from './ui'
import { Waiting } from './Waiting'
import { WhyLink } from './WhyLink'

const LIST = ['lesson-suggestions']
const FIT = { new: 'New topic', learn: 'On your map', refresh: 'Refresher' }

type Kind = 'milestone' | 'leetcode'

/** Lessons worth building, under a review (llm/lesson_suggestions.py): only suggestions until you
 * build one. A review just back is read for them by itself (`fresh`); an older one when you ask. The
 * server reads each review once, so asking again costs nothing. `version` tells a milestone's new
 * review from its last one. */
export function ReviewLessons({ kind, id, checked, fresh, version = '' }: {
  kind: Kind
  id: number
  checked?: boolean
  fresh?: boolean
  version?: string
}) {
  const qc = useQueryClient()
  const [asked, setAsked] = useState(false)
  const check = useQuery({
    queryKey: ['lesson-check', kind, id, version],
    queryFn: async () => {
      const list = await timed('lesson-check', () => api.post<LessonSuggestion[]>('/lesson-suggestions/check', { kind, id }))
      qc.setQueryData(LIST, list)
      return true
    },
    enabled: !checked && (asked || !!fresh),
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
  const ready = !!checked || check.isSuccess
  const list = useQuery({ queryKey: LIST, queryFn: () => api.get<LessonSuggestion[]>('/lesson-suggestions'), enabled: ready })
  if (check.isFetching)
    return <Waiting kind="lesson-check" say={{ now: 'Looking for lessons worth building from this review' }} />
  if (!ready && !check.error)
    return (
      <Button size="sm" variant="ghost" onClick={() => setAsked(true)}>
        <GraduationCap className="h-4 w-4" aria-hidden /> Suggest lessons
      </Button>
    )
  const here = (list.data ?? []).filter((s) => s.sources.some((x) => x.kind === kind && x.id === id && !x.old))
  return (
    <section aria-label="Lessons worth building" className="text-sm">
      <p className="font-medium">Lessons worth building</p>
      {check.error && <ErrorBox error={check.error} onRetry={() => check.refetch()} />}
      {ready && list.error && <ErrorBox error={list.error} onRetry={() => list.refetch()} />}
      {ready && list.data && here.length === 0 && <p className="text-muted">Nothing in this review needs a lesson of its own.</p>}
      {here.length > 0 && (
        <ul className="divide-y divide-border">
          {here.map((s) => (
            <Suggestion key={s.id} s={s} why={s.sources.find((x) => x.kind === kind && x.id === id && !x.old)!.why} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** Plan: the suggestions still open and the lessons you've built but not studied, the gaps seen in
 * most reviews first, and a box to ask for a lesson yourself. Only where there are projects, like
 * the reviews they come from. */
export function LessonSuggestionsCard() {
  const here = useFeatures()({ feature: 'projects' })
  const list = useQuery({ queryKey: LIST, queryFn: () => api.get<LessonSuggestion[]>('/lesson-suggestions'), enabled: here })
  if (!here) return null
  const open = list.data?.filter((s) => s.status === 'suggested' || s.status === 'built') ?? []
  const studied = list.data?.filter((s) => s.status === 'studied') ?? []
  return (
    <Card>
      <SectionHeader
        icon={GraduationCap}
        title="Lessons worth building"
        subtitle="Gaps your project and LeetCode reviews showed, and lessons you ask for. Nothing is written or added to your curriculum until you build one."
        action={<WhyLink id="lessons-from-mistakes" />}
      />
      {list.error && <div className="mt-3"><ErrorBox error={list.error} onRetry={() => list.refetch()} /></div>}
      <ul className="mt-2 divide-y divide-border text-sm">
        {open.map((s) => (
          <Suggestion key={s.id} s={s} why={s.sources[s.sources.length - 1].why} from />
        ))}
      </ul>
      {studied.length > 0 && (
        <Fold name="studied" className="mt-4 text-sm">
          <summary className="cursor-pointer font-medium">Studied ({studied.length})</summary>
          <ul className="divide-y divide-border">
            {studied.map((s) => (
              <Suggestion key={s.id} s={s} why={s.sources[s.sources.length - 1].why} from />
            ))}
          </ul>
        </Fold>
      )}
      <AskForLesson />
    </Card>
  )
}

function AskForLesson() {
  const qc = useQueryClient()
  const [text, setText] = useDraft(inSubject('ask-lesson'), () => '')
  const ask = useMutation({
    meta: { inline: true },
    mutationFn: () => timed('lesson-ask', () => api.post<LessonSuggestion[]>('/lesson-suggestions/ask', { text })),
    onSuccess: (list) => {
      qc.setQueryData(LIST, list)
      setText('')
    },
  })
  return (
    <form
      className="mt-4 space-y-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim() && !ask.isPending) ask.mutate()
      }}
    >
      <label className="block font-medium" htmlFor="ask-lesson">Something else you want a lesson on</label>
      <div className="flex flex-wrap gap-2">
        <input
          id="ask-lesson"
          value={text}
          maxLength={500}
          onChange={(e) => setText(e.target.value)}
          placeholder="How to structure tests"
          className="field min-w-48 flex-1 px-3 py-2"
        />
        <Button type="submit" loading={ask.isPending} disabled={!text.trim()}>Suggest a lesson</Button>
      </div>
      {ask.isPending && <Waiting kind="lesson-ask" say={{ now: 'Finding where this fits in your curriculum' }} className="text-muted" />}
      {ask.error && <ErrorBox error={ask.error} />}
    </form>
  )
}

/** "Build on this": ask for the lessons that take a built one further. They join the suggestions on
 * Plan, each to build or dismiss. */
function BuildOn({ s }: { s: LessonSuggestion }) {
  const qc = useQueryClient()
  const extend = useMutation({
    meta: { inline: true },
    mutationFn: () => timed('lesson-extend', () => api.post<LessonSuggestion[]>(`/lesson-suggestions/${s.id}/extend`)),
    onSuccess: (list) => qc.setQueryData(LIST, list),
  })
  if (s.extended)
    return (
      <p className="mt-3 text-muted">
        Lessons that build on this are on your <Link to="/plan/research" className="underline hover:text-accent">Plan</Link>.
      </p>
    )
  return (
    <div className="mt-3">
      <Button size="sm" onClick={() => extend.mutate()} loading={extend.isPending} aria-label={`Build on ${s.title}`}>Build on this</Button>
      {extend.isPending && <Waiting kind="lesson-extend" say={{ now: 'Working out what comes next' }} className="mt-2 text-muted" />}
      {extend.error && <ErrorBox error={extend.error} />}
    </div>
  )
}

const buildDraft = (s: LessonSuggestion) => `build-lesson:${s.id}`

/** Change a suggestion's title and what it covers, then have its lesson written. */
function BuildForm({ s, build, onClose }: { s: LessonSuggestion; build: ReturnType<typeof useJob>; onClose: () => void }) {
  const [{ title, covers }, set, forget] = useDraft(buildDraft(s), () => ({ title: s.title, covers: s.covers.join('\n') }))
  const writing = build.running || build.news?.state === 'done' // (written: the list is about to say so)
  return (
    <form
      className="mt-3 space-y-3 border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (title.trim() && !writing) build.start(`/lesson-suggestions/${s.id}/build`, { title, covers: covers.split('\n') })
      }}
    >
      <label className="block">
        <span className="font-medium">Title</span>
        <input value={title} maxLength={120} onChange={(e) => set({ title: e.target.value, covers })} className="field mt-1 w-full px-3 py-2" />
      </label>
      <label className="block">
        <span className="font-medium">What it covers, one per line</span>
        <textarea value={covers} rows={4} onChange={(e) => set({ title, covers: e.target.value })} className="field mt-1 w-full p-3" />
      </label>
      <p className="text-muted">
        {s.fit === 'new'
          ? `Adds a new topic to ${s.track}, then writes its first lesson.`
          : s.fit === 'refresh'
            ? `Writes a new lesson on ${s.topic!.name} at level ${s.level}, as a refresher.`
            : `Writes your next lesson on ${s.topic!.name} around this.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" loading={writing} disabled={!title.trim()}>Build this lesson</Button>
        <Button
          size="sm"
          variant="ghost"
          type="button"
          disabled={writing}
          onClick={() => {
            forget()
            onClose()
          }}
        >
          Cancel
        </Button>
      </div>
      <JobNote of={build} />
    </form>
  )
}

function Suggestion({ s, why, from }: { s: LessonSuggestion; why: string; from?: boolean }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const build = useJob('lesson_build', { about: s.id })
  const [opened, setOpened] = useState(() => readDraft(buildDraft(s)) !== undefined)
  const wrong = build.news && build.news.state !== 'done' ? build.news.id : undefined
  useEffect(() => {
    if (wrong) setOpened(true) // it says why, over what you'd asked for
  }, [wrong])
  const building = s.status === 'suggested' && (opened || build.running)
  useEffect(() => {
    if (s.status === 'built') clearDraft(buildDraft(s))
  }, [s])
  useAnchor(`lesson-${s.id}`)
  const set = useMutation({
    meta: { inline: true },
    mutationFn: (status: 'suggested' | 'dismissed') => api.post<LessonSuggestion[]>(`/lesson-suggestions/${s.id}/status`, { status }),
    onSuccess: (list) => qc.setQueryData(LIST, list),
  })
  const study = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<{ session_id: number }>(`/lesson-suggestions/${s.id}/study`),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  if (s.status === 'dismissed')
    return (
      <li className="flex flex-wrap items-center gap-3 py-2 text-muted">
        <span className="min-w-0 flex-1">{s.title} (dismissed)</span>
        <Button size="sm" variant="ghost" onClick={() => set.mutate('suggested')} loading={set.isPending} aria-label={`Bring back ${s.title}`}>
          Bring back
        </Button>
        {set.error && <ErrorBox error={set.error} />}
      </li>
    )
  const done = s.status === 'built' || s.status === 'studied'
  return (
    <li id={from ? `lesson-${s.id}` : undefined} className="py-3">
      <p className="flex flex-wrap items-center gap-2 font-medium">
        {s.title}{' '}
        {done ? (
          <Badge tone={s.status === 'studied' ? 'good' : 'accent'}>{s.status === 'studied' ? 'Studied' : 'Ready to study'}</Badge>
        ) : (
          <Badge tone={s.fit === 'new' ? 'accent' : 'muted'}>{FIT[s.fit]}</Badge>
        )}
        {s.sources.length > 1 && <Badge>Seen {s.sources.length} times</Badge>}
      </p>
      <p className="mt-1">{why}</p>
      {s.covers.length > 0 && !building && (
        <ul className="mt-2 list-disc pl-5 text-muted">
          {s.covers.map((c) => <li key={c}>{c}</li>)}
        </ul>
      )}
      <p className="mt-2 text-xs text-muted">
        {s.topic ? (
          <>
            <Link to={`/topic/${s.topic.id}`} className="underline hover:text-accent">{s.topic.name}</Link> at level {s.level}
            {s.fit === 'refresh' ? ", which you've passed" : `; you're at level ${s.topic.edge}`}
          </>
        ) : (
          <>{s.new_topic}, a new topic in {s.track}</>
        )}
        {from && ` · from ${[...new Set(s.sources.map((x) => (x.kind === 'request' ? 'your request' : x.kind === 'follow_on' ? `your lesson “${x.title}”` : x.title)))].join(', ')}`}
      </p>
      {s.status === 'suggested' && s.best_after.length > 0 && <p className="mt-2 text-muted">Best after: {s.best_after.join(', ')}. Build that first and this one links to it.</p>}
      {s.status === 'built' && s.checks_first > 0 && (
        <p className="mt-2 text-muted">
          Starts with a quick check on {plural(s.checks_first, 'topic')} it builds on, teaching only what you miss. You can stop and come back.
        </p>
      )}
      {building ? (
        <BuildForm s={s} build={build} onClose={() => setOpened(false)} />
      ) : s.status === 'built' ? (
        <Button className="mt-3" size="sm" variant="primary" onClick={() => study.mutate()} loading={study.isPending} aria-label={`Study ${s.title}`}>
          Study it
        </Button>
      ) : s.status === 'suggested' ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setOpened(true)} aria-label={`Build ${s.title}`}>Build…</Button>
          <Button size="sm" variant="ghost" onClick={() => set.mutate('dismissed')} loading={set.isPending} aria-label={`Dismiss ${s.title}`}>
            Dismiss
          </Button>
        </div>
      ) : null}
      {done && <BuildOn s={s} />}
      {(set.error ?? study.error) && <ErrorBox error={(set.error ?? study.error)!} />}
    </li>
  )
}
