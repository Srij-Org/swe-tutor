// Plan: what you're learning toward, and how, a section at a time (components/Sections.tsx): when and how much you study,
// who you are (About you), the goals steering daily sessions, how deep each area goes, what's set aside, and what's in the
// curriculum. How the app itself runs (Claude, spending, models, the vault) is in Settings.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { Archive, CalendarClock, FlaskConical, Layers, PauseCircle, Target, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useAnchor } from '../anchor'
import { api, MAX_DEEP_TRACKS, type AddedTopic, type DepthPlan, type GraphData, type OpenTopic, type OpenTopics } from '../api'
import { isRepoTrack } from '../brain/regions'
import { GoalsCard } from '../components/GoalsCard'
import { JobNote } from '../components/JobNote'
import { LessonSuggestionsCard } from '../components/LessonSuggestions'
import { PLAN_SECTIONS } from '../components/nav'
import { SectionsPage } from '../components/Sections'
import { SavedNote, SaveError, SettingNumber, WithSettings } from '../components/Setting'
import { Badge, Button, Card, Chip, ErrorBox, SectionHeader, SureButton, Tip, Toggle } from '../components/ui'
import { inSubject, useDraft } from '../drafts'
import { useJob } from '../jobs'
import { useKept } from '../kept'
import { EVERYTHING, SETTLE_MS, useSetting } from '../settings'
import { plural } from '../text'

const PARTS = {
  rhythm: () => <WithSettings><StudyRhythmCard /></WithSettings>,
  'about-you': () => <WithSettings><AboutYouCard /></WithSettings>,
  goals: GoalsCard,
  depth: () => <WithSettings><DepthPlanCard /><OpenTopicsCard /></WithSettings>,
  shelved: () => <WithSettings><ShelfCard /></WithSettings>,
  research: () => <><LessonSuggestionsCard /><CurriculumResearch /></>,
}

export function PlanPage() {
  return (
    <SectionsPage
      icon={Target}
      title="Plan"
      subtitle={
        <>
          What you're learning toward, and how you get there. How the app runs and looks is in{' '}
          <Link to="/settings/claude" className="text-accent hover:underline">Settings</Link>.
        </>
      }
      sections={PLAN_SECTIONS}
      parts={PARTS}
    />
  )
}

/** How much you aim to study each week, and a daily reminder in your calendar: it goes off with the
 * app closed, and reaches your phone if your calendar syncs. */
function StudyRhythmCard() {
  const target = useSetting('weekly_target_minutes', { wait: SETTLE_MS, affects: [['today'], ['pulse']] })
  const time = useSetting('reminder_time', { wait: SETTLE_MS })
  return (
    <Card>
      <SectionHeader icon={CalendarClock} title="Study rhythm" subtitle="How much you aim to study each week, and a daily nudge to do it." />
      <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
        <p>Weekly study target (minutes)</p>
        <SettingNumber of={target} label="Weekly study target (minutes)" whole min={30} step={30} className="field w-24 px-2 py-1" />
        <SavedNote of={target} />
      </div>
      <SaveError of={target} className="mt-1.5" />
      <p className="mt-1 text-xs text-muted">About {Math.round(target.value / 7)} minutes a day. The week strip on Today fills toward it.</p>

      <div className="mt-5 flex flex-wrap items-center gap-3 text-sm">
        <p>Remind me at</p>
        <span onBlur={time.settle}>
          <TimeField label="Remind me at" value={time.value} onChange={time.set} onUnfinished={time.pause} />
        </span>
        <SavedNote of={time} />
        {/* The time that's in the box, which may not have been saved yet. */}
        <a className="text-accent underline-offset-4 hover:underline" href={`/api/reminder.ics?at=${time.value}`} download="personal-tutor-reminder.ics">
          Add to Calendar
        </a>
      </div>
      <SaveError of={time} className="mt-1.5" />
      <p className="mt-1 text-xs text-muted">
        An event in your calendar each day, with an alert, even when the tutor isn't open. Changed the time? Add it again,
        and delete the old event from your calendar.
      </p>
    </Card>
  )
}

