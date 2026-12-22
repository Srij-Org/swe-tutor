// Plan: what you're learning toward, and how. Who you are (About you), the goals steering daily
// sessions, how deep each area goes (the depth plan), how much and when you study, and what's in the
// curriculum. How the app itself runs (Claude, spending, models, the vault) is in Settings.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Archive, CalendarClock, FlaskConical, Layers, PauseCircle, Target, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, MAX_DEEP_TRACKS, type AddedTopic, type DepthPlan, type GraphData, type OpenTopic, type OpenTopics, type SettingsData } from '../api'
import { isRepoTrack } from '../brain/regions'
import { GoalsCard } from '../components/GoalsCard'
import { LessonSuggestionsCard } from '../components/LessonSuggestions'
import { ARMED, Badge, Button, Card, Chip, ErrorBox, Loading, NumberField, PAGE_NARROW, PageError, PageHeader, SectionHeader, Tip, Toggle, useTwoStep } from '../components/ui'
import { plural } from '../text'

export function PlanPage() {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<SettingsData>('/settings') })
  if (settings.error) return <PageError error={settings.error} onRetry={() => settings.refetch()} />
  if (settings.isLoading) return <Loading width={PAGE_NARROW} />
  const s = settings.data!.settings
  return (
    <div className={PAGE_NARROW}>
      <PageHeader icon={Target} title="Plan" subtitle="What you're learning toward: who you are, your goals, how deep to go, when you study, and what's in the curriculum." />
      <AboutYouCard profile={s.learner_profile} strong={s.strong_tracks} />
      <GoalsCard />
      {/* Compared with what the server holds, so it shows Saved once the save has landed. */}
      <DepthPlanCard plan={s.depth_plan ?? null} />
      <LessonSuggestionsCard />
      <OpenTopicsCard />
      <ShelfCard shelved={s.shelved_tracks ?? []} />
      <StudyRhythmCard target={s.weekly_target_minutes} time={s.reminder_time ?? '19:00'} />
      <CurriculumResearch />
    </div>
  )
}

/** How much you aim to study each week, and a daily reminder in your calendar: it goes off with the
 * app closed, and reaches your phone if your calendar syncs. Each saves on its own. */
export function StudyRhythmCard({ target, time }: { target: number; time: string }) {
  const qc = useQueryClient()
  const [minutes, setMinutes] = useState(target)
  const [at, setAt] = useState(time)
  const saveTarget = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { weekly_target_minutes: minutes } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['settings'] })
      qc.invalidateQueries({ queryKey: ['today'] })
      qc.invalidateQueries({ queryKey: ['pulse'] })
    },
  })
  const saveTime = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { reminder_time: at } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  })
  return (
    <Card className="mt-6">
      <SectionHeader icon={CalendarClock} title="Study rhythm" subtitle="How much you aim to study each week, and a daily nudge to do it." />
      <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          Weekly study target (minutes)
          <NumberField
            label="Weekly study target (minutes)"
            min={30}
            step={30}
            className="field w-24 px-2 py-1"
            value={minutes}
            onChange={(n) => {
              setMinutes(n)
              saveTarget.reset() // "Saved" was about the last value
            }}
          />
        </label>
        <Button size="sm" onClick={() => saveTarget.mutate()} loading={saveTarget.isPending} disabled={minutes === target}>
          Save target
        </Button>
        {saveTarget.isSuccess && <span className="text-good">Saved</span>}
      </div>
      <p className="mt-1 text-xs text-muted">About {Math.round(minutes / 7)} minutes a day. The week strip on Today fills toward it.</p>
      {saveTarget.error && <ErrorBox error={saveTarget.error} />}

      <div className="mt-5 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          Remind me at
          <input
            type="time"
            className="field px-2 py-1"
            value={at}
            onChange={(e) => {
              setAt(e.target.value)
              saveTime.reset()
            }}
          />
        </label>
        <Button size="sm" onClick={() => saveTime.mutate()} loading={saveTime.isPending} disabled={at === time}>
          Save time
        </Button>
        {saveTime.isSuccess && <span className="text-good">Saved</span>}
        <a className="text-accent underline-offset-4 hover:underline" href="/api/reminder.ics" download="personal-tutor-reminder.ics">
          Add to Calendar
        </a>
      </div>
      <p className="mt-1 text-xs text-muted">
        An event in your calendar each day, with an alert, even when the tutor isn't open. Changed the time? Add it again,
        and delete the old event from your calendar.
      </p>
      {saveTime.error && <ErrorBox error={saveTime.error} />}
    </Card>
  )
}

