import { ApiError } from '../api'
import { JOB_KINDS, type useJob } from '../jobs'
import { clockText } from '../text'
import { ErrorBox } from './ui'
import { useWaiting } from './Waiting'

/** How a page's long job is going, under the button that starts it: what it's doing, or why it didn't finish. (What it
 * gave is the page's to show.) */
export function JobNote({ of, className }: { of: Omit<ReturnType<typeof useJob>, 'result'>; className?: string }) {
  const { news, running } = of
  if (running) return <Running key={of.since} of={of} className={className} />
  if (news?.state === 'stopped') return <p role="alert" className={className}><span className="text-sm text-warn">{news.error}</span></p>
  const wrong = news ? news.state === 'failed' && new ApiError(news.error, 0, news.code) : of.error
  return wrong ? <div className={className}><ErrorBox error={wrong} /></div> : null
}

function Running({ of: { kind, since }, className }: { of: { kind: keyof typeof JOB_KINDS; since?: string }; className?: string }) {
  const { doing, guess } = JOB_KINDS[kind]
  const { text, seconds } = useWaiting(true, `job:${kind}`, { now: doing }, { guess, since })
  return (
    <p className={className}>
      <span role="status" className="text-sm text-muted">{text} You can leave this page: it carries on.</span>{' '}
      <span className="font-mono text-xs whitespace-nowrap text-muted tabular-nums">{clockText(seconds * 1000)} so far</span>
    </p>
  )
}
