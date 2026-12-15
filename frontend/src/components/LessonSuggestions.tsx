import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { GraduationCap } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { api, type LessonSuggestion } from '../api'
import { plural } from '../text'
import { Badge, Button, Card, ErrorBox, SectionHeader } from './ui'

const LIST = ['lesson-suggestions']
const FIT = { new: 'New topic', learn: 'On your map', refresh: 'Refresher' }

type Kind = 'milestone' | 'leetcode'

/** Lessons worth building, under a review (llm/lesson_suggestions.py): only suggestions, nothing is
 * written. A review just back is read for them by itself (`fresh`); an older one when you ask. The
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
      const list = await api.post<LessonSuggestion[]>('/lesson-suggestions/check', { kind, id })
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
    return <p role="status" className="text-sm text-muted">Looking for lessons worth building from this review…</p>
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

/** Plan: every suggestion still open, the gaps seen in most reviews first. Hidden with none. */
export function LessonSuggestionsCard() {
  const list = useQuery({ queryKey: LIST, queryFn: () => api.get<LessonSuggestion[]>('/lesson-suggestions') })
  const open = list.data?.filter((s) => s.status === 'suggested') ?? []
  if (!list.error && open.length === 0) return null
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={GraduationCap}
        title="Lessons worth building"
        subtitle="Gaps your project and LeetCode reviews showed. They're only suggestions: nothing is added to your curriculum."
      />
      {list.error && <div className="mt-3"><ErrorBox error={list.error} onRetry={() => list.refetch()} /></div>}
      <ul className="mt-2 divide-y divide-border text-sm">
        {open.map((s) => (
          <Suggestion key={s.id} s={s} why={s.sources[s.sources.length - 1].why} from />
        ))}
      </ul>
    </Card>
  )
}

function Suggestion({ s, why, from }: { s: LessonSuggestion; why: string; from?: boolean }) {
  const qc = useQueryClient()
  const set = useMutation({
    meta: { inline: true },
    mutationFn: (status: 'suggested' | 'dismissed') => api.post<LessonSuggestion[]>(`/lesson-suggestions/${s.id}/status`, { status }),
    onSuccess: (list) => qc.setQueryData(LIST, list),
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
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            {s.title} <Badge tone={s.fit === 'new' ? 'accent' : 'muted'}>{FIT[s.fit]}</Badge>
            {s.sources.length > 1 && <Badge>Seen in {plural(s.sources.length, 'review')}</Badge>}
          </p>
          <p className="mt-1">{why}</p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => set.mutate('dismissed')} loading={set.isPending} aria-label={`Dismiss ${s.title}`}>
          Dismiss
        </Button>
      </div>
      {s.covers.length > 0 && (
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
        {from && ` · from ${[...new Set(s.sources.map((x) => x.title))].join(', ')}`}
      </p>
      {set.error && <ErrorBox error={set.error} />}
    </li>
  )
}
