// Maths written as Python lists ("A = [[1, 2], [3, 4]]") shown as maths. Questions and lessons
// are now written in LaTeX; this converts what was stored before, when it's shown.

import { createContext } from 'react'

/** On inside maths topics: Markdown converts bracket matrices there (never elsewhere, where a
 * list of lists is code). */
export const MathsNotation = createContext(false)

// Code, inline code and maths already written as LaTeX are left exactly as they are.
const KEEP = /(```[\s\S]*?```|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$)/
const MATRIX = /\[\s*\[[^[\]]*\](?:\s*,\s*\[[^[\]]*\])*\s*\]/g
const ENTRY = /^[-+−]?[\p{L}\p{N}_.^/]+$/u

function toLatex(match: string): string {
  const rows = [...match.matchAll(/\[([^[\]]*)\]/g)].map((r) => r[1].split(',').map((e) => e.trim()))
  const width = rows[0].length
  if (!width || rows.some((r) => r.length !== width || r.some((e) => !ENTRY.test(e)))) return match
  return `$\\begin{pmatrix} ${rows.map((r) => r.join(' & ')).join(' \\\\ ')} \\end{pmatrix}$`
}

/** `[[1, 2], [3, 4]]` → a LaTeX matrix, outside code and existing maths. Lists of anything but
 * plain numbers and names (strings, nested calls) are left alone. */
export function matricesToLatex(md: string): string {
  return md
    .split(KEEP)
    .map((part, i) => (i % 2 ? part : part.replace(MATRIX, toLatex)))
    .join('')
}