/** A time box that lets you type: half a time isn't one yet, and on leaving it goes back to the last whole one. */
function TimeField({ label, value, onChange, onUnfinished }: { label: string; value: string; onChange: (time: string) => void; onUnfinished: () => void }) {
  const [half, setHalf] = useState(false)
  return (
    <input
      type="time"
      aria-label={label}
      className="field px-2 py-1"
      value={half ? '' : value}
      onChange={(e) => {
        setHalf(!e.target.value)
        if (e.target.value) onChange(e.target.value)
        else onUnfinished()
      }}
      onBlur={() => {
        if (!half) return
        setHalf(false)
        onChange(value)
      }}
    />
  )
}

type Proposal = {
  focus: string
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

/** Who's learning: in your own words, and the tracks you already know well. Lessons, questions,
 * grading and the tutor all read the first; the second has those tracks' lessons start with a try.
 * `onEdit` hears what's written and not saved yet (null once it is), for a page whose own button
 * takes you away. */
export function AboutYouCard({ title = 'About you', onEdit }: { title?: string; onEdit?: (unsaved: string | null) => void }) {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const profile = useSetting('learner_profile')
  const strong = useSetting('strong_tracks', { wait: SETTLE_MS })
  const [text, setText, forget] = useDraft(inSubject('about-you'), () => profile.value)
  const changed = text.trim() !== profile.value.trim() // (a space at the end is no change)
  const saved = !changed && profile.state !== 'saving' // all of it: you may have typed on since you pressed Save
  useEffect(() => {
    if (saved) forget()
  })
  useEffect(() => {
    onEdit?.(changed ? text.trim() : null)
    return () => onEdit?.(null)
  }, [onEdit, changed, text])
  const toggle = (id: string) => strong.set(strong.value.includes(id) ? strong.value.filter((x) => x !== id) : [...strong.value, id])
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
        rows={6}
        maxLength={2000}
        aria-label="About you"
        placeholder="e.g. what you've studied or worked on, what you want to get better at, and how many hours a week you have."
        className="field mt-4 w-full p-3 text-sm"
      />
      <p className="mt-1 text-xs text-muted">Left empty, the tutor assumes no particular background.</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => profile.set(text.trim())} loading={profile.state === 'saving'} disabled={!changed}>
          Save about you
        </Button>
        {changed ? <span className="text-xs text-muted">Not saved yet</span> : <SavedNote of={profile} />}
        <SaveError of={profile} />
      </div>

      <div className="mt-6 flex items-center gap-3">
        <p className="text-sm font-medium">Tracks you already know well</p>
        <SavedNote of={strong} />
      </div>
      <p className="text-xs text-muted">Their lessons have you try first, before the worked example, from level 2 up.</p>
      <SaveError of={strong} />
      <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Tracks you already know well">
        {(graph.data?.tracks ?? []).map((t) => (
          <Chip key={t.id} active={strong.value.includes(t.id)} onClick={() => toggle(t.id)}>
            {t.name}
          </Chip>
        ))}
      </div>
    </Card>
  )
}

const PLAN_DEFAULTS: DepthPlan = { deep_tracks: [], deep_level: 4, breadth_level: 3, deep_weight: 1.5, wip_limit: 8 }

