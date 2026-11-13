// Small pieces of wording shared across pages.

/** "1 thing", "3 things": the count with its noun, plural unless it's one (`many` for an irregular one). */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}
