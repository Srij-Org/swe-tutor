// Your code beside the model answer, line by line: the lines they share sit level, a line sits beside the one it nearly
// is, and whatever only one of them has is marked. (A longest common subsequence, as any diff is, over the few dozen
// lines of an answer.)

/** One line of a side: the row it's in (from 1), and whether the other side has nothing the same. */
export type Line = { text: string; row: number; changed: boolean }

export type Compared = {
  yours: Line[]
  model: Line[]
  rows: number
  /** They differ in nothing that counts. */
  same: boolean
  /** The lines that differ are marked: not when nearly every one does, which would say nothing. */
  marked: boolean
}

const LOOSE_END = ['sql', 'javascript', 'typescript'] // where a line means the same without its semicolon
const NEARLY = 0.4 // how alike two lines are (0 to 1) to be put side by side
const ENOUGH = 0.25 // how much of the two they share for the rest to be worth marking

const linesOf = (code: string) => code.replace(/\r\n/g, '\n').replace(/\t/g, '    ').replace(/^(?: *\n)+/, '').trimEnd().split('\n')

/** What two lines must have in common to be the same: only what changes what the code does. */
function essence(line: string, language: string): string {
  if (language === 'python') return line.trimEnd() // its indentation is part of it
  const bare = LOOSE_END.includes(language) ? line.trim().replace(/;$/, '') : line.trim()
  if (language !== 'sql') return bare
  return bare.replace(/'[^']*'|[^']+/g, (part) => (part.startsWith("'") ? part : part.toLowerCase().replace(/\s+/g, ' ')))
}

const words = (line: string) => line.match(/\w+|[^\w\s]/g) ?? []
const size = (parts: string[]) => parts.reduce((sum, part) => sum + (/\w/.test(part) ? 2 : 1), 0) // names say more than brackets

/** How alike two lines are, by the words and signs they share: 0 to 1. */
function likeness(a: string[], b: string[]): number {
  const left = [...b]
  const shared = a.filter((part) => {
    const at = left.indexOf(part)
    if (at >= 0) left.splice(at, 1)
    return at >= 0
  })
  return (2 * size(shared)) / (size(a) + size(b) || 1)
}

export function compareLines(yours: string, model: string, language: string): Compared {
  const [a, b] = [linesOf(yours), linesOf(model)]
  const [sameA, sameB] = [a, b].map((side) => side.map((line) => essence(line, language)))
  const [wordsA, wordsB] = [sameA, sameB].map((side) => side.map(words))
  /** What putting these two side by side is worth: any line they share is worth more than two that are nearly the
   * same, and a blank one next to nothing (so blanks never pull the rest out of place). */
  const worth = (i: number, j: number) => {
    if (sameA[i] === sameB[j]) return sameA[i].trim() ? 1 : 0.001
    const alike = likeness(wordsA[i], wordsB[j])
    return alike >= NEARLY ? alike * 0.4 : -1
  }

  // From each pair of places on: the most the rest can be worth, and the step that gets it.
  const best = Array.from({ length: a.length + 1 }, () => new Float64Array(b.length + 1))
  const step = Array.from({ length: a.length + 1 }, () => new Array<'both' | 'yours' | 'model'>(b.length + 1))
  step[a.length].fill('model')
  for (let i = a.length - 1; i >= 0; i--) {
    step[i][b.length] = 'yours'
    for (let j = b.length - 1; j >= 0; j--) {
      const both = best[i + 1][j + 1] + worth(i, j)
      best[i][j] = Math.max(both, best[i + 1][j], best[i][j + 1])
      step[i][j] = best[i][j] === both ? 'both' : best[i][j] === best[i + 1][j] ? 'yours' : 'model'
    }
  }

  const out: Compared = { yours: [], model: [], rows: 0, same: true, marked: true }
  let [i, j, rowA, rowB] = [0, 0, 1, 1]
  const put = (side: 'yours' | 'model', text: string, row: number, shared: boolean) =>
    out[side].push({ text, row, changed: !shared && !!text.trim() })
  while (i < a.length || j < b.length) {
    const next = step[i][j]
    if (next === 'both') {
      const [row, shared] = [Math.max(rowA, rowB), sameA[i] === sameB[j]]
      put('yours', a[i++], row, shared)
      put('model', b[j++], row, shared)
      rowA = rowB = row + 1
    } else if (next === 'yours') put('yours', a[i++], rowA++, false)
    else put('model', b[j++], rowB++, false)
  }
  out.rows = Math.max(rowA, rowB) - 1
  const all = [...out.yours, ...out.model].filter((line) => line.text.trim())
  const differ = all.filter((line) => line.changed)
  out.same = differ.length === 0
  out.marked = differ.length <= all.length * (1 - ENOUGH)
  if (!out.marked) for (const line of differ) line.changed = false
  return out
}
