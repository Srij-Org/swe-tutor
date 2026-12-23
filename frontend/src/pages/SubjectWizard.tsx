import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { BookPlus, Loader2, Minus, Plus, Sparkles, X } from 'lucide-react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { api, type DraftDepth, type DraftEstimate, type SubjectDraft } from '../api'
import { JobNote } from '../components/JobNote'
import { ARMED, ArmedNote, Button, Card, ErrorBox, Loading, PAGE_NARROW, PageError, PageHeader, SectionHeader, Segmented, SureButton, useTwoStep } from '../components/ui'
import { useDraft } from '../drafts'
import { useJob } from '../jobs'
import { plural } from '../text'
import { useTitle } from '../title'

/** How deep each size goes, in words a newcomer can choose from. */
const DEPTHS: { value: DraftDepth; label: string; note: string }[] = [
  { value: 'light', label: 'Light', note: 'About 25 topics: the essentials, in a few weeks of short sessions.' },
  { value: 'standard', label: 'Standard', note: 'About 50 topics: what a good introductory course covers.' },
  { value: 'deep', label: 'Deep', note: 'About 80 topics: a thorough grounding, over months.' },
]

/** What a topic's target depth means, in a word. */
const DEPTH_WORD: Record<number, string> = { 2: 'Explain', 3: 'Apply', 4: 'Analyse' }

/** Add a subject: say what you'd like to learn, Claude drafts its map, you trim it and add it.
 * `/subjects/new` asks; `/subjects/drafts/:slug` follows a draft. `?next=` is where to go after. */
export function SubjectWizardPage() {
  const { slug } = useParams()
  return slug ? <DraftView slug={slug} /> : <NewSubject />
}

function useNext() {
  const [params] = useSearchParams()
  const next = params.get('next')
  return next && next.startsWith('/') ? next : '/settings/subjects'
}

function NewSubject() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const next = useNext()
  const [asked, set, forget] = useDraft('new-subject', () => ({ what: '', why: '', known: '', depth: 'standard' as DraftDepth }))
  const { what, why, known, depth } = asked
  const estimate = useQuery({
    queryKey: ['subject-estimate', depth],
    queryFn: () => api.get<DraftEstimate>(`/subjects/estimate?depth=${depth}`),
  })
  const start = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<SubjectDraft>('/subjects/drafts', asked),
    onSuccess: (d) => {
      forget()
      qc.setQueryData(['subject-draft', d.slug], d) // the page opens on "drafting", not a spinner
      qc.invalidateQueries({ queryKey: ['subjects'] })
      navigate(`/subjects/drafts/${d.slug}?next=${encodeURIComponent(next)}`)
    },
  })
  return (
    <div className={PAGE_NARROW}>
      <PageHeader
        icon={BookPlus}
        title="Add a subject"
        back={{ to: next, label: 'Back' }}
        subtitle="Tell Claude what you'd like to learn. It drafts a map of topics, in order, which you can trim before you add it."
      />
      <Card>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault()
            if (what.trim()) start.mutate()
          }}
        >
          <label className="block">
            <span className="text-sm font-medium">What do you want to learn?</span>
            <input
              value={what}
              onChange={(e) => set({ ...asked, what: e.target.value })}
              maxLength={200}
              placeholder="e.g. astronomy, the history of Rome, music theory"
              className="field mt-1.5 w-full px-3 py-2 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium">Why? <span className="font-normal text-muted">(optional)</span></span>
            <textarea
              value={why}
              onChange={(e) => set({ ...asked, why: e.target.value })}
              rows={2}
              maxLength={1000}
              placeholder="e.g. I like stargazing and want to understand what I'm looking at"
              className="field mt-1.5 w-full p-3 text-sm"
            />
          </label>
          <label className="block">
            <span className="text-sm font-medium">What do you already know about it? <span className="font-normal text-muted">(optional)</span></span>
            <textarea
              value={known}
              onChange={(e) => set({ ...asked, known: e.target.value })}
              rows={2}
              maxLength={1000}
              placeholder="e.g. nothing beyond school science"
              className="field mt-1.5 w-full p-3 text-sm"
            />
          </label>
          <div>
            <p className="text-sm font-medium">How deep?</p>
            <div className="mt-1.5">
              <Segmented label="How deep" value={depth} onChange={(d) => set({ ...asked, depth: d })} options={DEPTHS.map((d) => ({ value: d.value, label: d.label }))} />
            </div>
            <p className="mt-1.5 text-xs text-muted">{DEPTHS.find((d) => d.value === depth)?.note}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-5">
            <Button type="submit" variant="primary" loading={start.isPending} disabled={!what.trim()}>
              <Sparkles className="h-4 w-4" /> Draft my subject
            </Button>
            <span className="text-xs text-muted">
              {estimate.data && (estimate.data.subscription
                ? 'Uses your Claude subscription. Takes about two minutes.'
                : `Costs about $${estimate.data.usd.toFixed(2)} of Claude${estimate.data.high ? ` (at most $${estimate.data.high.toFixed(2)})` : ''}. Takes about two minutes.`)}
            </span>
          </div>
          {start.error && <ErrorBox error={start.error} />}
        </form>
      </Card>
    </div>
  )
}