/** The T-shape: which tracks go deep, and how many topics may be open before new ones wait. */
export function DepthPlanCard() {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const plan = useSetting('depth_plan', { wait: SETTLE_MS, affects: EVERYTHING }) // every topic's target follows it
  const on = plan.value !== null
  const [last, setLast] = useState(plan.value ?? PLAN_DEFAULTS) // switched off and on again, it's as it was
  const shown = plan.value ?? last
  const change = (part: Partial<DepthPlan>) => {
    const next = { ...shown, ...part }
    setLast(next)
    plan.set(next)
    if (next.deep_tracks.length > MAX_DEEP_TRACKS) plan.pause()
  }
  const toggle = (id: string) =>
    change({ deep_tracks: shown.deep_tracks.includes(id) ? shown.deep_tracks.filter((x) => x !== id) : [...shown.deep_tracks, id] })
  const tracks = (graph.data?.tracks ?? []).filter((t) => !isRepoTrack(t.id) && t.id !== 'interviewing')
  const chosen = shown.deep_tracks.length
  const tooMany = on && chosen > MAX_DEEP_TRACKS
  return (
    <Card>
      <SectionHeader
        icon={Layers}
        title="Depth plan"
        subtitle="A few areas you take deep, and every other one as far as using it: a T shape. Started topics are finished before many new ones open."
        action={<SavedNote of={plan} />}
      />
      <SaveError of={plan} className="mt-2" />
      <div className="mt-3">
        <Toggle checked={on} onChange={(v) => (v ? change(last) : plan.set(null))} label="Use a depth plan" description="Off: each topic aims at the depth the curriculum gives it." />
      </div>
      {on && (
        <>
          <p className="mt-4 text-sm font-medium">Deep areas</p>
          <p className="text-xs text-muted">Taken to level {shown.deep_level} (analyse{shown.deep_level === 5 ? ', then design' : ''}) and put first. The rest stop at level {shown.breadth_level}, or deeper where a topic built on them needs it.</p>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Deep areas">
            {tracks.map((t) => (
              <Chip key={t.id} active={shown.deep_tracks.includes(t.id)} onClick={() => toggle(t.id)}
                disabled={chosen >= MAX_DEEP_TRACKS && !shown.deep_tracks.includes(t.id)}>
                {t.name}
              </Chip>
            ))}
          </div>
          <p className={clsx('mt-2 text-xs', tooMany ? 'text-warn' : 'text-muted')}>
            {tooMany
              ? `${chosen} chosen: pick up to ${MAX_DEEP_TRACKS} to go deep in now. A change here is saved once you have. Nothing you've learned is lost, and you can swap them later.`
              : `${chosen} of up to ${MAX_DEEP_TRACKS} chosen. Swap them whenever you like.`}
          </p>
          <div className="mt-4 flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2">
              Deep to level
              <select className="field px-2 py-1" value={shown.deep_level} onChange={(e) => change({ deep_level: Number(e.target.value) })}>
                <option value={4}>4: analyse</option>
                <option value={5}>5: design</option>
              </select>
            </label>
            <div className="flex items-center gap-2">
              <p>Open topics at most</p>
              <SettingNumber of={{ ...plan, value: shown.wip_limit, set: (n) => change({ wip_limit: n }) }} label="Open topics at most" whole min={1} max={30}
                className="field w-16 px-2 py-1" />
            </div>
          </div>
          <p className="mt-1 text-xs text-muted">At the limit, sessions finish started topics instead, ones toward your goals first, and open one new topic a week. Studying more is never blocked: Keep going, at the end of a session, always has something next.</p>
        </>
      )}
    </Card>
  )
}

/** Topics started and not finished, each of which can be parked: set aside, off the next sessions
 * and out of the open-topic limit, its reviews still coming. Parked ones can be picked up again. */
