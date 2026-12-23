// What's running in the background and what's come of it (jobs.ts), in the header: there only while there's something to say.
import { ChevronDown, CircleAlert, Loader2, Sparkles } from 'lucide-react'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import type { Job } from '../api'
import { onMenuKeys, useDismiss } from '../focus'
import { called, JOB_KINDS, useJobs, useOpenJob } from '../jobs'
import { useCurrentSubject } from '../subject'
import { clockText } from '../text'
import { inWords, usualWait } from '../waits'
import { HUD_BUTTON } from './ui'
import { useSeconds } from './Waiting'

export function JobsMenu() {
  const jobs = useJobs({ watch: true }).filter((j) => j.state === 'running' || !j.seen)
  const { id: here, active } = useCurrentSubject()
  const go = useOpenJob()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useDismiss(box, open, () => setOpen(false))
  useEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [open])

  if (!jobs.length) {
    if (open) setOpen(false)
    return null
  }
  const count = (...states: Job['state'][]) => jobs.filter((j) => states.includes(j.state)).length
  const [ready, wrong, running] = [count('done'), count('failed', 'stopped'), count('running')]
  const says = [ready && `${ready} ready`, wrong && `${wrong} didn't finish`, running && `${running} running`].filter(Boolean).join(' · ')
  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`In the background: ${says}`}
        onClick={() => setOpen((o) => !o)}
        className={clsx(HUD_BUTTON, 'whitespace-nowrap', wrong ? 'border-bad/50' : ready > 0 && 'border-accent/60')}
      >
        <StateIcon state={wrong ? 'failed' : ready ? 'done' : 'running'} />
        <span className="max-sm:sr-only">{says}</span>
        <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="In the background"
          onKeyDown={(e) => onMenuKeys(e, () => setOpen(false))}
          className="absolute top-full right-0 z-50 mt-1.5 w-96 max-w-[calc(100vw-2rem)] border border-border-strong bg-bg py-1 shadow-card"
        >
          {jobs.map((job) => (
            <button
              key={job.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setOpen(false)
                go(job)
              }}
              className="flex w-full items-start gap-2.5 px-3 py-2 text-left hover:bg-surface focus:bg-surface focus:outline-none"
            >
              <span className="mt-0.5"><StateIcon state={job.state} /></span>
              <span className="min-w-0">
                <span className="block text-sm">{job.state === 'done' ? JOB_KINDS[job.kind].ready(job) : called(job)}</span>{' '}
                {job.state !== 'done' && <span className="block text-xs text-muted">{job.state === 'running' ? <SoFar job={job} /> : job.error}</span>}
                {job.subject && job.subject !== here && <span className="block text-xs text-muted">{active.find((s) => s.id === job.subject)?.name}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function SoFar({ job }: { job: Job }) {
  const about = inWords(usualWait(`job:${job.kind}`, JOB_KINDS[job.kind].guess)!)
  return `${clockText(useSeconds(true, job.started) * 1000)} so far${about && `, usually about ${about}`}`
}

function StateIcon({ state }: { state: Job['state'] }) {
  if (state === 'running') return <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted" aria-hidden />
  if (state === 'done') return <Sparkles className="h-4 w-4 shrink-0 text-accent" aria-hidden />
  return <CircleAlert className="h-4 w-4 shrink-0 text-bad" aria-hidden />
}