type Proposal = {
  summary: string
  new_topics: {
    track_id: string
    id: string
    name: string
    summary: string
    prereq_ids: string[]
    required_by: { id: string; level: number }[]
    key_terms: string[]
    levels: string[]
    target_level: number
    core_concepts: string[]
    rationale: string
  }[]
}

export type AboutYou = { learner_profile: string; strong_tracks: string[] }

/** Who's learning: in your own words, and the tracks you already know well. Lessons, questions,
 * grading and the tutor all read the first; the second has those tracks' lessons start with a try.
 * `onEdit` hears what's written and not saved yet (null once it is), for a page whose own button
 * takes you away. */
export function AboutYouCard({ profile, strong, title = 'About you', onEdit }: {
  profile: string
  strong: string[]
  title?: string
  onEdit?: (unsaved: AboutYou | null) => void
}) {
  const qc = useQueryClient()
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const [text, setText] = useState(profile)
  const [tracks, setTracks] = useState<string[]>(strong)
  // As it would be saved: a space at the end, or a track taken out and put back, is no change.
  const changed = text.trim() !== profile.trim() || tracks.toSorted().join() !== strong.toSorted().join()
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { learner_profile: text.trim(), strong_tracks: tracks } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }),
  })
  useEffect(() => {
    onEdit?.(changed ? { learner_profile: text.trim(), strong_tracks: tracks } : null)
    return () => onEdit?.(null)
  }, [onEdit, changed, text, tracks])
  const toggle = (id: string) => setTracks((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]))
  return (
    <Card>
      <SectionHeader
        icon={UserRound}
        title={title}
        subtitle="Your background and what you want from this, in your own words. Every lesson, question, grade and tutor reply is written with it in mind."
      />
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        maxLength={2000}
        aria-label="About you"
        placeholder="e.g. what you've studied or worked on, what you want to get better at, and how many hours a week you have."
        className="field mt-4 w-full p-3 text-sm"
      />
      <p className="mt-1 text-xs text-muted">Left empty, the tutor assumes no particular background.</p>
      <p className="mt-4 text-sm font-medium">Tracks you already know well</p>
      <p className="text-xs text-muted">Their lessons have you try first, before the worked example, from level 2 up.</p>
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Tracks you already know well">
        {(graph.data?.tracks ?? []).map((t) => (
          <Chip key={t.id} active={tracks.includes(t.id)} onClick={() => toggle(t.id)}>
            {t.name}
          </Chip>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!changed}>
          Save about you
        </Button>
        {save.isSuccess && !changed && <span className="text-sm text-good">Saved</span>}
        {save.error && <ErrorBox error={save.error} />}
      </div>
    </Card>
  )
}

const PLAN_DEFAULTS: DepthPlan = { deep_tracks: [], deep_level: 4, breadth_level: 3, deep_weight: 1.5, wip_limit: 8 }

/** The T-shape: which tracks go deep, and how many topics may be open before new ones wait. */
export function DepthPlanCard({ plan }: { plan: DepthPlan | null }) {
  const qc = useQueryClient()
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const [on, setOn] = useState(plan !== null)
  const [draft, setDraft] = useState<DepthPlan>(plan ?? PLAN_DEFAULTS)
  const value = on ? draft : null
  const changed = JSON.stringify(value) !== JSON.stringify(plan)
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { depth_plan: value } }),
    // Every topic's target follows the plan: the map, Today and progress all change.
    onSuccess: () => qc.invalidateQueries(),
  })
  const toggle = (id: string) =>
    setDraft((d) => ({ ...d, deep_tracks: d.deep_tracks.includes(id) ? d.deep_tracks.filter((x) => x !== id) : [...d.deep_tracks, id] }))
  const tracks = (graph.data?.tracks ?? []).filter((t) => !isRepoTrack(t.id) && t.id !== 'interviewing')
  const chosen = draft.deep_tracks.length
  const tooMany = on && chosen > MAX_DEEP_TRACKS
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Layers}
        title="Depth plan"
        subtitle="A few areas you take deep, and every other one as far as using it: a T shape. Started topics are finished before many new ones open."
      />
      <div className="mt-3">
        <Toggle checked={on} onChange={setOn} label="Use a depth plan" description="Off: each topic aims at the depth the curriculum gives it." />
      </div>
      {on && (
        <>
          <p className="mt-4 text-sm font-medium">Deep areas</p>
          <p className="text-xs text-muted">Taken to level {draft.deep_level} (analyse{draft.deep_level === 5 ? ', then design' : ''}) and put first. The rest stop at level {draft.breadth_level}, or deeper where a topic built on them needs it.</p>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Deep areas">
            {tracks.map((t) => (
              <Chip key={t.id} active={draft.deep_tracks.includes(t.id)} onClick={() => toggle(t.id)}
                disabled={chosen >= MAX_DEEP_TRACKS && !draft.deep_tracks.includes(t.id)}>
                {t.name}
              </Chip>
            ))}
          </div>
          <p className={clsx('mt-2 text-xs', tooMany ? 'text-warn' : 'text-muted')}>
            {tooMany
              ? `${chosen} chosen: pick up to ${MAX_DEEP_TRACKS} to go deep in now. Nothing you've learned is lost, and you can swap them later.`
              : `${chosen} of up to ${MAX_DEEP_TRACKS} chosen. Swap them whenever you like.`}
          </p>
          <div className="mt-4 flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2">
              Deep to level
              <select className="field px-2 py-1" value={draft.deep_level} onChange={(e) => setDraft({ ...draft, deep_level: Number(e.target.value) })}>
                <option value={4}>4: analyse</option>
                <option value={5}>5: design</option>
              </select>
            </label>
            <label className="flex items-center gap-2">
              Open topics at most
              <NumberField label="Open topics at most" min={1} max={30} step={1} className="field w-16 px-2 py-1" value={draft.wip_limit}
                onChange={(n) => setDraft({ ...draft, wip_limit: Math.round(n) })} />
            </label>
          </div>
          <p className="mt-1 text-xs text-muted">At the limit, sessions finish started topics instead, ones toward your goals first, and open one new topic a week. Studying more is never blocked: Keep going, at the end of a session, always has something next.</p>
        </>
      )}
      <div className="mt-4 flex items-center gap-3">
        <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!changed || tooMany}>
          Save depth plan
        </Button>
        {save.isSuccess && !changed && <span className="text-sm text-good">Saved</span>}
        {save.error && <ErrorBox error={save.error} />}
      </div>
    </Card>
  )
}

