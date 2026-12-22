import { Markdown } from '../Markdown'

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

/** A question's model answer, laid out for its kind: code keeps its lines and gets its colours. */
export function ModelAnswer({ text, kind, language = 'python', lines, className }: {
  text: string
  kind: string
  /** The language the question's code is in. */
  language?: string
  /** A "put in order" question's lines. */
  lines?: string[]
  className?: string
}) {
  const code = codeLanguage(text, kind, language, lines)
  return <Markdown className={className}>{code ? `\`\`\`${code}\n${text.trimEnd()}\n\`\`\`` : text}</Markdown>
}
