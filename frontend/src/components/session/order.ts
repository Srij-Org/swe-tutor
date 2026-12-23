// Putting lines in order (OrderInput.tsx), apart from the page: which line is which, and where one would land.

/** Which of the question's lines each of these is, by its number there: two can read the same, so their words don't
 * say. `known` is what they were when last moved, which holds while the words still match. */
export function idsOf(texts: string[], all: string[], known: number[] = []): number[] {
  if (known.length === texts.length && known.every((id, i) => all[id] === texts[i])) return known
  const used = new Set<number>()
  let unknown = all.length // (a kept answer to a question that has changed since)
  return texts.map((text) => {
    const id = all.findIndex((line, i) => line === text && !used.has(i))
    if (id < 0) return unknown++
    used.add(id)
    return id
  })
}

export function moved<T>(list: T[], from: number, to: number): T[] {
  const rest = list.filter((_, i) => i !== from)
  return [...rest.slice(0, to), list[from], ...rest.slice(to)]
}

/** The place a dragged line is nearest, with its top `y` px down a list whose other lines are this tall. */
export function slotFor(y: number, heights: number[], gap: number): number {
  let top = 0
  let at = 0
  for (const height of heights) {
    if (y <= top + (height + gap) / 2) break
    top += height + gap
    at++
  }
  return at
}