/** Topics started and not finished, each of which can be parked: set aside, off the next sessions
 * and out of the open-topic limit, its reviews still coming. Parked ones can be picked up again. */
export function OpenTopicsCard() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['open-topics'], queryFn: () => api.get<OpenTopics>('/open-topics') })
  const park = useMutation({
    meta: { inline: true },
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.put(`/topics/${id}/park`, { on }),
    onSuccess: () => qc.invalidateQueries(),
  })
  if (list.error)
    return (
      <Card className="mt-6">
        <SectionHeader icon={PauseCircle} title="Open topics" subtitle="Started and not finished." />
        <div className="mt-3"><ErrorBox error={list.error} onRetry={() => list.refetch()} /></div>
      </Card>
    )
  if (!list.data?.open) return null
  const { open, parked, counted, limit } = list.data
  const resting = open.length - counted
  const row = (t: OpenTopic, on: boolean) => (
    <li key={t.topic_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <div className="min-w-48 flex-1">
        <Link to={`/topic/${t.topic_id}`} className="text-sm hover:text-accent">{t.name}</Link>
        <p className="text-xs text-muted">{t.track} · level {t.edge} of {t.target}</p>
      </div>
      <Button size="sm" variant="ghost" onClick={() => park.mutate({ id: t.topic_id, on })}
        loading={park.isPending && park.variables?.id === t.topic_id}>
        {on ? 'Park' : 'Pick up again'}
      </Button>
    </li>
  )
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={PauseCircle}
        title="Open topics"
        subtitle={`Started and not finished${limit ? `: ${counted} of at most ${limit} count toward the limit${resting > 0 ? ` (resting, not counted: ${resting})` : ''}` : ''}. Park one to set it aside: it leaves your sessions and the limit, and its reviews keep coming.${limit ? ' Over the limit, ones untouched for two weeks are parked for you, unless they lead to a goal.' : ''}`}
      />
      {park.error && <div className="mt-3"><ErrorBox error={park.error} /></div>}
      {open.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Nothing open: start a topic from Today or the map.</p>
      ) : (
        <ul className="mt-2 divide-y divide-border">{open.map((t) => row(t, true))}</ul>
      )}
      {parked.length > 0 && (
        <>
          <p className="mt-4 text-sm font-medium">Parked</p>
          <ul className="divide-y divide-border">{parked.map((t) => row(t, false))}</ul>
        </>
      )}
    </Card>
  )
}

