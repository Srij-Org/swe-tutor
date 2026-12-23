// Syntax colour for the code viewer, and an outline of the file's functions and classes. Pure: the
// whole file is highlighted at once (so a docstring or template string spanning lines keeps its
// colour) and the HTML is then cut into lines, closing the spans still open at each line end and
// reopening them on the next line.
import hljs from 'highlight.js/lib/core'
import { common } from 'lowlight'

// The languages lessons are coloured with (Markdown.tsx), from the same files: highlight.js's own list of them is a
// second copy of each.
for (const [name, language] of Object.entries(common)) hljs.registerLanguage(name, language)

export type CodeSymbol = { name: string; kind: 'function' | 'class'; line: number; depth: number }

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Whether the highlighter knows this language (the repo's names: python, ts, tsx, toml, ...). */
export function knowsLanguage(lang: string): boolean {
  return Boolean(lang && hljs.getLanguage(lang))
}

/** Each line of the file as safe HTML: coloured spans where the language is known, else escaped text. */
export function highlightLines(lines: string[], lang: string): string[] {
  if (!knowsLanguage(lang)) return lines.map(escapeHtml)
  const html = hljs.highlight(lines.join('\n'), { language: lang, ignoreIllegals: true }).value
  return splitLines(html)
}

/** Cut highlighted HTML at its newlines, so each line is balanced HTML on its own. */
export function splitLines(html: string): string[] {
  const out: string[] = []
  const open: string[] = [] // the opening tags in force
  let line = ''
  for (const [tok] of html.matchAll(/<span[^>]*>|<\/span>|\n|[^<\n]+/g)) {
    if (tok === '\n') {
      out.push(line + '</span>'.repeat(open.length))
      line = open.join('')
    } else {
      if (tok.startsWith('<span')) open.push(tok)
      else if (tok === '</span>') open.pop()
      line += tok
    }
  }
  out.push(line)
  return out
}

// A name hljs marks as a title (base classes are `inherited__`, and never definitions here).
const TITLE = /<span class="hljs-title(?: (function_|class_))?">([^<]+)<\/span>/g
// Grammars differ, and hljs marks calls and type names as titles too, so a title is a definition
// when a defining keyword comes just before it, or its parameter list just after (TS methods and
// arrow functions: a call's arguments are never a `hljs-params` span).
const KEYWORD_BEFORE = /\b(def|function|class|fn|func|interface|struct|trait|enum|module)\s+$/
const CLASS_KEYWORD = /\b(class|interface|struct|trait|enum|module)\s+$/
const PARAMS_AFTER = /^(\s*=\s*(async\s*)?)?\(<span class="hljs-params">/
const text = (html: string) => html.replace(/<[^>]+>/g, '')

/** The functions and classes a highlighted file defines, with their line (1-based) and nesting. */
export function outline(htmlLines: string[], lines: string[]): CodeSymbol[] {
  const found: CodeSymbol[] = []
  const indents: number[] = []
  htmlLines.forEach((html, i) => {
    for (const m of html.matchAll(TITLE)) {
      const before = text(html.slice(0, m.index))
      const after = html.slice(m.index + m[0].length)
      if (!KEYWORD_BEFORE.test(before) && !(m[1] === 'function_' && PARAMS_AFTER.test(after))) continue
      const indent = (lines[i] ?? '').match(/^\s*/)![0].replace(/\t/g, '    ').length
      while (indents.length && indents[indents.length - 1] >= indent) indents.pop()
      const kind = m[1] === 'class_' || CLASS_KEYWORD.test(before) ? 'class' : 'function'
      found.push({ name: m[2], kind, line: i + 1, depth: indents.length })
      indents.push(indent)
    }
  })
  return found
}