function DraftView({ slug }: { slug: string }) {
  const navigate = useNavigate()
  const next = useNext()
  const qc = useQueryClient()
  const confirm = useTwoStep()
  const draft = useQuery({
    queryKey: ['subject-draft', slug],
    queryFn: () => api.get<SubjectDraft>(`/subjects/drafts/${slug}`),
    refetchInterval: (q) => (q.state.data?.state === 'writing' ? 3000 : false),
  })
  const job = useJob('subject_draft', { about: slug })
  useTitle(draft.data && (draft.data.subject?.name ?? `Drafting ${draft.data.request.what}`))
  const [name, setName] = useDraft<string | null>(`subject-name:${slug}`, () => null) // typed, not saved yet
  const set = (d: SubjectDraft) => qc.setQueryData(['subject-draft', slug], d)
  const change = useMutation({
    meta: { inline: true },
    mutationFn: (body: { name?: string; remove_topic?: string; depth?: 'lighter' | 'deeper' }) =>
      api.patch<SubjectDraft>(`/subjects/drafts/${slug}`, body),
    onSuccess: (d, { name: saved }) => {
      set(d)
      if (saved !== undefined) setName(null)
    },
  })
  const retry = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      const r = draft.data!.request
      const fresh = await api.post<SubjectDraft>('/subjects/drafts', r)
      await api.delete(`/subjects/drafts/${slug}`)
      return fresh
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['jobs'] }) // this page is the new one's too
      navigate(`/subjects/drafts/${d.slug}?next=${encodeURIComponent(next)}`, { replace: true })
    },
  })
  const add = useMutation({
    meta: { inline: true },
    mutationFn: async () => {
      if (renamed) await api.patch(`/subjects/drafts/${slug}`, { name: renamed })
      return api.post<{ id: string }>(`/subjects/drafts/${slug}/add`)
    },
    onSuccess: () => {
      setName(null)
      qc.invalidateQueries()
      navigate(next)
    },
  })
  const discard = useMutation({
    meta: { inline: true },
    mutationFn: () => api.delete(`/subjects/drafts/${slug}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['subjects'] })
      navigate(next)
    },
  })

  const renamed = name?.trim() && name.trim() !== draft.data?.subject?.name ? name.trim() : null

  if (draft.error) return <PageError error={draft.error} onRetry={() => draft.refetch()} />
  if (!draft.data) return <Loading width={PAGE_NARROW} />
  const d = draft.data
  const back = { to: next, label: 'Back' }

  if (d.state === 'writing') {
    return (
      <div className={PAGE_NARROW}>
        <PageHeader icon={BookPlus} title={`Drafting ${d.request.what}`} back={back} />
        <Card>
          <p role="status" className="flex items-center gap-3 text-sm">
            <Loader2 className="h-5 w-5 animate-spin text-accent" aria-hidden />
            Claude is drafting your map of {d.request.what}: tracks, topics, the big ideas that link them and the
            common misconceptions lessons will clear up.
          </p>
          <JobNote of={job} className="mt-3" />
          <p className="mt-3 text-xs text-muted">The draft waits under Settings → Subjects.</p>
        </Card>
      </div>
    )
  }

  if (!d.subject) {
    return (
      <div className={PAGE_NARROW}>
        <PageHeader icon={BookPlus} title={`Drafting ${d.request.what}`} back={back} />
        <Card>
          <ErrorBox error={new Error(d.error || 'The draft failed.')} />
          <div className="mt-4 flex flex-wrap gap-3">
            <Button variant="primary" onClick={() => retry.mutate()} loading={retry.isPending}>Try again</Button>
            <Button variant="ghost" onClick={() => discard.mutate()} loading={discard.isPending}>Discard it</Button>
          </div>
          {retry.error && <div className="mt-3"><ErrorBox error={retry.error} /></div>}
        </Card>
      </div>
    )
  }

  const topics = d.counts?.topics ?? 0
  const busy = change.isPending
  return (
    <div className={PAGE_NARROW}>
      <PageHeader
        icon={BookPlus}
        title={d.subject.name}
        back={back}
        subtitle={d.subject.description}
        telemetry={`${plural(topics, 'topic')} in ${plural(d.tracks.length, 'track')} · ${plural(d.counts?.misconceptions ?? 0, 'common misconception')} · ${plural(d.counts?.contrasts ?? 0, 'look-alike pair')}`}
      />

      <Card>
        <SectionHeader title="Check the draft" subtitle="Remove anything you don't want, change its name, or make the whole subject lighter or deeper. Then add it." />
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="block w-full sm:w-auto">
            <span className="text-xs text-muted">Name</span>
            <input
              value={name ?? d.subject.name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              className="field mt-1 block w-full px-3 py-1.5 text-sm sm:w-64"
            />
          </label>
          {renamed && <Button size="sm" onClick={() => change.mutate({ name: renamed })} loading={busy}>Save name</Button>}
          <span className="ml-auto flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => change.mutate({ depth: 'lighter' })} disabled={busy}>
              <Minus className="h-4 w-4" /> Lighter
            </Button>
            <Button size="sm" variant="ghost" onClick={() => change.mutate({ depth: 'deeper' })} disabled={busy}>
              <Plus className="h-4 w-4" /> Deeper
            </Button>
          </span>
        </div>
        {change.error && <div className="mt-3"><ErrorBox error={change.error} /></div>}
      </Card>

      {d.problems.length > 0 && (
        <Card className="mt-6">
          <SectionHeader tone="warn" title="Problems to fix before adding it" subtitle="Removing the topics named usually fixes these, or try drafting it again." />
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
            {d.problems.map((p) => <li key={p}>{p}</li>)}
          </ul>
        </Card>
      )}

      <ol className="mt-6 space-y-6">
        {d.tracks.map((t, i) => (
          <li key={t.id}>
            <Card>
              <SectionHeader as="h2" title={`${i + 1}. ${t.name}`} subtitle={t.description} />
              <ul className="mt-3 divide-y divide-border border-t border-border">
                {t.topics.map((topic) => (
                  <li key={topic.id} className="flex items-start gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{topic.name}</p>
                      <p className="text-xs text-muted">{topic.summary}</p>
                    </div>
                    <span className="shrink-0 pt-0.5 font-mono text-label text-muted">to {DEPTH_WORD[topic.target_level] ?? `L${topic.target_level}`}</span>
                    <SureButton
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${topic.name}`}
                      again="Remove for good?"
                      disabled={busy || topics <= 1}
                      onSure={() => change.mutate({ remove_topic: topic.id })}
                    >
                      <X className="h-4 w-4" />
                    </SureButton>
                  </li>
                ))}
              </ul>
            </Card>
          </li>
        ))}
      </ol>

      <div className="mt-8 flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" onClick={() => add.mutate()} loading={add.isPending} disabled={d.problems.length > 0 || busy}>
          Add {renamed ?? d.subject.name} to my subjects
        </Button>
        <Button
          variant={confirm.armed ? 'danger' : 'ghost'}
          className={clsx(confirm.armed && ARMED)}
          aria-pressed={confirm.armed === 'discard'}
          onClick={() => confirm.press('discard', () => discard.mutate())}
          loading={discard.isPending}
        >
          {confirm.armed ? 'Click again to discard' : 'Discard draft'}
        </Button>
        <ArmedNote armed={confirm.armed} />
      </div>
      {add.error && <div className="mt-3"><ErrorBox error={add.error} /></div>}
    </div>
  )
}