/** Tracks set aside for now: no lessons and no reviews until taken off the shelf. */
export function ShelfCard({ shelved }: { shelved: string[] }) {
  const qc = useQueryClient()
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const [draft, setDraft] = useState<string[]>(shelved)
  const changed = JSON.stringify([...draft].sort()) !== JSON.stringify([...shelved].sort())
  const save = useMutation({
    meta: { inline: true },
    mutationFn: () => api.put('/settings', { settings: { shelved_tracks: draft } }),
    onSuccess: () => qc.invalidateQueries(),
  })
  const tracks = (graph.data?.tracks ?? []).filter((t) => !isRepoTrack(t.id) && t.id !== 'interviewing')
  const toggle = (id: string) => setDraft((d) => (d.includes(id) ? d.filter((x) => x !== id) : [...d, id]))
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={Archive}
        title="Shelved for now"
        subtitle="A shelved track is frozen: no new lessons and no reviews, until you take it off the shelf. What you learned there stays learned."
      />
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Shelved tracks">
        {tracks.map((t) => (
          <Chip key={t.id} active={draft.includes(t.id)} onClick={() => toggle(t.id)}>
            {t.name}
          </Chip>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <Button variant="primary" onClick={() => save.mutate()} loading={save.isPending} disabled={!changed}>
          Save shelf
        </Button>
        {save.isSuccess && !changed && <span className="text-sm text-good">Saved</span>}
        {save.error && <ErrorBox error={save.error} />}
      </div>
    </Card>
  )
}

function CurriculumResearch() {
  const qc = useQueryClient()
  const [focus, setFocus] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const research = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post<Proposal>('/curriculum/research', { focus }),
    onSuccess: (p) => setSelected(new Set(p.new_topics.map((t) => t.id))),
  })
  const approve = useMutation({
    meta: { inline: true },
    mutationFn: () =>
      api.post('/curriculum/approve', { focus, topics: research.data!.new_topics.filter((t) => selected.has(t.id)) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['graph'] })
      qc.invalidateQueries({ queryKey: ['added-topics'] })
      research.reset()
    },
  })
  // Names, not ids: a proposal's own topics, then the curriculum's topics and tracks.
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const proposed = new Map((research.data?.new_topics ?? []).map((t) => [t.id, t.name]))
  const known = new Map([...(graph.data?.topics ?? []), ...(graph.data?.tracks ?? [])].map((x) => [x.id, x.name]))
  const named = (id: string) => proposed.get(id) ?? known.get(id) ?? id
  return (
    <Card className="mt-6">
      <SectionHeader
        icon={FlaskConical}
        title="Curriculum research"
        subtitle="Claude searches the web for what your map of this subject is missing. Nothing is added until you approve it; what you add is woven into the map, with what it builds on and what builds on it."
      />
      <div className="mt-4 flex gap-2">
        <input
          value={focus}
          onChange={(e) => setFocus(e.target.value)}
          placeholder="Optional focus: an area you'd like more on"
          className="field flex-1 px-3 py-2 text-sm"
        />
        <Button onClick={() => research.mutate()} loading={research.isPending}>
          Research
        </Button>
      </div>
      {research.isPending && <p className="mt-2 text-sm text-muted">Researching (this can take a couple of minutes)…</p>}
      {research.error && <div className="mt-3"><ErrorBox error={research.error} /></div>}
      {research.data && (
        <div className="mt-4 space-y-3">
          <p className="text-sm">{research.data.summary}</p>
          {research.data.new_topics.map((t) => (
            <label
              key={t.id}
              className={clsx(
                'flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition-colors',
                selected.has(t.id) ? 'border-accent/50 bg-accent-soft/50' : 'border-border',
              )}
            >
              <input
                type="checkbox"
                className="mt-1 accent-(--accent)"
                checked={selected.has(t.id)}
                onChange={(e) => {
                  const next = new Set(selected)
                  if (e.target.checked) next.add(t.id)
                  else next.delete(t.id)
                  setSelected(next)
                }}
              />
              <span>
                <span className="font-medium">{t.name}</span> <Badge>{named(t.track_id)}</Badge>
                <span className="block text-muted">{t.summary}</span>
                <span className="block text-xs text-muted">Why: {t.rationale}</span>
                <span className="block text-xs text-muted">
                  Builds on: {t.prereq_ids.map(named).join(', ') || 'nothing'} · aims at level {t.target_level}
                </span>
                {t.required_by.length > 0 && (
                  <span className="block text-xs text-muted">
                    Then needed by: {t.required_by.map((r) => `${named(r.id)} (L${r.level})`).join(', ')}
                  </span>
                )}
              </span>
            </label>
          ))}
          {research.data.new_topics.length === 0 && <p className="text-sm text-muted">No gaps found.</p>}
          {research.data.new_topics.length > 0 && (
            <Button variant="primary" onClick={() => approve.mutate()} loading={approve.isPending} disabled={selected.size === 0}>
              Add {plural(selected.size, 'topic')}
            </Button>
          )}
          {approve.error && <ErrorBox error={approve.error} />}
        </div>
      )}
      {approve.isSuccess && (
        <p className="mt-3 text-sm text-good">
          Added to your curriculum: they're marked New on the{' '}
          <Link to="/map" className="underline">
            Map
          </Link>
          .
        </p>
      )}
      <AddedTopics />
    </Card>
  )
}

