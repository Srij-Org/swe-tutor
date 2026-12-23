import clsx from 'clsx'
import { useMemo, type CSSProperties } from 'react'
import { highlightLines } from '../codebase/highlight'
import { Markdown } from '../Markdown'
import { CopyText } from '../ui'
import { compareLines, type Compared, type Line } from './compare'

/** Kinds whose model answer is the program itself, stored as bare code (the server runs it to check it). */
const PROGRAMS = ['code', 'modify', 'fix', 'linkout']

/** Only these lines, in some order: a "put in order" question's model answer is often just that. */
export function onlyLines(text: string, lines: string[] = []): boolean {
  const own = new Set(lines.map((l) => l.trim()))
  return lines.length > 0 && text.trim().split('\n').every((l) => !l.trim() || own.has(l.trim()))
}

/** The language a model answer is bare code in, or null when it's words (or lays out its own code). */
function codeLanguage(text: string, kind: string, language: string, lines?: string[]): string | null {
  if (text.includes('```')) return null
  if (kind === 'shell') return 'bash'
  if (kind === 'sql') return 'sql'
  if (PROGRAMS.includes(kind) || (kind === 'parsons' && onlyLines(text, lines))) return language
  return null
}

/** A question's model answer, laid out for its kind: code keeps its lines and gets its colours, and has yours beside
 * it if you wrote some (`response`). */
export function ModelAnswer({ text, kind, language = 'python', lines, response, titled, className }: {
  text: string
  kind: string
  /** The language the question's code is in. */
  language?: string
  /** A "put in order" question's lines. */
  lines?: string[]
  /** What you sent, once it's marked. */
  response?: Record<string, unknown>
  /** Says what it is, where nothing above it does. */
  titled?: boolean
  className?: string
}) {
  const code = codeLanguage(text, kind, language, lines)
  const yours = String((PROGRAMS.includes(kind) ? response?.code : response?.text) ?? '')
  const compared = useMemo(() => (code && yours.trim() ? compareLines(yours, text, code) : null), [code, yours, text])
  if (code && compared && !compared.same) return <Beside compared={compared} yours={yours} model={text} language={code} className={className} />
  const title = compared ? 'Model answer: the same as yours, line for line' : titled && 'Model answer'
  return (
    <>
      {title && <p className="text-sm font-medium text-muted">{title}</p>}
      <Markdown className={className}>{code ? `\`\`\`${code}\n${text.trimEnd()}\n\`\`\`` : text}</Markdown>
    </>
  )
}

/** Yours and the model answer: side by side where there's room for both, with the lines they share level (the rows are
 * the outer grid's), and one above the other where there isn't. */
function Beside({ compared, yours, model, language, className }: { compared: Compared; yours: string; model: string; language: string; className?: string }) {
  return (
    <div className={clsx('@container space-y-2', className)}>
      <p className="text-sm text-muted">
        <span className="font-medium">Yours and the model answer.</span>
        {compared.marked ? ' The lines that differ are marked.' : ' They have too little in common to mark what differs.'}
      </p>
      <div
        className="grid gap-3 @2xl:grid-cols-2 @2xl:grid-rows-[auto_repeat(var(--rows),auto)] @2xl:gap-y-0"
        style={{ '--rows': compared.rows } as CSSProperties}
      >
        <Side title="Yours" text={yours} lines={compared.yours} language={language} />
        <Side title="Model answer" text={model} lines={compared.model} language={language} />
      </div>
    </div>
  )
}

function Side({ title, text, lines, language }: { title: string; text: string; lines: Line[]; language: string }) {
  const html = useMemo(() => highlightLines(lines.map((l) => l.text), language), [lines, language])
  return (
    <section
      aria-label={title}
      className="min-w-0 rounded-sm bg-[var(--code-bg)] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.06)] @2xl:row-span-full @2xl:grid @2xl:grid-rows-subgrid"
    >
      <div className="code-block-bar">
        <span>{title}</span>
        <CopyText text={text} />
      </div>
      <pre className="@2xl:row-[2/-1] @2xl:grid @2xl:grid-rows-subgrid">
        <code className="hljs grid py-2 font-mono text-compact leading-5 @2xl:row-span-full @2xl:grid-rows-subgrid">
          {lines.map((line, i) => {
            const Tag = line.changed ? 'mark' : 'span'
            const hang = line.text.search(/\S|$/) + 2 // a line too long to fit carries on a little inside where it starts
            return (
              <Tag
                key={i}
                className={clsx(
                  'min-h-5 border-l-2 pr-3 wrap-anywhere whitespace-pre-wrap text-inherit',
                  line.changed ? 'border-accent bg-accent-soft' : 'border-transparent',
                )}
                style={{ gridRow: line.row, paddingLeft: `calc(0.65rem + ${hang}ch)`, textIndent: `-${hang}ch` }}
                dangerouslySetInnerHTML={{ __html: `${html[i]}\n` }}
              />
            )
          })}
        </code>
      </pre>
    </section>
  )
}
