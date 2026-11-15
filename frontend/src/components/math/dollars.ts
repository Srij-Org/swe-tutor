/**
 * Escape the `$` signs that can't be inline maths, so prices stay text.
 *
 * remark-math pairs any two `$` signs, so "refunds over $50 ... customers with $80" became one
 * italic maths span. This applies Pandoc's rule instead: an opening `$` has a non-space after it,
 * and its closing `$` (the next one) has a non-space before it and no digit after it. A `$` that
 * can't open, or whose next `$` can't close it, is escaped as `\$` and shows as written.
 * Code spans, fenced code, `$$` display maths and `\$` are left alone.
 */
export function escapeLooseDollars(text: string): string {
  if (!text.includes('$')) return text
  const singles: number[] = []
  for (let i = 0; i < text.length; ) {
    const c = text[i]
    if (c === '\\') {
      i += 2
    } else if (c === '`') {
      let run = 1
      while (text[i + run] === '`') run++
      const end = text.indexOf('`'.repeat(run), i + run)
      i = end < 0 ? i + run : end + run
    } else if (text.startsWith('$$', i)) {
      const end = text.indexOf('$$', i + 2)
      i = end < 0 ? text.length : end + 2
    } else {
      if (c === '$') singles.push(i)
      i++
    }
  }
  const loose: number[] = []
  for (let k = 0; k < singles.length; ) {
    const open = singles[k]
    const close = singles[k + 1]
    const opens = open + 1 < text.length && !/\s/.test(text[open + 1])
    const closes = close !== undefined && !/\s/.test(text[close - 1]) && !/\d/.test(text[close + 1] ?? '')
    if (opens && closes) {
      k += 2
    } else {
      loose.push(open)
      k += 1
    }
  }
  let out = text
  for (const at of loose.reverse()) out = `${out.slice(0, at)}\\${out.slice(at)}`
  return out
}