/** Every topic added after the curriculum's own, by the research (or catch-up) that added it.
 * One you haven't started can come back out. */
export function AddedTopics() {
  const qc = useQueryClient()
  const added = useQuery({ queryKey: ['added-topics'], queryFn: () => api.get<AddedTopic[]>('/curriculum/added') })
  const remove = useMutation({
    meta: { inline: true },
    mutationFn: (id: string) => api.delete(`/curriculum/topics/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['added-topics'] })
      qc.invalidateQueries({ queryKey: ['graph'] })
    },
  })
  const confirm = useTwoStep()
  const groups = new Map<string, AddedTopic[]>()
  for (const t of added.data ?? []) groups.set(t.because, [...(groups.get(t.because) ?? []), t])
  if (!groups.size) return null
  return (
    <div className="mt-6 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Added to your curriculum</h3>
      <div className="mt-2 space-y-4">
        {[...groups].map(([because, topics]) => (
          <div key={because}>
            <p className="text-xs text-muted">
              {because}
              {topics[0].added_on && ` · ${topics[0].added_on}`}
            </p>
            <ul className="mt-1 divide-y divide-border text-sm">
              {topics.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-3 py-1.5">
                  <Link to={`/topic/${t.id}`} className="min-w-0 truncate hover:text-accent">
                    {t.name}
                  </Link>
                  {t.removable ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => confirm.press(`remove:${t.id}`, () => remove.mutate(t.id))}
                      loading={remove.isPending && remove.variables === t.id}
                      className={clsx(confirm.armed === `remove:${t.id}` && ARMED)}
                    >
                      {confirm.armed === `remove:${t.id}` ? 'Remove for good?' : 'Remove'}
                    </Button>
                  ) : (
                    <Tip className="shrink-0 text-xs text-muted" text="You've started it, so your history with it stays">
                      started
                    </Tip>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {remove.error && <div className="mt-2"><ErrorBox error={remove.error} /></div>}
    </div>
  )
}
