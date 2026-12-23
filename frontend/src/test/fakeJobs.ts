// The server's long jobs (engine/jobs.py), for component tests: one for each thing a job can be about, running until the test
// ends it.
import { act } from '@testing-library/react'
import type { Job, JobKind } from '../api'
import { json } from './fakeServer'

let made = 0 // (the app remembers the ids it's seen, so no two tests share one)

export function fakeJobs() {
  let jobs: Job[] = []
  const at = (kind: JobKind, about?: string) => jobs.find((j) => j.kind === kind && (about === undefined || j.about === about))!
  return {
    get all() {
      return jobs
    },
    /** What the button that starts one is answered: the one already running about the same thing, or a new one. */
    begin(kind: JobKind, about: string | number, more: Partial<Job> = {}): Job {
      const last = at(kind, String(about))
      if (last?.state === 'running') return last
      const job: Job = {
        id: `job-${++made}`, kind, about: String(about), subject: 'swe', title: '', started: new Date().toISOString(), finished: null, keep: false,
        state: 'running', seen: false, error: '', code: '', result: last?.result ?? null, ...more,
      }
      jobs = [job, ...jobs.filter((j) => j !== last)]
      return job
    },
    /** How it ended: done, unless `how` says otherwise. */
    end(kind: JobKind, how: Partial<Job> = {}) {
      const job = at(kind, how.about)
      jobs = jobs.map((j) => (j === job ? { ...j, state: 'done', finished: new Date().toISOString(), ...how } : j))
    },
    /** Its result was used. */
    forget(kind: JobKind) {
      jobs = jobs.filter((j) => j.kind !== kind)
    },
    /** The answer to a request about jobs; undefined for any other. */
    reply(url: string): Response | undefined {
      const seen = /\/jobs\/([\w-]+)\/seen$/.exec(url)?.[1]
      if (seen) jobs = jobs.map((j) => (j.id === seen ? { ...j, seen: true } : j))
      return seen || /\/jobs$/.test(url) ? json(jobs) : undefined
    },
  }
}

/** Has the app look again now, as coming back to its window does (it looks every second while one runs). */
export const lookAgain = () => act(async () => void window.dispatchEvent(new Event('visibilitychange')))
