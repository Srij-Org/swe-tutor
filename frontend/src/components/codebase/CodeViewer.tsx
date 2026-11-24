// The code a codebase question or breakdown quotes, opened whole: the file as it was at the analysed
// commit, in colour, its quoted lines marked and scrolled to, with an outline of its functions and
// classes and line numbers to pick and copy. Read from the repo on the Mac (never stored).
import { useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import { Crosshair, FileCode2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api'
import { plural } from '../../text'
import { CopyText, Dialog, ErrorBox, Spinner } from '../ui'
import { highlightLines, outline } from './highlight'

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

/** Lines a to b (1-based, inclusive), in order. */
type Range = { a: number; b: number }
const span = (r: Range): string => (r.a === r.b ? `${r.a}` : `${r.a}-${r.b}`)

export function CodeViewer({ repo, r, onClose }: { repo: string; r: CodeRef; onClose: () => void }) {
  const file = useQuery({
    queryKey: ['codebase-file', repo, r.file],
    queryFn: () => api.get<FileText>(`/codebases/${repo}/file?path=${encodeURIComponent(r.file)}`),
    staleTime: Infinity,
  })
  const code = useRef<HTMLDivElement>(null)
  const lines = useMemo(() => file.data?.lines ?? [], [file.data])
  const html = useMemo(() => highlightLines(lines, file.data?.lang ?? ''), [lines, file.data?.lang])
  const symbols = useMemo(() => outline(html, lines), [html, lines])
  const symbolLine = r.symbol && !r.start ? lines.findIndex((l) => new RegExp(`\\b${escape(r.symbol!)}\\b`).test(l)) + 1 : 0
  const start = r.start ?? (symbolLine || 0)
  const quoted: Range | null = start > 0 ? { a: start, b: Math.max(start, r.end ?? start) } : null
  // The lines picked here: a click on a number picks it, shift-click stretches to it.
  const [anchor, setAnchor] = useState(0)
  const [picked, setPicked] = useState<Range | null>(null)

  const goTo = (n: number) => code.current?.querySelector(`[data-line="${n}"]`)?.scrollIntoView?.({ block: 'center' })
  useEffect(() => {
    if (start) goTo(start)
  }, [file.data, start])
  const pick = (n: number, stretch: boolean) => {
    if (stretch && anchor) setPicked({ a: Math.min(anchor, n), b: Math.max(anchor, n) })
    else if (picked && picked.a === n && picked.b === n) {
      setPicked(null)
      setAnchor(0)
      return
    } else setPicked({ a: n, b: n })
    if (!stretch || !anchor) setAnchor(n)
  }
  const shown = picked ?? quoted
  const textOf = (x: Range) => lines.slice(x.a - 1, x.b).join('\n')

  return (
    <Dialog label={`${r.file} at the analysed commit`} onClose={onClose} className="max-w-6xl">
      <div className="flex h-[85vh] flex-col">
        <div className="border-b border-border px-4 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 truncate font-mono text-sm">
              {r.file}
              {file.data && (
                <span className="ml-2 text-xs text-faint">
                  at {file.data.commit.slice(0, 10)} · {file.data.lang || 'text'} · {plural(lines.length, 'line')}
                </span>
              )}
            </p>
            <button type="button" aria-label="Close" onClick={onClose} className="shrink-0 text-muted hover:text-text">
              <X className="h-4 w-4" />
            </button>
          </div>
          {file.data && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              {quoted && (
                <button
                  type="button"
                  onClick={() => goTo(quoted.a)}
                  aria-label={`Go to the quoted ${quoted.a === quoted.b ? 'line' : 'lines'}`}
                  title="Scroll back to the quoted lines"
                  className="inline-flex items-center gap-1 text-accent hover:underline"
                >
                  <Crosshair className="h-3 w-3" /> {quoted.a === quoted.b ? `Line ${quoted.a}` : `Lines ${quoted.a}–${quoted.b}`}
                </button>
              )}
              {picked && (
                <span className="inline-flex items-center gap-2 whitespace-nowrap">
                  <code className="font-mono text-text" data-testid="picked" title={`${r.file}:${span(picked)}`}>
                    {r.file.split('/').pop()}:{span(picked)}
                  </code>
                  <CopyText text={`${r.file}:${span(picked)}`} label="Copy reference" />
                </span>
              )}
              {shown && <CopyText text={textOf(shown)} label={picked ? 'Copy these lines' : 'Copy quoted lines'} />}
              <CopyText text={r.file} label="Copy path" />
              {!picked && <span className="text-faint">Click a line number to pick it, shift-click for a range.</span>}
            </div>
          )}
        </div>
        <div className="flex min-h-0 flex-1">
          {symbols.length > 0 && (
            <nav aria-label="Outline" className="hidden w-56 shrink-0 overflow-y-auto border-r border-border py-2 md:block">
              <p className="eyebrow px-3 pb-1 text-faint">Outline</p>
              {symbols.map((s) => (
                <button
                  key={`${s.line}:${s.name}`}
                  type="button"
                  onClick={() => {
                    setPicked({ a: s.line, b: s.line })
                    setAnchor(s.line)
                    goTo(s.line)
                  }}
                  style={{ paddingLeft: `${12 + s.depth * 12}px` }}
                  className={clsx(
                    'flex w-full items-baseline gap-1.5 truncate py-0.5 pr-3 text-left font-mono text-xs hover:bg-surface hover:text-text',
                    picked?.a === s.line ? 'text-text' : 'text-muted',
                  )}
                  title={`Line ${s.line}`}
                >
                  <span className={clsx('w-3 shrink-0 text-micro', s.kind === 'class' ? 'hljs-title class_' : 'hljs-title function_')}>
                    {s.kind === 'class' ? 'C' : 'ƒ'}
                  </span>
                  <span className="truncate">{s.name}</span>
                </button>
              ))}
            </nav>
          )}
          <div ref={code} className="min-w-0 flex-1 overflow-auto bg-[var(--code-bg)] py-2 font-mono text-compact leading-5 text-[var(--code-text)]">
            {file.isLoading && <div className="p-4"><Spinner label="Reading the file…" /></div>}
            {file.error && <div className="p-4"><ErrorBox error={file.error} onRetry={() => file.refetch()} /></div>}
            <div className="hljs min-w-max">
              {html.map((line, i) => {
                const n = i + 1
                const isQuoted = quoted !== null && n >= quoted.a && n <= quoted.b
                const isPicked = picked !== null && n >= picked.a && n <= picked.b
                return (
                  <div
                    key={n}
                    data-line={n}
                    data-marked={isQuoted || undefined}
                    data-picked={isPicked || undefined}
                    className={clsx('flex', isPicked ? 'bg-surface-2' : isQuoted && 'bg-accent-soft')}
                  >
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={`Line ${n}`}
                      onClick={(e) => pick(n, e.shiftKey)}
                      className={clsx(
                        'w-12 shrink-0 cursor-pointer pr-3 text-right select-none hover:text-text',
                        isQuoted || isPicked ? 'text-accent' : 'text-faint',
                      )}
                    >
                      {n}
                    </button>
                    <span
                      className={clsx('border-l-2 pr-4 pl-2 whitespace-pre', isQuoted ? 'border-accent' : isPicked ? 'border-muted' : 'border-transparent')}
                      dangerouslySetInnerHTML={{ __html: line || ' ' }}
                    />
                  </div>
                )
              })}
            </div>
            {file.data?.truncated && <p className="px-4 py-2 text-xs text-faint">(the rest of the file is left out)</p>}
          </div>
        </div>
      </div>
    </Dialog>
  )
}

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
