// Codebases you're studying, on Today: one line each with how far through its concepts and its own
// topics you are; Study starts a session on it (its reviews, then its next topics).
import { useMutation } from '@tanstack/react-query'
import { FolderGit2 } from 'lucide-react'
import { Link, useNavigate } from 'react-router'
import { api, type CodebaseSummary } from '../../api'
import { Button, ErrorBox, Frame } from '../ui'

export function CodebaseCard({ codebases }: { codebases: CodebaseSummary[] }) {
  const navigate = useNavigate()
  const start = useMutation({
    meta: { inline: true },
    mutationFn: (slug: string) => api.post<{ session_id: number }>(`/codebases/${slug}/session`),
    onSuccess: (r) => navigate(`/session/${r.session_id}`),
  })
  if (codebases.length === 0) return null
  return (
    <Frame className="p-5">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="flex items-center gap-2 font-medium">
          <FolderGit2 className="h-4 w-4 text-accent" /> Codebases
        </h2>
        <Link to="/codebases" className="eyebrow text-muted hover:text-text">
          all codebases
        </Link>
      </div>
      <ul className="space-y-2">
        {codebases.map((c) => (
          <li key={c.slug} className="flex flex-wrap items-center gap-3 text-sm">
            <Link to={`/codebases/${c.slug}`} className="min-w-0 flex-1 hover:text-accent">
              <span className="font-medium">{c.name}</span>
              <span className="block text-xs text-faint">
                Concepts {c.progress.concepts.done}/{c.progress.concepts.total}
                {c.target !== null && ` · its topics ${c.progress.topics.done}/${c.progress.topics.total}`}
              </span>
            </Link>
            <Button size="sm" onClick={() => start.mutate(c.slug)} loading={start.isPending && start.variables === c.slug}>
              Study
            </Button>
          </li>
        ))}
      </ul>
      {start.error && (
        <div className="mt-3">
          <ErrorBox error={start.error} />
        </div>
      )}
    </Frame>
  )
}
