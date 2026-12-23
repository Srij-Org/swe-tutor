// Long jobs you can leave running (the server's engine/jobs.py): research, a review of your code, a lesson to write,
// project ideas, a new subject's draft. The page that starts one shows how it's going (`useJob`, components/JobNote.tsx).
// Wherever you go, the header keeps count (components/JobsMenu.tsx), and a message says when one's done and takes you to
// what it gave. A session has the window to itself: what ended during one is said when you leave it.
import { useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { api, type Job, type JobKind } from './api'
import { island } from './components/Island'
import { CLOUD } from './mode'
import { useSwitchSubject } from './subject'
import { currentSubject } from './subjectStore'
import { noteWait } from './waits'

type About = {
  name: string
  /** What it's doing, with no full stop: the start of what its page says meanwhile. */
  doing: string
  /** How long one usually takes, in seconds, until a few of yours say. */
  guess: number
  /** Where what it gave is, and where it says why it didn't. */
  to: (job: Job) => string
  /** What's said when it's done. */
  ready: (job: Job) => string
  /** What it may have changed: asked again. */
  changes: (job: Job) => QueryKey[]
}

export const JOB_KINDS: Record<JobKind, About> = {
  curriculum_research: {
    name: 'Curriculum research',
    doing: 'Searching the web for what your map is missing',
    guess: 120,
    to: () => '/plan/research#curriculum',
    ready: () => 'Your curriculum research is ready',
    changes: () => [],
  },
  interview_research: {
    name: 'Interview research',
    doing: 'Searching for how they interview now',
    guess: 90,
    to: (job) => `/interviews/${job.about}${job.state === 'done' ? '' : '#research'}`, // (what it gave is all of the page)
    ready: (job) => `Your research on ${job.title || 'the company'} is ready to check`,
    changes: (job) => [['interview', job.about], ['interviews']],
  },
  lesson_build: {
    name: 'Writing a lesson',
    doing: 'Writing your lesson',
    guess: 90,
    to: (job) => `/plan/research#lesson-${job.about}`,
    ready: (job) => `Your lesson is ready: ${job.title}`,
    changes: () => [['lesson-suggestions'], ['graph']], // (a new topic may have joined the map)
  },
  milestone_review: {
    name: 'Code review',
    doing: 'Reading your code and reviewing it',
    guess: 90,
    to: (job) => `/practice/projects#milestone-${job.about}`,
    ready: (job) => `Your code review is back: ${job.title}`,
    changes: () => [['projects'], ['today']],
  },
  project_ideas: {
    name: 'Project ideas',
    doing: "Designing projects around what you're ready to learn",
    guess: 60,
    to: () => '/practice/projects#ideas',
    ready: () => 'Your project ideas are ready',
    changes: () => [['projects']],
  },
  subject_draft: {
    name: 'Drafting a subject',
    doing: 'Drafting its map',
    guess: 120,
    to: (job) => `/subjects/drafts/${job.about}`,
    ready: (job) => `Your draft of ${job.title} is ready to check`,
    changes: (job) => [['subject-draft', job.about], ['subjects']],
  },
}

/** Which one it is: "Code review, Search and delete". */
export const called = (job: Job) => [JOB_KINDS[job.kind].name, job.title].filter(Boolean).join(', ')

const LIST = ['jobs']
const ended = (job: Job) => job.state !== 'running'

/** What each was doing when this window last looked, so that one ending is noticed once, by whichever of the header and
 * its own page sees it first. */
const known = new Map<string, Job['state']>()
/** The ones a page is showing: it says how they went. */
const onShow = new Set<{ kind: JobKind; about: string }>()

/** What the newest list means for the rest of the app. */
function settle(qc: QueryClient, jobs: Job[], open: (job: Job) => void) {
  for (const job of jobs) {
    const was = known.get(job.id)
    known.set(job.id, job.state)
    if (!ended(job) || was === job.state || (!was && job.seen)) continue
    for (const queryKey of JOB_KINDS[job.kind].changes(job)) void qc.invalidateQueries({ queryKey })
    if (!was) continue // over before this window knew of it: the header says so
    if (job.state === 'done') noteWait(`job:${job.kind}`, Date.parse(job.finished!) - Date.parse(job.started))
    if (job.seen || [...onShow].some((s) => s.kind === job.kind && s.about === job.about)) continue
    if (job.state === 'done') island(JOB_KINDS[job.kind].ready(job), 'info', () => open(job))
    else island(`${called(job)}: ${job.error}`, 'bad', () => open(job))
  }
}

/** The last job about each thing, the newest first. The header has it looked at again every second while one runs
 * (`watch`); it reads no database. The phone has none. */
export function useJobs({ watch = false } = {}): Job[] {
  const qc = useQueryClient()
  const open = useOpenJob()
  const { data } = useQuery({
    queryKey: LIST,
    queryFn: () => api.get<Job[]>('/jobs'),
    enabled: !CLOUD,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (watch && q.state.data?.some((j) => !ended(j)) ? 1000 : false),
  })
  useEffect(() => {
    if (data) settle(qc, data.filter(isKnown), open)
  }, [qc, data, open])
  return (data ?? []).filter(isKnown)
}
/** (A newer server may have kinds this window hasn't heard of.) */
const isKnown = (job: Job) => job.kind in JOB_KINDS

/** You've seen how it went: the header stops saying so. */
function useSee() {
  const qc = useQueryClient()
  return useCallback(
    (id: string) => {
      void qc.cancelQueries({ queryKey: LIST }) // an answer on its way was written before you had
      qc.setQueryData<Job[]>(LIST, (jobs) => jobs?.map((j) => (j.id === id ? { ...j, seen: true } : j)))
      const after = () => qc.invalidateQueries({ queryKey: LIST })
      api.post(`/jobs/${id}/seen`).then(after, after)
    },
    [qc],
  )
}

/** Goes to what a job gave, or to why it didn't, in the subject it was started in. */
export function useOpenJob() {
  const navigate = useNavigate()
  const switchTo = useSwitchSubject()
  const see = useSee()
  return useCallback(
    (job: Job) => {
      if (ended(job)) see(job.id)
      const to = JOB_KINDS[job.kind].to(job)
      const how = { state: { job: job.id } } // you've seen that it's over, and its page still says how it went
      if (job.subject && job.subject !== currentSubject()) switchTo(job.subject, to, how)
      else navigate(to, how)
    },
    [navigate, switchTo, see],
  )
}

/** The job a part of a page starts, about `about` (left out: the subject you're in). `start` begins it, or joins the one
 * already running. Not `shown`: that part is folded away, so it's still for the header to say. */
export function useJob<R>(kind: JobKind, { about: thing, shown = true }: { about?: string | number; shown?: boolean } = {}) {
  const qc = useQueryClient()
  const about = String(thing ?? currentSubject() ?? '')
  const job = useJobs().find((j) => j.kind === kind && j.about === about) as Job<R> | undefined
  const see = useSee()
  const [told, setTold] = useState<string>()
  const cameFor = (useLocation().state as { job?: string } | null)?.job

  // (Before `settle`, which asks what's on show, hears of anything new.)
  useLayoutEffect(() => {
    if (!shown) return
    const here = { kind, about }
    onShow.add(here)
    return () => void onShow.delete(here)
  }, [kind, about, shown])

  const over = shown && job && ended(job) ? job : undefined
  const unseen = over && !over.seen ? over.id : undefined
  useEffect(() => {
    if (!unseen) return
    setTold(unseen)
    see(unseen)
  }, [unseen, see])

  const begin = useMutation({
    meta: { inline: true },
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => api.post<Job<R>>(path, body),
    onSuccess: (job) => {
      known.set(job.id, 'running') // (it may have ended already: that's news)
      qc.setQueryData<Job[]>(LIST, (jobs = []) => [job, ...jobs.filter((j) => !(j.kind === job.kind && j.about === job.about))])
      void qc.invalidateQueries({ queryKey: LIST }) // and an answer on its way, from before there was one, is dropped
    },
  })
  const running = begin.isPending || job?.state === 'running'
  return {
    kind,
    running,
    /** When the one running began; undefined for a moment, while it's asked for. */
    since: job?.state === 'running' ? job.started : undefined,
    /** How the last one ended: from then, or from when you came to see, until you leave. */
    news: !running && over && (unseen || over.id === told || over.id === cameFor) ? over : undefined,
    /** What the last one that worked gave. */
    result: job?.result ?? null,
    /** It couldn't be started at all. */
    error: begin.error,
    start: (path: string, body?: unknown) => begin.mutate({ path, body }),
  }
}
