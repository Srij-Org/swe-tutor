// The code a codebase question or breakdown quotes, opened whole: the file as it was at the analysed
// commit, its quoted lines marked and scrolled to. Read from the repo on the Mac (never stored).
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { FileCode2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../../api'
import { ErrorBox, Spinner } from '../ui'

export type CodeRef = { file: string; start?: number; end?: number; symbol?: string }

type FileText = { path: string; commit: string; lang: string; lines: string[]; truncated: boolean }

/** "app/db.py:4-9" or "app/db.py `save`": where a reference points. */
function refLabel(r: CodeRef): string {
  const lines = r.start ? (r.end && r.end !== r.start ? `:${r.start}-${r.end}` : `:${r.start}`) : ''
  return `${r.file}${lines}${r.symbol ? ` ${r.symbol}` : ''}`
}

/** A reference to the code that opens the file in the viewer (folders show as plain text). */
export function CodeLink({ repo, r, className }: { repo: string; r: CodeRef; className?: string }) {
  const [open, setOpen] = useState(false)
  if (r.file.endsWith('/')) return <code className={clsx('text-xs', className)}>{r.file}</code>
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={clsx('inline-flex items-center gap-1 font-mono text-xs text-accent hover:underline', className)}
        aria-label={`Open ${refLabel(r)}`}
        title="Open the file at these lines"
      >
        <FileCode2 className="h-3 w-3" /> {refLabel(r)}
      </button>
      {open && <CodeViewer repo={repo} r={r} onClose={() => setOpen(false)} />}
    </>
  )
}

/** Under a codebase question: each quoted file, to open whole. */
export function SnippetLinks({ repo, snippets }: { repo: string; snippets: CodeRef[] }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
      <span>Open in the file:</span>
      {snippets.map((s) => (
        <CodeLink key={refLabel(s)} repo={repo} r={s} />
      ))}
    </p>
  )
}

export function CodeViewer({ repo, r, onClose }: { repo: string; r: CodeRef; onClose: () => void }) {
  const file = useQuery({
    queryKey: ['codebase-file', repo, r.file],
    queryFn: () => api.get<FileText>(`/codebases/${repo}/file?path=${encodeURIComponent(r.file)}`),
    staleTime: Infinity,
  })
  const mark = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center' })
  }, [file.data])
  const lines = file.data?.lines ?? []
  const symbolLine = r.symbol && !r.start ? lines.findIndex((l) => new RegExp(`\\b${escape(r.symbol!)}\\b`).test(l)) + 1 : 0
  const start = r.start ?? (symbolLine || 0)
  const end = r.end ?? start
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={`${r.file} at the analysed commit`} className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="flex max-h-[85vh] w-full max-w-4xl flex-col border border-border-strong bg-bg shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
          <p className="min-w-0 truncate font-mono text-sm">
            {r.file}
            {file.data && <span className="ml-2 text-xs text-faint">at {file.data.commit.slice(0, 10)}</span>}
          </p>
          <button type="button" aria-label="Close" onClick={onClose} className="text-muted hover:text-text">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-[var(--code-bg)] py-2 font-mono text-[13px] leading-5 text-[var(--code-text)]">
          {file.isLoading && <div className="p-4"><Spinner label="Reading the file…" /></div>}
          {file.error && <div className="p-4"><ErrorBox error={file.error} onRetry={() => file.refetch()} /></div>}
          {lines.map((line, i) => {
            const n = i + 1
            const marked = start > 0 && n >= start && n <= end
            return (
              <div
                key={n}
                ref={n === start ? mark : undefined}
                data-marked={marked || undefined}
                className={clsx('flex whitespace-pre', marked && 'bg-accent-soft')}
              >
                <span className="w-12 shrink-0 pr-3 text-right text-faint select-none">{n}</span>
                <span className={clsx('pr-4', marked && 'border-l-2 border-accent pl-2')}>{line || ' '}</span>
              </div>
            )
          })}
          {file.data?.truncated && <p className="px-4 py-2 text-xs text-faint">(the rest of the file is left out)</p>}
        </div>
      </div>
    </div>,
    document.body,
  )
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
