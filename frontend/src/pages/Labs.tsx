// Practice -> Labs: hands-on practice that runs for real. Each lab practises the topics marked with
// it in the curriculum (`lab:`): SQL questions run your query on a throwaway database and mark its
// result; security questions run exploit tests against your fix. A lab session practises what you've learned, then teaches the next topic you can start.
import { useMutation, useQuery } from '@tanstack/react-query'
import { Bug, Cpu, Database, FlaskConical, GitBranch, Play, ShieldAlert } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import { api, type Lab } from '../api'
import { Button, Card, ErrorBox, LevelDots, Loading, PAGE, PageError, PageHeader, SectionHeader } from '../components/ui'
import { plural } from '../text'

const ABOUT: Record<string, { icon: typeof Database; blurb: string }> = {
  sql: {
    icon: Database,
    blurb: 'Write real queries against small tables full of the cases that catch people out: NULLs, ties, duplicates, rows with no match. Your query runs, and its result is marked.',
  },
  git: {
    icon: GitBranch,
    blurb: 'Real repositories in a throwaway folder: resolve a conflict, find the commit that broke something with git bisect, rebase, recover a lost commit from the reflog. A check reads the repository afterwards.',
  },
  debug: {
    icon: Bug,
    blurb: 'A small package whose test fails, with the real traceback: fix it, run the tests, and say the root cause. Then incidents: find what went wrong in a pile of logs, and write the postmortem.',
  },
  security: {
    icon: ShieldAlert,
    blurb: 'Code with a hole in it: injection, path traversal, SSRF, another user\'s data, a guessable token, a prompt injection. Exploit tests try the attack for real, offline: make it fail without breaking what the code is for, then say what let it through.',
  },
  torch: {
    icon: Cpu,
    blurb: 'A real PyTorch training loop on the CPU: a tiny model, tensors the question builds itself, tests that run in a few seconds. It needs the machine-learning extra installed.',
  },
}

export function LabsPage() {
  const navigate = useNavigate()
  const labs = useQuery({ queryKey: ['labs'], queryFn: () => api.get<{ labs: Lab[] }>('/labs') })
  const start = useMutation({
    meta: { inline: true },
    mutationFn: (lab: string) => api.post<{ session_id: number }>('/sessions/lab', { lab }),
    onSuccess: (d) => navigate(`/session/${d.session_id}`),
  })
  if (labs.isLoading) return <Loading />
  if (labs.error) return <PageError error={labs.error} onRetry={() => labs.refetch()} />
  return (
    <div className={PAGE}>
      <PageHeader
        icon={FlaskConical}
        title="Labs"
        subtitle="Practice that runs for real: you write it, the app runs it on a throwaway copy, and what it does is marked."
      />
      <div className="space-y-6">
        {labs.data!.labs.map((lab) => {
          const about = ABOUT[lab.id]
          return (
            <Card key={lab.id} className="p-5">
              <SectionHeader
                icon={about?.icon ?? FlaskConical}
                title={`${lab.name} lab`}
                subtitle={about?.blurb}
                action={
                  <Button onClick={() => start.mutate(lab.id)} loading={start.isPending && start.variables === lab.id} disabled={!lab.ready}>
                    <Play className="h-4 w-4" /> Start
                  </Button>
                }
              />
              <ul className="mt-4 space-y-2.5">
                {lab.topics.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-baseline gap-3 text-sm">
                    <Link to={`/topic/${t.id}`} className="min-w-0 flex-1 font-medium hover:text-accent">
                      {t.name}
                    </Link>
                    <span className="font-mono text-xs text-muted tabular-nums">
                      L{t.edge} of L{t.target}
                    </span>
                    <LevelDots edge={t.edge} target={t.target} />
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs text-muted">
                {lab.ready
                  ? `${plural(lab.questions, 'question')} written so far; more are written as you go.`
                  : `Nothing to practise yet: it starts with ${lab.topics[0]?.name ?? 'its first topic'}, once its prerequisites are learned.`}
              </p>
              {start.error && start.variables === lab.id && <ErrorBox error={start.error} />}
            </Card>
          )
        })}
      </div>
    </div>
  )
}