function OpenTopicsCard() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['open-topics'], queryFn: () => api.get<OpenTopics>('/open-topics') })
  const park = useMutation({
    meta: { inline: true },
    mutationFn: ({ id, on }: { id: string; on: boolean }) => api.put(`/topics/${id}/park`, { on }),
    onSuccess: () => qc.invalidateQueries(),
  })
  if (list.error)
    return (
      <Card>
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
    <Card>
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
function ShelfCard() {
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const shelved = useSetting('shelved_tracks', { wait: SETTLE_MS, affects: EVERYTHING }) // the map, Today and progress leave them out
  const tracks = (graph.data?.tracks ?? []).filter((t) => !isRepoTrack(t.id) && t.id !== 'interviewing')
  const toggle = (id: string) => shelved.set(shelved.value.includes(id) ? shelved.value.filter((x) => x !== id) : [...shelved.value, id])
  return (
    <Card>
      <SectionHeader
        icon={Archive}
        title="Shelved for now"
        subtitle="A shelved track is frozen: no new lessons and no reviews, until you take it off the shelf. What you learned there stays learned."
        action={<SavedNote of={shelved} />}
      />
      <SaveError of={shelved} className="mt-2" />
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Shelved tracks">
        {tracks.map((t) => (
          <Chip key={t.id} active={shelved.value.includes(t.id)} onClick={() => toggle(t.id)}>
            {t.name}
          </Chip>
        ))}
      </div>
    </Card>
  )
}

function CurriculumResearch() {
  const qc = useQueryClient()
  const [focus, setFocus] = useDraft(inSubject('research'), () => '')
  const [without, setWithout] = useKept<Set<string>>('without', new Set()) // the topics you've unticked
  const research = useJob<Proposal>('curriculum_research')
  // What it found stays until you add some of it or clear it. (That it found nothing is only news.)
  const found = research.result?.new_topics.length || research.news?.state === 'done' ? research.result : null
  const chosen = found?.new_topics.filter((t) => !without.has(t.id)) ?? []
  const used = () => qc.invalidateQueries({ queryKey: ['jobs'] })
  const approve = useMutation({
    meta: { inline: true },
    mutationFn: () => api.post('/curriculum/approve', { focus: found!.focus, topics: chosen }),
    onSuccess: () => {
      setFocus('')
      qc.invalidateQueries({ queryKey: ['graph'] })
      qc.invalidateQueries({ queryKey: ['added-topics'] })
      return used()
    },
  })
  const clear = useMutation({ meta: { inline: true }, mutationFn: () => api.delete('/curriculum/research'), onSuccess: used })
  useAnchor('curriculum')
  // Names, not ids: a proposal's own topics, then the curriculum's topics and tracks.
  const graph = useQuery({ queryKey: ['graph'], queryFn: () => api.get<GraphData>('/graph') })
  const proposed = new Map((found?.new_topics ?? []).map((t) => [t.id, t.name]))
  const known = new Map([...(graph.data?.topics ?? []), ...(graph.data?.tracks ?? [])].map((x) => [x.id, x.name]))
  const named = (id: string) => proposed.get(id) ?? known.get(id) ?? id
  return (
    <Card id="curriculum">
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
        <Button
          loading={research.running}
          onClick={() => {
            approve.reset()
            research.start('/curriculum/research', { focus })
          }}
        >
          Research
        </Button>
      </div>
      <JobNote of={research} className="mt-3" />
      {found && (
        <div className="mt-4 space-y-3">
          <p className="text-sm">{found.summary}</p>
          {found.new_topics.map((t) => (
            <label
              key={t.id}
              className={clsx(
                'flex cursor-pointer gap-3 rounded-lg border p-3 text-sm transition-colors',
                without.has(t.id) ? 'border-border' : 'border-accent/50 bg-accent-soft/50',
              )}
            >
              <input
                type="checkbox"
                className="mt-1 accent-(--accent)"
                checked={!without.has(t.id)}
                onChange={(e) => {
                  const next = new Set(without)
                  if (e.target.checked) next.delete(t.id)
                  else next.add(t.id)
                  setWithout(next)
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
          {found.new_topics.length === 0 && <p className="text-sm text-muted">No gaps found.</p>}
          {found.new_topics.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={() => approve.mutate()} loading={approve.isPending} disabled={chosen.length === 0}>
                Add {plural(chosen.length, 'topic')}
              </Button>
              <SureButton variant="ghost" again="Clear them for good?" onSure={() => clear.mutate()} loading={clear.isPending}>
                Clear these
              </SureButton>
            </div>
          )}
          {(approve.error ?? clear.error) && <ErrorBox error={approve.error ?? clear.error} />}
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
                    <SureButton size="sm" variant="ghost" again="Remove for good?" onSure={() => remove.mutate(t.id)} loading={remove.isPending && remove.variables === t.id}>
                      Remove
                    </SureButton>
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
