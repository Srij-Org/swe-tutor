// "Write more": a few codebase questions written in the app (llm/codebase_topup.py) for a topic
// level that ran out or a task type with none. Each is kept only if it passes the import's checks
// against the code; the reply says how many were added and why any weren't.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PenLine } from 'lucide-react'
import { api, type CodebaseDetail } from '../../api'
import { plural } from '../../text'
import { timed } from '../../waits'
import { Button, ErrorBox } from '../ui'
import { Waiting } from '../Waiting'

/** Task types the app can write for (change tasks are Claude Code's: their hidden tests can't be checked here). */
export const WRITABLE_TASKS = ['review', 'defend', 'authorship', 'history', 'navigate']

type Topup = { topic_id: string; level: number; task: string | null; added: number; rejected: string[] }

export function TopUpButton({ slug, body, label }: { slug: string; body: { topic_id?: string; level?: number; task?: string }; label: string }) {
  const qc = useQueryClient()
  const write = useMutation({
    meta: { inline: true },
    mutationFn: () => timed('topup', () => api.post<CodebaseDetail & { topup: Topup }>(`/codebases/${slug}/topup`, body)),
    onSuccess: ({ topup: _topup, ...detail }) => qc.setQueryData(['codebase', slug], detail),
  })
  const t = write.data?.topup
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button size="sm" variant="ghost" onClick={() => write.mutate()} loading={write.isPending} aria-label={label} tip="A few questions written in the app, each checked against the code">
        <PenLine className="h-3.5 w-3.5" /> Write more
      </Button>
      {write.isPending && <Waiting kind="topup" say={{ now: 'Writing questions and checking them against the code' }} className="text-xs text-muted" />}
      {t && (
        <span className="text-xs text-muted">
          {t.added > 0 ? `${plural(t.added, 'question')} added` : 'None passed the checks'}
          {t.rejected.length > 0 && (
            <details className="inline">
              <summary className="ml-1 inline cursor-pointer">({t.rejected.length} left out)</summary>
              <ul className="mt-1 list-disc pl-4">
                {t.rejected.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
            </details>
          )}
        </span>
      )}
      {write.error && <ErrorBox error={write.error} />}
    </span>
  )
}
